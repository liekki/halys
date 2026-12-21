import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { frame, type View } from '../src/scene/camera';
import { layoutFleet } from '../src/scene/formation';
import { MODELS } from '../src/scene/models';

type Counts = Record<string, number>;

/** A fleet of boxes as long as the real models. */
function fleet(counts: Counts) {
  const f = new THREE.Group();
  for (const g of layoutFleet(Object.entries(counts).map(([key, count]) => ({ key, count, len: MODELS[key].len, still: !!MODELS[key].still, clear: MODELS[key].clear })))) {
    const squad = new THREE.Group();
    const len = MODELS[g.key].len;
    for (const s of g.ships) {
      const ship = new THREE.Mesh(new THREE.BoxGeometry(len, len * 0.3, len));
      ship.position.set(s.x, 0, s.z);
      squad.add(ship);
    }
    squad.position.set(g.x, 0, g.z);
    f.add(squad);
  }
  return f;
}

/** Screen bounds in CSS px. */
function bounds(f: THREE.Object3D, camera: THREE.Camera, { W, H }: View) {
  const b = { x0: Infinity, x1: -Infinity, y0: Infinity, y1: -Infinity };
  f.traverse((m) => {
    if (!(m instanceof THREE.Mesh)) return;
    const a = m.geometry.attributes.position;
    for (let i = 0; i < a.count; i++) {
      const v = new THREE.Vector3().fromBufferAttribute(a, i).applyMatrix4(m.matrixWorld).project(camera);
      const x = ((v.x + 1) / 2) * W, y = ((1 - v.y) / 2) * H;
      b.x0 = Math.min(b.x0, x);
      b.x1 = Math.max(b.x1, x);
      b.y0 = Math.min(b.y0, y);
      b.y1 = Math.max(b.y1, y);
    }
  });
  return b;
}

const FLEETS: Record<string, [Counts, Counts]> = {
  'one each': [{ interceptor: 1 }, { interceptor: 1 }],
  mixed: [{ interceptor: 3, cruiser: 2, dreadnought: 1 }, { cruiser: 2, starbase: 2 }],
  wide: [{ cruiser: 4 }, { starbase: 4 }],
  neutrals: [{ interceptor: 4 }, { ancient: 3, guardian: 1, gcds: 1 }],
  lopsided: [{ interceptor: 1 }, { interceptor: 8, cruiser: 4, dreadnought: 2, starbase: 4 }],
  full: [{ interceptor: 8, cruiser: 4, dreadnought: 2 }, { interceptor: 8, cruiser: 4, dreadnought: 2, starbase: 4 }],
};
const VIEWS: Record<string, View> = {
  'small phone, blueprint open': { W: 320, H: 480, top: 70, bottom: 150, side: 56 },
  'phone, blueprint open': { W: 393, H: 610, top: 70, bottom: 150, side: 56 },
  phone: { W: 393, H: 746, top: 110, bottom: 150, side: 56 },
  desktop: { W: 1280, H: 710, top: 70, bottom: 150, side: 466 },
};

describe.each(Object.entries(VIEWS))('framing: %s', (_, view) => {
  it.each(Object.entries(FLEETS))('%s: ships stay in the clear area, attacker below defender', (_, [a, d]) => {
    const A = fleet(a), D = fleet(d), camera = new THREE.PerspectiveCamera(26, 1, 0.1, 400);
    frame(A, D, camera, view);
    const ba = bounds(A, camera, view), bd = bounds(D, camera, view);
    for (const b of [ba, bd]) {
      expect(b.x0).toBeGreaterThanOrEqual(view.side - 0.5);
      expect(b.x1).toBeLessThanOrEqual(view.W - view.side + 0.5);
      expect(b.y0).toBeGreaterThanOrEqual(view.top - 0.5);
      expect(b.y1).toBeLessThanOrEqual(view.H - view.bottom + 0.5);
    }
    expect(bd.y1).toBeLessThan(ba.y0);
    // Centred in the clear band.
    expect(Math.min(ba.y0, bd.y0) - view.top).toBeCloseTo(view.H - view.bottom - Math.max(ba.y1, bd.y1), 0);
  });
});
