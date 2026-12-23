import * as THREE from 'three';
import { expect, it, vi } from 'vitest';
import { frame } from '../src/scene/camera';
import { FOV, sectorTile } from '../src/scene/tile';
import { drawPlanet, Planet, REACH } from '../src/scene/planet';

// No canvas here: the globe's surface is painted on nothing.
vi.stubGlobal('document', { createElement: () => ({ getContext: () => ({ createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }), putImageData() {} }) }) });

/** Repeatable numbers from 0 up to 1. */
const seeded = (seed: number) => () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const specs = Array.from({ length: 500 }, (_, i) => drawPlanet(seeded(i * 7919 + 1)));

/** How far a point is inside the nearest slanted side of a hex of radius `size`. */
const inside = (u: number, v: number, size = 1) => (Math.sqrt(3) * size - Math.sqrt(3) * Math.abs(u) - Math.abs(v)) / 2;

it('comes with a ring or a moon, on the two slanted sides without a + button', () => {
  expect(new Set(specs.map((p) => p.company))).toEqual(new Set(['ring', 'moon']));
  expect(new Set(specs.map((p) => `${Math.sign(p.u)},${Math.sign(p.v)}`))).toEqual(new Set(['1,1', '-1,-1']));
});

it('reaches over the side of the hex, but shows more than half, clear of the ships', () => {
  for (const { u, v, r } of specs) {
    expect(inside(u, v)).toBeGreaterThan(0);
    expect(inside(u, v)).toBeLessThan(r);
    expect(Math.abs(v)).toBeLessThan(Math.sqrt(3) / 2);
    expect(Math.abs(u) - r * REACH).toBeGreaterThan(0.24); // its ring or moon too
    expect(Math.abs(u)).toBeLessThan(0.86); // the globe's middle is on screen on phones
  }
});

it('is muted inside the frame of the hex as seen from the camera, and solid outside it', () => {
  const camera = new THREE.PerspectiveCamera(FOV, 1, 0.1, 400);
  const view = { W: 390, H: 449, top: 89, bottom: 104, side: -31 };
  const { centre, radius } = frame(new THREE.Group(), new THREE.Group(), camera, view);
  const planet = new Planet(specs[0]);
  planet.place(centre, radius, camera, 0.9, () => 0.5);
  const [inner, outer] = planet.group.children[0].children.map((m) => (m as THREE.Mesh).material as THREE.Material);
  expect(outer.opacity).toBeGreaterThan(inner.opacity);
  /** Which parts something seen at (u, v) on the hex, but further away, is drawn in. */
  const parts = (u: number, v: number) => {
    const p = new THREE.Vector3(centre.x + u * radius, 0, centre.z + v * radius).sub(camera.position).multiplyScalar(1.3).add(camera.position);
    const seen = (m: THREE.Material) => m.clippingPlanes![m.clipIntersection ? 'some' : 'every']((s) => s.distanceToPoint(p) > 0);
    return [seen(inner), seen(outer)];
  };
  for (const [u, v] of [[0.88, 0], [-0.88, 0], [0, 0.77], [0, -0.77], [0.66, 0.38], [-0.66, -0.38]]) {
    expect(parts(u, v)).toEqual([true, false]);
    expect(parts(u * 1.05, v * 1.05)).toEqual([false, true]);
  }
});

it('floats wholly below the tile, behind its spot on it, at any time', () => {
  const camera = new THREE.PerspectiveCamera(FOV, 1, 0.1, 400);
  const view = { W: 390, H: 449, top: 89, bottom: 104, side: -31 };
  const { centre, radius } = frame(new THREE.Group(), new THREE.Group(), camera, view);
  for (const spec of specs.slice(0, 60)) {
    const planet = new Planet(spec);
    planet.place(centre, radius, camera, 1, () => 1);
    for (const t of [0, 10, 25]) {
      planet.turn(t);
      expect(new THREE.Box3().setFromObject(planet.group).max.y).toBeLessThan(0);
    }
    const p = planet.group.position.clone().project(camera), [x, y] = sectorTile(view).project(spec.u, spec.v);
    expect(((p.x + 1) / 2) * view.W).toBeCloseTo(x, 3);
    expect(((1 - p.y) / 2) * view.H).toBeCloseTo(y, 3);
  }
});
