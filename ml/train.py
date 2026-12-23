"""Trains the scanner's part classifier: a photographed slot in, a part (or empty) out.

    python ml/train.py --resources <path>/resources --out <dir> [--steps N] [--tiles <dir from tiles.py>] [--exam <dir of real crops>]
    python ml/train.py ... --check <model.pt>     only examines a model

It learns from artificial pictures, made as it goes from the scans of two species boards and pictures
of tiles, both scans and (with --tiles) photos: tiles laid askew on real board print beside other
tiles, then tilted, lit, glared on, blurred and noised. Every fourth tile photo of each part is held
back to examine it, and photographed boards (--exam) are never trained on.
"""
import argparse, json, math, time
from pathlib import Path
import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F
from PIL import Image

SIZE = 96          # pixels of the slot picture given to the model
MARGIN = 0.35      # slots of surroundings in it, as in src/scan/geometry.ts
SLOT = 260         # pixels per slot in the board scans
# Where each blueprint's slots start in the board scans, and what is printed in each slot.
AT = {'interceptor': (82, 192), 'cruiser': (1020, 192), 'dreadnought': (1991, 192), 'starbase': (3191, 192)}
PRINTED = {
    'interceptor': [(0, .8, 'nuclear_source'), (1, 0, 'ion_cannon'), (1, 1, 'nuclear_drive'), (2, .8, 'empty')],
    'cruiser': [(0, .41, 'electron_computer'), (0, 1.41, 'nuclear_source'), (1, 0, 'ion_cannon'), (1, 1, 'hull'), (2, .41, 'empty'), (2, 1.41, 'nuclear_drive')],
    'dreadnought': [(0, .41, 'electron_computer'), (0, 1.41, 'nuclear_source'), (1, 0, 'ion_cannon'), (1, 1, 'hull'), (2, 0, 'ion_cannon'), (2, 1, 'hull'), (3, .41, 'empty'), (3, 1.41, 'nuclear_drive')],
    'starbase': [(0, 0, 'electron_computer'), (0, 1, 'hull'), (1, .5, 'empty'), (2, 0, 'ion_cannon'), (2, 1, 'hull')],
}


# Parts whose tiles have a big rounded top-left corner.
CUT = set('antimatter_missile axion_computer conformal_drive flux_shield hypergrid_source inversion_shield ion_disruptor ion_missile ion_turret jump_drive morph_shield muon_source nonlinear_drive plasma_turret rift_conductor shard_hull soliton_charger soliton_missile'.split())


def tile_photos(folder, names):
    """The photographed tiles as (class, picture with the paper at its corners see-through): to learn from, to examine with."""
    seen, learn, held = {}, [], []
    y, x = np.mgrid[0:128, 0:128] + .5
    for f, d in sorted(json.loads((folder / 'tiles.json').read_text()).items()):
        if not d['part']:
            continue
        im = np.asarray(Image.open(folder / f'{Path(f).stem}.png').convert('RGB').resize((128, 128), Image.BOX)).astype('float32') / 255
        a = np.ones((128, 128), 'float32')
        for right, low in ((0, 0), (1, 0), (0, 1), (1, 1)):
            rad = 34 if d['part'] in CUT and not right and not low else 9
            dx, dy = rad - (128 - x if right else x), rad - (128 - y if low else y)
            a[(dx > 0) & (dy > 0) & (np.hypot(dx, dy) > rad)] = 0
        n = seen[d['part']] = seen.get(d['part'], 0) + 1
        (held if n % 4 == 3 else learn).append((names.index(d['part']), torch.from_numpy(np.dstack([im, a])).permute(2, 0, 1)))
    return learn, held


class Net(nn.Module):
    """Small enough to run in plain JavaScript on a phone."""
    def __init__(self, classes, w=(16, 32, 48, 64, 96)):
        super().__init__()
        layers, last = [], 3
        for i, c in enumerate(w):
            layers += [nn.Conv2d(last, c, 3, 2 if i < 4 else 1, 1, bias=False), nn.BatchNorm2d(c), nn.ReLU()]
            if i in (1, 2, 3):
                layers += [nn.Conv2d(c, c, 3, 1, 1, bias=False), nn.BatchNorm2d(c), nn.ReLU()]
            last = c
        self.body = nn.Sequential(*layers)
        self.drop = nn.Dropout(0.2)
        # Where things are matters (a number's place, a name's length), so the 6x6 grid is pooled only to 3x3.
        self.head = nn.Linear(last * 9, classes)

    def forward(self, x):
        return self.head(self.drop(F.avg_pool2d(self.body(x), 2).flatten(1)))


def normalise(x):
    """Each picture relative to its own brightness and contrast."""
    m = x.mean((1, 2, 3), keepdim=True)
    return (x - m) / (x.std((1, 2, 3), keepdim=True) + 0.03)


class Maker:
    def __init__(self, res, dev, names, photos=(), photo_share=.6):
        self.dev, self.names = dev, names
        pic = lambda f: torch.from_numpy(np.array(Image.open(f).convert('RGB'))).permute(2, 0, 1).float() / 255
        tiles = res / 'reference/luminary/src/assets/ship-parts'
        self.tiles = torch.stack([F.interpolate(pic(tiles / f'{n}.webp')[None], (128, 128), mode='bilinear')[0] for n in names[1:]]).to(dev)
        # Tile pictures with see-through corners: one scan of each part, then the photos.
        self.pool = torch.cat([torch.cat([self.tiles, torch.ones_like(self.tiles[:, :1])], 1)] + [p[None].to(dev) for _, p in photos])
        n = len(self.tiles)
        of = [[n + j for j, (c, _) in enumerate(photos) if c == k + 1] for k in range(n)]
        self.photo_count = torch.tensor([len(o) for o in of], device=dev)
        self.photo_at = torch.tensor([o + [0] * (max(1, *map(len, of)) - len(o)) for o in of], device=dev)
        self.photo_share = photo_share
        self.boards = torch.stack([pic(res / f'reference/tts-eclipse/art/player_board_{i}.jpg') for i in (0, 1)]).to(dev)
        self.spots = torch.tensor([(b, AT[s][0] + x * SLOT, AT[s][1] + y * SLOT, names.index(p)) for b in (0, 1) for s in PRINTED for x, y, p in PRINTED[s]], device=dev)
        g = (torch.arange(SIZE, device=dev) + .5) / SIZE * (1 + 2 * MARGIN) - MARGIN
        self.grid = torch.stack(torch.meshgrid(g, g, indexing='xy'), -1)

    def pictures(self, part):
        """A picture for each part: one of its photos, or its scan."""
        count = self.photo_count[part]
        pick = (torch.rand(len(part), device=self.dev) * count).long().clamp(max=self.photo_at.shape[1] - 1)
        use = (torch.rand(len(part), device=self.dev) < self.photo_share) & (count > 0)
        return self.pool[torch.where(use, self.photo_at[part, pick], part)]

    def batch(self, n, only=None):
        """n pictures and what is in them; `only` fixes the parts, always laid."""
        dev = self.dev
        r = lambda *s, a=0., b=1.: torch.rand(n, *s, device=dev) * (b - a) + a
        p = self.grid[None].expand(n, -1, -1, -1) - .5
        # The outline is never quite right: shift, turn, stretch, a little perspective.
        t = r(1, 1, a=-.06, b=.06)
        den = 1 + (p * r(1, 1, 2, a=-.12, b=.12)).sum(-1)
        x, y = p[..., 0] * r(1, 1, a=.93, b=1.07), p[..., 1] * r(1, 1, a=.93, b=1.07)
        p = torch.stack([(x * t.cos() - y * t.sin()) / den + .5 + r(1, 1, a=-.12, b=.12), (x * t.sin() + y * t.cos()) / den + .5 + r(1, 1, a=-.12, b=.12)], -1)
        k = torch.randint(len(self.spots), (n,), device=dev)
        # Empty slots are few on the boards, so they are drawn more often.
        spare = (self.spots[:, 3] == 0).nonzero()[:, 0]
        k = torch.where(r() < .35, spare[torch.randint(len(spare), (n,), device=dev)], k)
        spot = self.spots[k]
        H, W = self.boards.shape[2:]
        q = torch.stack([(spot[:, None, None, 1] + p[..., 0] * SLOT) / W, (spot[:, None, None, 2] + p[..., 1] * SLOT) / H], -1) * 2 - 1
        out = torch.zeros(n, 3, SIZE, SIZE, device=dev)
        for b in (0, 1):
            i = (spot[:, 0] == b).nonzero()[:, 0]
            if len(i):
                out[i] = F.grid_sample(self.boards[b:b + 1].expand(len(i), -1, -1, -1), q[i], align_corners=False, padding_mode='border')
        label = spot[:, 3].long()
        laid = r() < .72
        which = torch.randint(len(self.tiles), (n,), device=dev)
        if only is not None:
            laid, which = torch.ones_like(laid), only
        label = torch.where(laid, which + 1, label)
        own = torch.randint(0, 5, (1,)).item()  # laid before or after its neighbours
        around = [(-1, 0), (1, 0), (0, -1), (0, 1)]
        for dx, dy in around[:own] + [(0, 0)] + around[own:]:
            mine = (dx, dy) == (0, 0)
            on = laid if mine else r() < .45
            tile = which if mine else torch.randint(len(self.tiles), (n,), device=dev)
            c = torch.stack([.5 + dx * 1.02 + r(a=-1) * (.27 if mine else .15), .5 + dy * 1.02 + (0 if dx == 0 or mine else 1) * r(a=-.6, b=.6) + r(a=-1) * (.27 if mine else .15)], -1)
            a, s = r(1, 1, a=-.12, b=.12), r(1, 1, a=.92, b=1.06)
            d = p - c[:, None, None]
            u = torch.stack([(d[..., 0] * a.cos() + d[..., 1] * a.sin()) / s, (-d[..., 0] * a.sin() + d[..., 1] * a.cos()) / s], -1)
            inside = lambda v, soft: torch.sigmoid((.5 - v.abs().amax(-1)) / soft)
            shade = inside(u - r(1, 1, 2, a=-.05, b=.05), .025) * r(1, 1, a=.2, b=.8)
            pic = F.grid_sample(self.pictures(tile), u * 2, align_corners=False, padding_mode='border')
            m = inside(u, .004) * on[:, None, None] * pic[:, 3]
            out = out * (1 - shade * on[:, None, None])[:, None]
            out = out * (1 - m[:, None]) + pic[:, :3] * m[:, None]
        # Ink and light: tint, strength, falloff, reflections, haze.
        out = out.clamp(0, 1) ** r(1, 1, 1, a=.7, b=1.4)
        grey = out.mean(1, keepdim=True)
        out = grey + (out - grey) * r(1, 1, 1, a=.6, b=1.3)
        out = out * r(3, 1, 1, a=.75, b=1.2) * r(1, 1, 1, a=.35, b=1.25)
        g = self.grid[None] - .5
        out = out * (1 + (g * r(1, 1, 2, a=-.5, b=.5)).sum(-1))[:, None]
        for _ in range(2):
            e = ((g - r(1, 1, 2, a=-.8, b=.8)) / r(1, 1, 2, a=.12, b=.7)) ** 2
            out = out + (torch.exp(-e.sum(-1)) * r(1, 1, a=0, b=.55) * (r(1, 1) < .35))[:, None]
        haze = r(1, 1, 1, a=0, b=.4) * (r(1, 1, 1) < .35)
        out = out * (1 - haze) + haze * r(1, 1, 1, a=.35, b=.75)
        # Focus: a few strengths per batch.
        cut = torch.chunk(torch.arange(n, device=dev), 4)
        parts = []
        for i in cut:
            sig = float(torch.rand(1)) ** 1.5 * 1.7
            if sig < .25:
                parts.append(out[i]); continue
            x = torch.arange(-4, 5, device=dev).float()
            w = torch.exp(-x ** 2 / (2 * sig * sig)); w = w / w.sum()
            z = F.pad(out[i], (4, 4, 4, 4), mode='replicate')
            z = F.conv2d(z, w.view(1, 1, 1, 9).expand(3, 1, 1, 9), groups=3)
            parts.append(F.conv2d(z, w.view(1, 1, 9, 1).expand(3, 1, 9, 1), groups=3))
        out = torch.cat(parts)
        out = out + torch.randn_like(out) * r(1, 1, 1, a=0, b=.04)
        return out.clamp(0, 1), label


def exam(net, folder, names, dev):
    items = json.loads((folder / 'list.json').read_text())
    x = torch.stack([torch.from_numpy(np.asarray(Image.open(folder / i['name']).convert('RGB').resize((SIZE, SIZE), Image.BOX)).copy()).permute(2, 0, 1).float() / 255 for i in items]).to(dev)
    net.eval()
    with torch.no_grad():
        z = net(normalise(x)).cpu()
    right, res = 0, []
    for i, l in zip(items, z):
        mask = torch.tensor([0. if n in i['candidates'] else -1e9 for n in names])
        q = (l + mask).softmax(0); top = q.topk(2)
        got = names[top.indices[0]]; right += got == i['want']
        res.append((i, got, float(top.values[0]), names[top.indices[1]]))
    net.train()
    return right, res


def tile_exam(net, make, held, names, dev, poses=24):
    """Held-back tile photos laid on the boards in many ways."""
    net.eval(); wrong, sure_wrong, sure, seen = {}, 0, 0, {}
    state = torch.random.get_rng_state(), torch.mps.get_rng_state() if dev == 'mps' else None
    torch.manual_seed(99)
    parts = torch.tensor([c - 1 for c, _ in held], device=dev)
    with torch.no_grad():
        for _ in range(poses):
            x, y = make.batch(len(parts), parts)
            top = net(normalise(x)).softmax(1).max(1)
            for want, got, p in zip(y.tolist(), top.indices.tolist(), top.values.tolist()):
                seen[want] = seen.get(want, 0) + 1; sure += p >= .8
                if want != got:
                    wrong[want, got] = wrong.get((want, got), 0) + 1; sure_wrong += p >= .8
    torch.random.set_rng_state(state[0])
    if state[1] is not None:
        torch.mps.set_rng_state(state[1])
    net.train()
    n = sum(seen.values())
    print(f'HELD-BACK TILES {1 - sum(wrong.values()) / n:.2%} right of {n} ({len(held)} photos), sure {sure / n:.1%}, sure and wrong {sure_wrong / n:.2%}')
    for (w, g), c in sorted(wrong.items(), key=lambda t: -t[1])[:14]:
        print(f'   {names[w]} read as {names[g]}: {c} of {seen[w]}')


def main():
    a = argparse.ArgumentParser()
    a.add_argument('--resources', type=Path, required=True); a.add_argument('--out', type=Path, required=True)
    a.add_argument('--steps', type=int, default=3000); a.add_argument('--batch', type=int, default=256)
    a.add_argument('--exam', type=Path); a.add_argument('--seed', type=int, default=1); a.add_argument('--samples', action='store_true')
    a.add_argument('--tiles', type=Path); a.add_argument('--check', type=Path)
    a = a.parse_args()
    torch.manual_seed(a.seed); np.random.seed(a.seed)
    dev = 'mps' if torch.backends.mps.is_available() else 'cpu'
    names = ['empty'] + sorted(f.stem for f in (a.resources / 'reference/luminary/src/assets/ship-parts').glob('*.webp') if not f.stem.endswith('_mod'))
    learn, held = tile_photos(a.tiles, names) if a.tiles else ([], [])
    make = Maker(a.resources, dev, names, learn)
    examiner = Maker(a.resources, dev, names, held, 1.) if held else None
    print(f'{len(learn)} tile photos to learn from, {len(held)} held back')
    a.out.mkdir(parents=True, exist_ok=True)
    if a.samples:
        x, y = make.batch(48)
        im = (x.permute(0, 2, 3, 1).cpu().numpy() * 255).astype('uint8')
        Image.fromarray(np.concatenate([np.concatenate(list(im[r * 12:r * 12 + 12]), 1) for r in range(4)], 0)).resize((1728, 576)).save(a.out / 'samples.png')
        print([names[i] for i in y.tolist()]); return
    net = Net(len(names)).to(dev)
    if a.check:
        net.load_state_dict(torch.load(a.check, map_location=dev)['net'])
        a.steps = 0
    print(f'{len(names)} classes, {sum(p.numel() for p in net.parameters())} numbers, on {dev}', flush=True)
    opt = torch.optim.AdamW(net.parameters(), 3e-3, weight_decay=.02)
    plan = torch.optim.lr_scheduler.OneCycleLR(opt, 6e-3, total_steps=max(1, a.steps), pct_start=.15)
    t0 = time.time()
    for step in range(1, a.steps + 1):
        x, y = make.batch(a.batch)
        loss = F.cross_entropy(net(normalise(x)), y, label_smoothing=.03)
        opt.zero_grad(); loss.backward(); opt.step(); plan.step()
        if step % max(1, a.steps // 12) == 0 or step == 20:
            net.eval()
            with torch.no_grad():
                x, y = make.batch(1024); acc = (net(normalise(x)).argmax(1) == y).float().mean().item()
            net.train()
            real = f', real photos {exam(net, a.exam, names, dev)[0]}' if a.exam else ''
            print(f'step {step} {time.time() - t0:.0f}s loss {loss.item():.3f}, new artificial pictures {acc:.1%}{real}', flush=True)
            torch.save({'names': names, 'net': net.state_dict()}, a.out / 'model.pt')
    if held:
        tile_exam(net, examiner, held, names, dev)
    if a.exam:
        right, res = exam(net, a.exam, names, dev)
        print(f'REAL {right}/{len(res)} right (matching: {sum(i["matching"] == i["want"] for i, *_ in res)})')
        for i, got, conf, second in res:
            print('  ', 'ok   ' if got == i['want'] else 'WRONG', i['name'], got, f'{conf:.2f}', '' if got == i['want'] else f'want {i["want"]}', f'(next {second})' if conf < .9 else '')


main()
