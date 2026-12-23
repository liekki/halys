import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { frame } from '../src/scene/camera';
import { sectorTile, slantAt, type View } from '../src/scene/tile';
import { layoutFleet } from '../src/scene/formation';
import { loadModel, MODELS, PLUME, type ModelProto } from '../src/scene/models';

type Counts = Record<string, number>;

// No OBJ files here: ships are the stand-ins, and the GCDS its real model.
vi.spyOn(console, 'warn').mockImplementation(() => {});
const PROTOS: Record<string, ModelProto> = Object.fromEntries(await Promise.all(Object.keys(MODELS).map(async (k) => [k, await loadModel(k)])));

/** Every vertex on screen, in CSS px. */
function screenPoints(f: THREE.Object3D, camera: THREE.Camera, { W, H }: View) {
  const out: [number, number][] = [];
  f.traverse((m) => {
    if (!(m instanceof THREE.Mesh)) return;
    const a = m.geometry.attributes.position;
    for (let i = 0; i < a.count; i++) {
      const v = new THREE.Vector3().fromBufferAttribute(a, i).applyMatrix4(m.matrixWorld).project(camera);
      out.push([((v.x + 1) / 2) * W, ((1 - v.y) / 2) * H]);
    }
  });
  return out;
}

/** Screen bounds in CSS px. */
function bounds(f: THREE.Object3D, camera: THREE.Camera, view: View) {
  const b = { x0: Infinity, x1: -Infinity, y0: Infinity, y1: -Infinity };
  for (const [x, y] of screenPoints(f, camera, view)) {
    b.x0 = Math.min(b.x0, x);
    b.x1 = Math.max(b.x1, x);
    b.y0 = Math.min(b.y0, y);
    b.y1 = Math.max(b.y1, y);
  }
  return b;
}

const hexCorners = (view: View) => Array.from({ length: 6 }, (_, i) => sectorTile(view).project(Math.cos((i * Math.PI) / 3), Math.sin((i * Math.PI) / 3)));

const FLEETS: Record<string, [Counts, Counts]> = {
  'one each': [{ interceptor: 1 }, { interceptor: 1 }],
  mixed: [{ interceptor: 3, cruiser: 2, dreadnought: 1 }, { cruiser: 2, starbase: 2 }],
  wide: [{ cruiser: 4 }, { starbase: 4 }],
  neutrals: [{ interceptor: 4 }, { ancient: 3, guardian: 1, gcds: 1 }],
  lopsided: [{ interceptor: 1 }, { interceptor: 8, cruiser: 4, dreadnought: 2, starbase: 4 }],
  full: [{ interceptor: 8, cruiser: 4, dreadnought: 2 }, { interceptor: 8, cruiser: 4, dreadnought: 2, starbase: 4 }],
};
const VIEWS: Record<string, View> = {
  'small phone': { W: 375, H: 360, top: 70, bottom: 10, side: -30 },
  'phone, browser': { W: 412, H: 424, top: 70, bottom: 10, side: -33 },
  'phone, installed': { W: 412, H: 470, top: 110, bottom: 10, side: -33 },
  laptop: { W: 1280, H: 410, top: 80, bottom: 104, side: 373, centred: true },
  desktop: { W: 1770, H: 850, top: 90, bottom: 104, side: 618, centred: true },
  'narrow window': { W: 600, H: 900, top: 90, bottom: 104, side: 33, centred: true },
  // Room for the hex's corners to run off the sides.
  'tall phone': { W: 430, H: 622, top: 89, bottom: 90, side: -34 },
};

describe.each(Object.entries(VIEWS))('framing: %s', (_, view) => {
  it.each(Object.entries(FLEETS))('%s: ships and exhaust stay in the hex, attacker below defender', (_, [a, d]) => {
    const A = rows(a), D = rows(d), camera = new THREE.PerspectiveCamera(26, 1, 0.1, 400);
    frame(A, D, camera, view);
    const ba = bounds(A, camera, view), bd = bounds(D, camera, view);
    const corners = hexCorners(view);
    for (const f of [A, D])
      for (const [x, y] of screenPoints(f, camera, view))
        corners.forEach(([x0, y0], i) => {
          const [x1, y1] = corners[(i + 1) % 6];
          expect((x1 - x0) * (y - y0) - (y1 - y0) * (x - x0)).toBeGreaterThan(0); // on the inner side of every edge
        });
    expect(bd.y1).toBeLessThan(ba.y0);
    // Clear space at the near and far sides, exhaust included.
    const ys = corners.map((c) => c[1]), near = Math.max(...ys), far = Math.min(...ys);
    expect(near - ba.y1).toBeGreaterThan(0.045 * (near - far));
    expect(bd.y0 - far).toBeGreaterThan(0.045 * (near - far));
    // The hex's corners may run off the field, ships may not.
    expect(Math.min(ba.x0, bd.x0)).toBeGreaterThan(0);
    expect(Math.max(ba.x1, bd.x1)).toBeLessThan(view.W);
  });
});

/** The real ships, or stand-ins, with a line for each exhaust plume. */
function rows(counts: Counts) {
  const f = new THREE.Group();
  for (const g of layoutFleet(Object.entries(counts).map(([key, count]) => ({ key, count, len: MODELS[key].len, still: !!MODELS[key].still, reach: PROTOS[key].reach })))) {
    const { holder, turn, nozzles, meta } = PROTOS[g.key];
    const squad = new THREE.Group();
    for (const s of g.ships) {
      const ship = holder.clone(true);
      ship.quaternion.copy(turn);
      ship.position.set(s.x, 0, s.z);
      squad.add(ship);
      for (const n of nozzles) {
        const plume = new THREE.Mesh(new THREE.BufferGeometry().setFromPoints([n, n.clone().setX(n.x - PLUME * meta.len)]));
        plume.position.copy(ship.position);
        plume.userData = { glow: true };
        squad.add(plume);
      }
    }
    squad.position.set(g.x, 0, g.z);
    f.add(squad);
  }
  return f;
}

describe.each(Object.entries(VIEWS))('row spacing: %s', (_, view) => {
  it.each(Object.entries({ ...FLEETS, reported: [{ dreadnought: 1, starbase: 1 }, { gcds: 1 }] as [Counts, Counts] }))(
    '%s: clear space between adjacent rows, exhaust included',
    (_, [a, d]) => {
      const A = rows(a), D = rows(d), camera = new THREE.PerspectiveCamera(26, 1, 0.1, 400);
      frame(A, D, camera, view);
      for (const [fleet, attacker] of [[A, true], [D, false]] as const) {
        const bs = fleet.children.map((s) => bounds(s, camera, view));
        for (let i = 1; i < bs.length; i++) expect(attacker ? bs[i].y0 - bs[i - 1].y1 : bs[i - 1].y0 - bs[i].y1).toBeGreaterThan(1);
      }
    },
  );
});

it.each(Object.entries(VIEWS))('the hex is drawn where the camera sees the battle plane: %s', (_, view) => {
  const camera = new THREE.PerspectiveCamera(26, 1, 0.1, 400);
  const { centre, radius } = frame(rows({ interceptor: 2, cruiser: 1 }), rows({ ancient: 2 }), camera, view);
  const { project } = sectorTile(view);
  for (const [u, v] of [[0, 0], [1, 0], [-0.5, 0.8], [0.5, -0.8]]) {
    const p = new THREE.Vector3(u * radius, 0, centre.z + v * radius).project(camera), [x, y] = project(u, v);
    expect(((p.x + 1) / 2) * view.W).toBeCloseTo(x, 3);
    expect(((1 - p.y) / 2) * view.H).toBeCloseTo(y, 3);
  }
});

/** How far the point where the fleets meet is from the hex's centre on screen, in CSS px; positive is nearer the viewer. */
function meetingOffset([a, d]: [Counts, Counts], view: View) {
  const A = rows(a), D = rows(d), camera = new THREE.PerspectiveCamera(26, 1, 0.1, 400);
  frame(A, D, camera, view);
  return (bounds(A, camera, view).y0 + bounds(D, camera, view).y1) / 2 - sectorTile(view).project(0, 0)[1];
}

describe('the fleets face each other near the middle of the hex', () => {
  const view = VIEWS['phone, browser'];
  const even = { default: [{ interceptor: 2, cruiser: 1 }, { ancient: 2 }], 'one each': FLEETS['one each'], mixed: FLEETS.mixed, wide: FLEETS.wide } as Record<string, [Counts, Counts]>;
  it.each(Object.entries(even))('%s', (_, fleets) => expect(Math.abs(meetingOffset(fleets, view))).toBeLessThan(12));

  it('gives way when one fleet is much deeper, so the ships stay large', () => {
    const { lopsided: [a, d] } = FLEETS;
    // The deep fleet is the far one: the meeting point moves towards the viewer, and mirrored the other way.
    expect(meetingOffset([a, d], view)).toBeGreaterThan(20);
    expect(meetingOffset([{ interceptor: 8, cruiser: 4, dreadnought: 2, starbase: 4 }, { interceptor: 1 }], view)).toBeLessThan(-20);
  });
});

it.each(['laptop', 'desktop', 'narrow window'])('on wide windows the hex is centred in the clear part: %s', (name) => {
  const view = VIEWS[name], ys = hexCorners(view).map((c) => c[1]);
  expect(Math.min(...ys) - view.top).toBeCloseTo(view.H - view.bottom - Math.max(...ys), 3);
});

it('finds the slanted sides of the hex', () => {
  const tile = sectorTile(VIEWS.desktop), left = tile.project(-1, 0)[0];
  for (const v of [-0.6, 0.6]) {
    const [x, y] = tile.project(-1 + Math.abs(v) / Math.sqrt(3), v);
    expect(left + slantAt(tile, y)).toBeCloseTo(x, 3);
  }
});
