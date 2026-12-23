"""Cuts single tiles, photographed on white paper, out of their photos and straightens them.

    python ml/tiles.py --photos <dir> --resources <path>/resources --out <dir>

Each tile is recognised and straightened by matching its print to the tile scans. Writes NAME.png
(256x256, the whole tile) and tiles.json with the part and how surely it was found.
Photos already done are skipped.
"""
import argparse, json
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path
import cv2
import numpy as np

OUT = 256


def references(res):
    sift = cv2.SIFT_create(1500, contrastThreshold=.015)
    refs = {}
    for f in sorted((res / 'reference/luminary/src/assets/ship-parts').glob('*.webp')):
        if f.stem.endswith('_mod'):
            continue
        im = cv2.resize(cv2.imread(str(f)), (OUT, OUT), interpolation=cv2.INTER_CUBIC)
        refs[f.stem] = sift.detectAndCompute(cv2.cvtColor(im, cv2.COLOR_BGR2GRAY), None)
    return refs


def find(photo):
    """The dark thing lying on the paper: its outline, in a picture cut around it."""
    small = cv2.resize(photo, None, fx=.25, fy=.25, interpolation=cv2.INTER_AREA)
    g = cv2.cvtColor(small, cv2.COLOR_BGR2GRAY)
    paper = cv2.medianBlur(cv2.resize(g, None, fx=.25, fy=.25, interpolation=cv2.INTER_AREA), 51)
    paper = cv2.resize(paper, (g.shape[1], g.shape[0]))
    # Colour counts too: a glaring dark tile can be nearly as light as the paper, but bluer.
    lab = cv2.cvtColor(small, cv2.COLOR_BGR2LAB).astype(np.int16)
    warm = cv2.medianBlur(cv2.resize(lab[..., 2].astype(np.uint8), None, fx=.25, fy=.25), 51)
    blue = cv2.resize(warm, (g.shape[1], g.shape[0])).astype(np.int16) - lab[..., 2]
    mask = ((g < paper * .72) | (blue > 9)).astype(np.uint8)
    mask = cv2.morphologyEx(mask, cv2.MORPH_CLOSE, np.ones((9, 9), np.uint8))
    n, lab_, st, mid = cv2.connectedComponentsWithStats(mask)
    H, W = g.shape
    best = None
    for i in range(1, n):
        x, y, w, h, a = st[i]
        if a < 900 or w > W * .7 or h > H * .7:
            continue
        shape, _ = cv2.findContours((lab_[y:y + h, x:x + w] == i).astype(np.uint8), cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
        hull = cv2.convexHull(max(shape, key=cv2.contourArea))
        (_, (rw, rh), _) = turned = cv2.minAreaRect(hull)
        if min(rw, rh) < .45 * max(rw, rh) or cv2.contourArea(hull) < .75 * rw * rh or a < .6 * cv2.contourArea(hull):
            continue
        cut_off = x <= 1 or y <= 1 or x + w >= W - 1 or y + h >= H - 1
        off = np.hypot(mid[i][0] / W - .5, mid[i][1] / H - .5)
        if best is None or a * (1 - off) > best[0]:
            best = (a * (1 - off), x, y, w, h, hull + [x, y], cut_off)
    if best is None:
        return None
    _, x, y, w, h, hull, cut_off = best
    m = int(max(w, h) * .15)
    return [int(v * 4) for v in (max(0, x - m), max(0, y - m), min(W, x + w + m), min(H, y + h + m))], hull * 4, cut_off


def corners(hull):
    """The four-sided shape that hugs the outline: its four longest straight sides, met."""
    peri = cv2.arcLength(hull, True)
    q = cv2.approxPolyDP(hull, .015 * peri, True)[:, 0].astype(np.float64)
    if len(q) < 4:
        return None
    sides = sorted(range(len(q)), key=lambda i: -np.linalg.norm(q[(i + 1) % len(q)] - q[i]))[:4]
    lines = [np.cross([*q[i], 1], [*q[(i + 1) % len(q)], 1]) for i in sorted(sides)]
    meet = [np.cross(lines[i - 1], lines[i]) for i in range(4)]
    if any(abs(m[2]) < 1e-9 for m in meet):
        return None
    out = np.float32([m[:2] / m[2] for m in meet])
    if cv2.contourArea(out, True) < 0:
        out = out[::-1].copy()
    area = cv2.contourArea(hull)
    return out if cv2.isContourConvex(out.reshape(-1, 1, 2)) and area * .9 < cv2.contourArea(out) < area * 1.25 else None


def overlap(q, hull):
    both, _ = cv2.intersectConvexConvex(np.float32(q), np.float32(hull))
    return both / (cv2.contourArea(np.float32(q)) + cv2.contourArea(np.float32(hull)) - both)


def flatten(im):
    g = cv2.GaussianBlur(cv2.cvtColor(im, cv2.COLOR_BGR2GRAY).astype(np.float32), (0, 0), 1.5)
    g -= cv2.GaussianBlur(g, (0, 0), 20)
    return (g / (np.sqrt(cv2.GaussianBlur(g * g, (0, 0), 20)) + 4)).astype(np.float32)


def by_outline(photo, hull, res, parts):
    """For prints too glared to match point by point: try the outline each way round against the likely parts."""
    q = corners(hull)
    if q is None:
        return None
    square = np.float32([[0, 0], [OUT, 0], [OUT, OUT], [0, OUT]])
    best = []
    for turn in range(4):
        h = cv2.getPerspectiveTransform(square, np.roll(q, turn, 0))
        flat = cv2.warpPerspective(photo, h, (OUT, OUT), flags=cv2.INTER_AREA | cv2.WARP_INVERSE_MAP)
        for part in parts:
            ref = flatten(cv2.resize(cv2.imread(str(res / f'reference/luminary/src/assets/ship-parts/{part}.webp')), (OUT, OUT)))
            try:
                score, w = cv2.findTransformECC(ref, flatten(flat), np.eye(3, dtype=np.float32), cv2.MOTION_HOMOGRAPHY, (3, 60, 1e-4), None, 5)
            except cv2.error:
                continue
            best.append((float(score), part, h @ w))
    return max(best, key=lambda b: b[0]) if best else None


REFS = None


def one(job):
    global REFS
    f, res, out, likely = job
    cv2.setNumThreads(1)
    REFS = REFS or references(res)
    photo = cv2.imread(str(f))
    seen = find(photo)
    if seen is None:
        return f.name, {'part': None, 'why': 'no tile found'}
    box, hull, cut_off = seen
    if likely:
        got = by_outline(photo, hull, res, likely)
        if got is None or got[0] < .5:
            return f.name, {'part': None, 'why': 'print not recognised', 'score': got and round(got[0], 2), 'box': box}
        cv2.imwrite(str(out / f'{f.stem}.png'), cv2.warpPerspective(photo, got[2], (OUT, OUT), flags=cv2.INTER_AREA | cv2.WARP_INVERSE_MAP))
        return f.name, {'part': got[1], 'score': round(got[0], 2), 'box': box}
    x0, y0, x1, y1 = box
    cut = photo[y0:y1, x0:x1]
    z = 520 / max(cut.shape[:2])
    im = cv2.resize(cut, None, fx=z, fy=z, interpolation=cv2.INTER_AREA)
    sift = cv2.SIFT_create(2500, contrastThreshold=.01)
    kp, de = sift.detectAndCompute(cv2.createCLAHE(3, (6, 6)).apply(cv2.cvtColor(im, cv2.COLOR_BGR2GRAY)), None)
    found = []
    for name, (rk, rd) in REFS.items():
        pairs = [a for a, b in cv2.BFMatcher().knnMatch(rd, de, k=2) if a.distance < .8 * b.distance]
        if len(pairs) < 8:
            continue
        h, ok = cv2.findHomography(np.float32([rk[p.queryIdx].pt for p in pairs]), np.float32([kp[p.trainIdx].pt for p in pairs]), cv2.RANSAC, 4)
        if h is None:
            continue
        q = cv2.perspectiveTransform(np.float32([[[0, 0], [OUT, 0], [OUT, OUT], [0, OUT]]]), h)[0]
        area = cv2.contourArea(q)
        if not cv2.isContourConvex(q.reshape(-1, 1, 2)) or not .2 < area / (im.shape[0] * im.shape[1]) < 1.1:
            continue
        found.append((int(ok.sum()), name, h, q))
    found.sort(key=lambda t: -t[0])
    if not found:
        return f.name, {'part': None, 'why': 'print not recognised', 'box': box}
    n, name, h, q = found[0]
    whole = np.diag([z, z, 1.]) @ np.float64([[1, 0, -x0], [0, 1, -y0], [0, 0, 1]])
    if n < 10 or (not cut_off and overlap(q / z + [x0, y0], hull) < .8):
        return f.name, {'part': None, 'why': 'print not recognised', 'box': box}
    flat = cv2.warpPerspective(photo, np.linalg.inv(whole) @ h, (OUT, OUT), flags=cv2.INTER_AREA | cv2.WARP_INVERSE_MAP)
    cv2.imwrite(str(out / f'{f.stem}.png'), flat)
    return f.name, {'part': name, 'points': n, 'next': [found[1][1], found[1][0]] if len(found) > 1 else None, 'box': box}


if __name__ == '__main__':
    a = argparse.ArgumentParser()
    a.add_argument('--photos', type=Path, required=True); a.add_argument('--resources', type=Path, required=True); a.add_argument('--out', type=Path, required=True)
    a = a.parse_args()
    a.out.mkdir(parents=True, exist_ok=True)
    index = a.out / 'tiles.json'
    done = json.loads(index.read_text()) if index.exists() else {}
    todo = [f for f in sorted(a.photos.glob('*.jpg')) if f.name not in done]
    with ProcessPoolExecutor(6) as pool:
        done.update(pool.map(one, [(f, a.resources, a.out, None) for f in todo]))
        # Photos of one tile are taken one after another, so the nearest named photos say what an unreadable one can be.
        names = sorted(done)
        near = lambda i, step: next((done[n]['part'] for n in names[i::step] if done[n]['part']), None)
        again = [(a.photos / n, a.resources, a.out, sorted({near(i, 1), near(i, -1)} - {None})) for i, n in enumerate(names) if done[n]['part'] is None]
        done.update(pool.map(one, [j for j in again if j[3]]))
    index.write_text(json.dumps(done, indent=0, sort_keys=True))
    parts = {}
    for d in done.values():
        parts[d['part'] or d['why']] = parts.get(d['part'] or d['why'], 0) + 1
    print(f'{len(todo)} new, {len(done)} in all'); print(parts)
