"""Trains the model that tells species and ship by the strip above a blueprint (made by strips.py).

    python ml/species.py --strips <dir> --out <dir> [--steps N] [--all] [--check <model.pt>] [--samples]

One photo of every board is held back to examine it; --all trains on those too, for the final model.
The picture given to the model lies at VIEW, in slots from the blueprint's top left (src/scan/strip.ts).
"""
import argparse, json, time
from pathlib import Path
import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F
from PIL import Image
from strips import PX, SPAN

W, H = 256, 64
VIEW = (-.2, -.75, 3.2, .8)


class Net(nn.Module):
    """As the part model's (train.py), but for a wide picture."""
    def __init__(self, classes, w=(16, 32, 48, 64, 96)):
        super().__init__()
        layers, last = [], 3
        for i, c in enumerate(w):
            layers += [nn.Conv2d(last, c, 3, 2 if i < 4 else 1, 1, bias=False), nn.BatchNorm2d(c), nn.ReLU()]
            if i in (1, 2, 3):
                layers += [nn.Conv2d(c, c, 3, 1, 1, bias=False), nn.BatchNorm2d(c), nn.ReLU()]
            last = c
        self.body, self.drop = nn.Sequential(*layers), nn.Dropout(.3)
        self.head = nn.Linear(last * (W // 32) * (H // 32), classes)

    def forward(self, x):
        return self.head(self.drop(F.avg_pool2d(self.body(x), 2).flatten(1)))


def normalise(x):
    m = x.mean((1, 2, 3), keepdim=True)
    return (x - m) / (x.std((1, 2, 3), keepdim=True) + .03)


class Maker:
    def __init__(self, folder, rows, names, dev):
        self.dev = dev
        self.x = torch.stack([torch.from_numpy(np.array(Image.open(folder / r['file']).convert('RGB'))).permute(2, 0, 1) for r in rows]).to(dev)
        self.y = torch.tensor([names.index(name_of(r)) for r in rows], device=dev)
        gx, gy = (torch.arange(W, device=dev) + .5) / W, (torch.arange(H, device=dev) + .5) / H
        self.grid = torch.stack(torch.meshgrid(gx, gy, indexing='xy'), -1) * torch.tensor([VIEW[2], VIEW[3]], device=dev) + torch.tensor([VIEW[0], VIEW[1]], device=dev)
        strips = (self.y > 0).nonzero()[:, 0]
        self.strips, self.rest = strips, (self.y == 0).nonzero()[:, 0]
        # Every blueprint equally often, however many photos show it.
        self.weight = 1 / torch.bincount(self.y[strips])[self.y[strips]].float()

    def cut(self, i, p):
        q = torch.stack([(p[..., 0] - SPAN[0]) / SPAN[2], (p[..., 1] - SPAN[1]) / SPAN[3]], -1) * 2 - 1
        return F.grid_sample(self.x[i].float() / 255, q, align_corners=False, padding_mode='border')

    def plain(self):
        return self.cut(torch.arange(len(self.x), device=self.dev), self.grid[None].expand(len(self.x), -1, -1, -1)), self.y

    def batch(self, n, only=None):
        dev, r = self.dev, lambda *s, a=0., b=1.: torch.rand(n, *s, device=self.dev) * (b - a) + a
        i = self.strips[torch.multinomial(self.weight, n, True)]
        i = torch.where(r() < .15, self.rest[torch.randint(len(self.rest), (n,), device=dev)], i) if only is None else only
        # The outline is off: shifted, turned, stretched, in perspective about the blueprint's middle.
        c = torch.tensor([1.5, .8], device=dev)
        p = self.grid[None].expand(n, -1, -1, -1) - c
        t = r(1, 1, a=-.24, b=.24) * torch.where(r(1, 1) < .6, .35, 1.)
        den = 1 + (p * r(1, 1, 2, a=-.07, b=.07)).sum(-1)
        x, y = p[..., 0] * r(1, 1, a=.88, b=1.14), p[..., 1] * r(1, 1, a=.88, b=1.14)
        p = torch.stack([(x * t.cos() - y * t.sin()) / den, (x * t.sin() + y * t.cos()) / den], -1) + c
        p = p + torch.stack([r(1, 1, a=-.3, b=.3), r(1, 1, a=-.24, b=.24)], -1)
        out = self.cut(i, p)
        # Another board instead of the table above it.
        above = p[..., 1] < r(1, 1, a=-.74, b=-.62) + (p[..., 0] - 1.5) * r(1, 1, a=-.1, b=.1)
        there = self.cut(self.rest[torch.randint(len(self.rest), (n,), device=dev)], p + r(1, 1, 2, a=-.4, b=.6))
        out = torch.where((above & (r(1, 1) < .5))[:, None], there, out)
        # Tiles over its lower edge, and now and then something over a part of it.
        for low in (True, True, False):
            w, h = r(1, 1, a=.5, b=1.2), r(1, 1, a=.3, b=1.1)
            at = torch.stack([r(1, 1, a=-.3, b=3.2), r(1, 1, a=.0, b=.2) + h / 2 - .08 if low else r(1, 1, a=-.8, b=.0)], -1)
            d = (p - at).abs()
            on = (d[..., 0] < w / 2) & (d[..., 1] < h / 2) & (r(1, 1) < (.35 if low else .08))
            other = self.cut(torch.randint(len(self.x), (n,), device=dev), self.grid[None] + r(1, 1, 2, a=0, b=.9))
            out = torch.where(on[:, None], other, out)
        out = out.clamp(0, 1) ** r(1, 1, 1, a=.65, b=1.5)
        g = out.mean(1, keepdim=True)
        out = (g + (out - g) * r(1, 1, 1, a=.3, b=1.3)) * r(3, 1, 1, a=.75, b=1.25) * r(1, 1, 1, a=.35, b=1.25)
        u = (self.grid[None] - torch.tensor([1.4, -.35], device=dev)) / torch.tensor([3.2, 3.2], device=dev)
        out = out * (1 + (u * r(1, 1, 2, a=-.6, b=.6)).sum(-1))[:, None]
        for _ in range(2):
            e = ((u - r(1, 1, 2, a=-.6, b=.6) * torch.tensor([1., .4], device=dev)) / r(1, 1, 2, a=.06, b=.5)) ** 2
            out = out + (torch.exp(-e.sum(-1)) * r(1, 1, a=0, b=.6) * (r(1, 1) < .35))[:, None]
        haze = r(1, 1, 1, a=0, b=.5) * (r(1, 1, 1) < .4)
        out = out * (1 - haze) + haze * r(1, 1, 1, a=.35, b=.8)
        parts = []
        for k in torch.chunk(torch.arange(n, device=dev), 6):
            z = out[k]
            if torch.rand(1) < .35:  # photographed from further away
                f = float(torch.rand(1)) * .55 + .4
                z = F.interpolate(F.interpolate(z, scale_factor=f, mode='area'), (H, W), mode='bilinear', align_corners=False)
            sig = torch.rand(2) ** 1.6 * 2.2  # focus, and the hand's movement
            for axis, s in enumerate(sig.tolist()):
                if s < .3:
                    continue
                q = torch.arange(-5, 6, device=dev).float(); w = torch.exp(-q ** 2 / (2 * s * s)); w = (w / w.sum()).view(1, 1, *((1, 11) if axis else (11, 1)))
                pad = (5, 5, 0, 0) if axis else (0, 0, 5, 5)
                z = F.conv2d(F.pad(z, pad, mode='replicate'), w.expand(3, 1, -1, -1), groups=3)
            parts.append(z)
        out = torch.cat(parts)
        return (out + torch.randn_like(out) * r(1, 1, 1, a=0, b=.05)).clamp(0, 1), self.y[i]


name_of = lambda r: 'empty' if r['ship'] == 'none' else f"{r['board']}/{r['ship']}"
kind = lambda n: n.split('-')[0].split('/')[0]  # the Terran boards count as one species


def examine(net, make, rows, names, rounds=12):
    """Held-back photos, as they are and shaken: right species, right ship, and how often it is sure (>= .8)."""
    net.eval(); torch.manual_seed(5)
    species, ships = [n.split('/')[0].split('-')[0] for n in names], [n.split('/')[-1] for n in names]
    keep = lambda of: torch.tensor([[float(o == k) for k in sorted(set(of))] for o in of], device=make.dev)
    ms, mh = keep(species), keep(ships)
    idx = lambda of: torch.tensor([sorted(set(of)).index(o) for o in of], device=make.dev)
    ys, yh = idx(species), idx(ships)
    all_ = torch.arange(len(make.x), device=make.dev)
    miss = {}
    for title, take in (('as they are', [make.plain]), ('shaken', [lambda: make.batch(len(all_), all_)] * rounds)):
        c = dict(n=0, species=0, ship=0, sure=0, wrong=0, none=0, false=0)
        with torch.no_grad():
            for t in take:
                x, y = t(); q = net(normalise(x)).softmax(1); s, h = q @ ms, q @ mh
                real = y > 0; top = s.max(1)
                ok = top.indices == ys[y]
                c['n'] += int(real.sum()); c['species'] += int((ok & real).sum()); c['ship'] += int(((h.argmax(1) == yh[y]) & real).sum())
                emptyat = ys[0]; sure = (top.values >= .8) & (top.indices != emptyat)
                c['sure'] += int((sure & real).sum()); c['wrong'] += int((sure & real & ~ok).sum())
                c['none'] += int((~real).sum()); c['false'] += int((sure & ~real).sum())
                for j in ((~ok) & real).nonzero()[:, 0].tolist():
                    k = f"{names[int(y[j])]} -> {sorted(set(species))[int(top.indices[j])]}"; miss[k] = miss.get(k, 0) + 1
        n = c['n']
        print(f"{title}: species {c['species'] / n:.1%}, ship {c['ship'] / n:.1%} of {n}; sure {c['sure'] / n:.1%}, sure but wrong {c['wrong'] / n:.2%}; elsewhere taken for a strip {c['false']}/{c['none']}")
    print('  most missed:', sorted(miss.items(), key=lambda t: -t[1])[:8])
    net.train()


def main():
    a = argparse.ArgumentParser()
    a.add_argument('--strips', type=Path, required=True); a.add_argument('--out', type=Path, required=True); a.add_argument('--steps', type=int, default=2500)
    a.add_argument('--batch', type=int, default=192); a.add_argument('--all', action='store_true'); a.add_argument('--check', type=Path); a.add_argument('--samples', action='store_true')
    a = a.parse_args()
    torch.manual_seed(1)
    dev = 'mps' if torch.backends.mps.is_available() else 'cpu'
    rows = json.loads((a.strips / 'strips.json').read_text())
    names = ['empty'] + sorted({name_of(r) for r in rows} - {'empty'})
    photos = {}
    for r in rows:
        photos.setdefault(r['board'], [])
        if r['photo'] not in photos[r['board']]:
            photos[r['board']].append(r['photo'])
    out = {p[1] for p in photos.values()}
    held, learn = [r for r in rows if r['photo'] in out], [r for r in rows if a.all or r['photo'] not in out]
    make, test = Maker(a.strips, learn, names, dev), Maker(a.strips, held, names, dev)
    a.out.mkdir(parents=True, exist_ok=True)
    if a.samples:
        x, _ = make.batch(40); im = (x.permute(0, 2, 3, 1).cpu().numpy() * 255).astype('uint8')
        Image.fromarray(np.concatenate([np.concatenate(list(im[k * 4:k * 4 + 4]), 1) for k in range(10)], 0)).resize((1536, 960)).save(a.out / 'samples.png'); return
    net = Net(len(names)).to(dev)
    print(f'{len(names)} classes, {len(learn)} to learn from, {len(held)} held back, {sum(p.numel() for p in net.parameters())} numbers', flush=True)
    if a.check:
        net.load_state_dict(torch.load(a.check, map_location=dev)['net']); return examine(net, test, held, names)
    opt = torch.optim.AdamW(net.parameters(), 3e-3, weight_decay=.03)
    plan = torch.optim.lr_scheduler.OneCycleLR(opt, 6e-3, total_steps=a.steps, pct_start=.15)
    t0 = time.time()
    for step in range(1, a.steps + 1):
        x, y = make.batch(a.batch)
        loss = F.cross_entropy(net(normalise(x)), y, label_smoothing=.03)
        opt.zero_grad(); loss.backward(); opt.step(); plan.step()
        if step % (a.steps // 5) == 0 or step == 20:
            print(f'step {step} {time.time() - t0:.0f}s loss {loss.item():.3f}', flush=True)
    torch.save({'names': names, 'net': net.state_dict(), 'size': [W, H], 'view': VIEW}, a.out / 'model.pt')
    if not a.all:
        examine(net, test, held, names)


if __name__ == '__main__':
    main()
