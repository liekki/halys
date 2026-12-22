import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { loadModel } from '../src/scene/models';
import { SHIPS } from '../src/scene/ships';

/** Lopsided on purpose, like their miniatures. */
const UNEVEN = ['magellan-cruiser', 'magellan-starbase', 'lyra-cruiser', 'guardian'];

const geometryOf = (name: string) => {
  const found: THREE.BufferGeometry[] = [];
  SHIPS[name]().traverse((o) => o instanceof THREE.Mesh && found.push(o.geometry));
  expect(found).toHaveLength(1);
  return found[0];
};

describe.each(Object.keys(SHIPS))('%s, built in code', (name) => {
  const g = geometryOf(name), pos = g.getAttribute('position'), normal = g.getAttribute('normal');

  it('is a sound mesh within the triangle budget', () => {
    expect(pos.count).toBeGreaterThan(0);
    expect(pos.count / 3).toBeLessThanOrEqual(4000);
    expect([...pos.array].every(Number.isFinite)).toBe(true);
    for (let i = 0; i < normal.count; i++) expect(Math.hypot(normal.getX(i), normal.getY(i), normal.getZ(i))).toBeCloseTo(1, 1);
  });

  it('faces outward: triangles wound the way their normals point', () => {
    const at = (a: THREE.BufferAttribute | THREE.InterleavedBufferAttribute, i: number) => new THREE.Vector3().fromBufferAttribute(a, i);
    let wrong = 0;
    for (let i = 0; i < pos.count; i += 3) {
      const face = at(pos, i + 1).sub(at(pos, i)).cross(at(pos, i + 2).sub(at(pos, i)));
      if (face.length() > 1e-9 && face.dot(at(normal, i).add(at(normal, i + 1)).add(at(normal, i + 2))) < 0) wrong++;
    }
    expect(wrong).toBe(0);
  });

  it.skipIf(UNEVEN.includes(name))('is as wide to port as to starboard', () => {
    g.computeBoundingBox();
    expect(g.boundingBox!.max.z).toBeCloseTo(-g.boundingBox!.min.z, 5);
  });

  it('loads at the length of its type, engines astern', async () => {
    const m = await loadModel(name);
    const size = new THREE.Box3().setFromObject(m.holder).getSize(new THREE.Vector3());
    expect(Math.max(size.x, size.y, size.z)).toBeCloseTo(m.meta.len, 5);
    if (m.meta.still) expect(m.nozzles).toEqual([]);
    else {
      expect(m.nozzles.length).toBeGreaterThan(0);
      const stern = new THREE.Box3().setFromObject(m.holder).min.x;
      const own = SHIPS[name]().userData.engines;
      for (const n of m.nozzles) {
        if (own) expect(n.x).toBeLessThan(0);
        else expect(n.x).toBeCloseTo(stern, 5);
      }
    }
  });
});

it("Orion's interceptor is smaller than the others and covers less than its cruiser", async () => {
  const [own, terran, cruiser] = await Promise.all(['orion-interceptor', 'interceptor', 'orion-cruiser'].map(loadModel));
  const area = (m: typeof own) => {
    const s = new THREE.Box3().setFromObject(m.holder).getSize(new THREE.Vector3());
    return s.x * s.z;
  };
  expect(own.meta.len).toBeCloseTo(terran.meta.len * 0.7, 5);
  expect(area(own)).toBeLessThan(area(cruiser));
});
