"""Cuts the strips above the blueprints (silhouette, ship and class name) out of photos of whole species boards.

    python ml/strips.py --photos <dir> --list <boards.json> --resources <path>/resources --out <dir>

boards.json names each photo's board: {"photo.jpg": "orion", "other.jpg": "terran-union", ...}. Each photo is
laid flat by matching its print to a scan of a Terran board, as all boards share most of theirs. Writes one
picture per strip with its surroundings (SPAN), pictures of other places, and strips.json.
"""
import argparse, json
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path
import cv2
import numpy as np

SLOT = 260  # pixels per slot in the board scan
AT = {'interceptor': (82, 192), 'cruiser': (1020, 192), 'dreadnought': (1991, 192), 'starbase': (3191, 192)}
RHO = {'interceptor': (440, 192), 'cruiser': (1660, 192), 'starbase': (2850, 192)}
EXILES = {**{k: v for k, v in AT.items() if k != 'starbase'}, 'orbital': AT['starbase']}
PX = 130  # pixels per slot in what is written
SPAN = (-1, -1.4, 4.8, 2.3)  # what is cut, in slots from the blueprint's top left: x, y, width, height


def features(im, n=9000):
    return cv2.SIFT_create(n, contrastThreshold=.02).detectAndCompute(cv2.cvtColor(im, cv2.COLOR_BGR2GRAY), None)


def one(job):
    name, board, photos, scan, out = job
    cv2.setNumThreads(1)
    half = lambda im: cv2.resize(im, None, fx=.5, fy=.5, interpolation=cv2.INTER_AREA)
    im = cv2.imread(str(photos / name))
    (kr, dr), (k, d) = features(half(cv2.imread(str(scan)))), features(half(im))
    m = [a for a, b in cv2.BFMatcher().knnMatch(d, dr, k=2) if a.distance < .75 * b.distance]
    H, ok = cv2.findHomography(np.float32([kr[a.trainIdx].pt for a in m]) * 2, np.float32([k[a.queryIdx].pt for a in m]) * 2, cv2.USAC_MAGSAC, 6, maxIters=20000)
    if H is None or ok.sum() < 60:
        return [], f'{name}: not matched'
    rows, rnd = [], np.random.default_rng(int.from_bytes(name.encode()[:6], 'little'))
    places = [(ship, x, y) for ship, (x, y) in {'rho_indi': RHO, 'exiles': EXILES}.get(board, AT).items()]
    # Places without a strip: further down the board, and the table above it.
    places += [('none', rnd.uniform(-200, 3300), rnd.uniform(420, 1900)) for _ in range(4)] + [('none', rnd.uniform(0, 3000), -520)]
    W, Hh = round(SPAN[2] * PX), round(SPAN[3] * PX)
    for n, (ship, x, y) in enumerate(places):
        s = SLOT / PX
        T = np.array([[s, 0, x + SPAN[0] * SLOT], [0, s, y + SPAN[1] * SLOT], [0, 0, 1]])
        # Twice as fine, then averaged: photos can be sharper than what is written.
        cut = cv2.warpPerspective(im, H @ T @ np.diag([.5, .5, 1]), (2 * W, 2 * Hh), flags=cv2.INTER_LINEAR | cv2.WARP_INVERSE_MAP)
        seen = cv2.warpPerspective(np.full(im.shape[:2], 255, np.uint8), H @ T, (W, Hh), flags=cv2.INTER_NEAREST | cv2.WARP_INVERSE_MAP)
        core = seen[round(.6 * PX):round(1.5 * PX), round(.7 * PX):round(4 * PX)]
        if (core == 0).mean() > .03:
            continue
        f = f'{Path(name).stem}-{n}.png'
        cv2.imwrite(str(out / f), half(cut))
        rows.append({'file': f, 'photo': name, 'board': board, 'ship': ship})
    return rows, None


if __name__ == '__main__':
    a = argparse.ArgumentParser()
    for k in ('photos', 'list', 'resources', 'out'):
        a.add_argument('--' + k, type=Path, required=True)
    a = a.parse_args()
    a.out.mkdir(parents=True, exist_ok=True)
    boards = json.loads(a.list.read_text())
    with ProcessPoolExecutor(6) as ex:
        done = list(ex.map(one, [(n, b, a.photos, a.resources / 'reference/tts-eclipse/art/player_board_1.jpg', a.out) for n, b in sorted(boards.items())]))
    for _, bad in done:
        if bad:
            print(bad)
    rows = [r for rs, _ in done for r in rs]
    (a.out / 'strips.json').write_text(json.dumps(rows, indent=1))
    print(len(rows), 'pictures,', sum(r['ship'] != 'none' for r in rows), 'strips')
