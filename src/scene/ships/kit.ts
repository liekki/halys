// Shapes for building ships in code. Ship space: bow towards +x, y up, z to starboard; any size, since
// the loader centres and scales. Every shape is a plain triangle list with its own normals.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

export type Geo = THREE.BufferGeometry;
export type P2 = [number, number];
export type P3 = [number, number, number];

const V = (p: P3) => new THREE.Vector3(...p);

/** Triangles with one normal each (hard edges), wound so they face outward. */
function solid(tris: P3[]): Geo {
  let volume = 0;
  for (let i = 0; i < tris.length; i += 3) volume += V(tris[i]).dot(V(tris[i + 1]).cross(V(tris[i + 2])));
  const out = volume < 0 ? tris.flatMap((_, i) => (i % 3 ? [] : [tris[i], tris[i + 2], tris[i + 1]])) : tris;
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(out.flat(), 3));
  g.computeVertexNormals();
  return g;
}

/** A closed solid through rings of equally many points; the first and last ring are capped. */
export function skin(rings: P3[][]): Geo {
  const tris: P3[] = [];
  const n = rings[0].length;
  for (let r = 1; r < rings.length; r++)
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n, a = rings[r - 1][i], b = rings[r - 1][j], c = rings[r][j], d = rings[r][i];
      tris.push(a, b, c, a, c, d);
    }
  // Flatten a cap along the axis it faces most, to triangulate outlines with notches too.
  const cap = (ring: P3[], flip: boolean) => {
    const normal = new THREE.Vector3();
    ring.forEach((p, i) => normal.add(V(p).cross(V(ring[(i + 1) % n]))));
    const s = normal.toArray().map(Math.abs), drop = s.indexOf(Math.max(...s));
    const flat = ring.map((p) => new THREE.Vector2(...(p.filter((_, k) => k !== drop) as P2)));
    for (const t of THREE.ShapeUtils.triangulateShape(flat, [])) {
      const [a, b, c] = t.map((k) => ring[k]);
      const same = V(b).sub(V(a)).cross(V(c).sub(V(a))).dot(normal) > 0;
      tris.push(...(same !== flip ? [a, b, c] : [a, c, b]));
    }
  };
  cap(rings[0], true);
  cap(rings[rings.length - 1], false);
  return solid(tris);
}

export interface Section {
  x: number;
  /** Half width at the bottom and at the top. */
  w: P2;
  /** Bottom and top. */
  y: P2;
  /** How much the four edges are cut off. */
  cut?: number;
}

/** A hull along x: eight-sided sections, flat on top and bottom. */
export const hull = (sections: Section[]): Geo =>
  skin(
    sections.map(({ x, w: [wb, wt], y: [b, t], cut = 0.03 }): P3[] => [
      [x, b, -wb + cut], [x, b, wb - cut], [x, b + cut, wb], [x, t - cut, wt],
      [x, t, wt - cut], [x, t, -wt + cut], [x, t - cut, -wt], [x, b + cut, -wb],
    ]),
  );

/** A plate from an outline seen from above ([x, z]), whose top edge is drawn in by `inset`. */
export function plate(outline: P2[], y: P2, inset = 0): Geo {
  const cx = outline.reduce((t, p) => t + p[0], 0) / outline.length, cz = outline.reduce((t, p) => t + p[1], 0) / outline.length;
  const pull = (v: number, c: number) => v - Math.sign(v - c) * Math.min(inset, Math.abs(v - c));
  return skin([outline.map(([x, z]): P3 => [x, y[0], z]), outline.map(([x, z]): P3 => [pull(x, cx), y[1], pull(z, cz)])]);
}

/** A box by its size and centre, with the top narrowed by `taper` on every side. */
export function block(size: P3, at: P3, taper = 0): Geo {
  const [l, h, w] = size.map((s) => s / 2), [x, y, z] = at;
  const ring = (dy: number, t: number): P3[] => [[x - l + t, y + dy, z - w + t], [x + l - t, y + dy, z - w + t], [x + l - t, y + dy, z + w - t], [x - l + t, y + dy, z + w - t]];
  return skin([ring(-h, 0), ring(h, taper)]);
}

/** The shape and its mirror image on the port side. */
export function pair(g: Geo): Geo[] {
  const m = g.clone().scale(1, 1, -1);
  for (const name of ['position', 'normal']) {
    const a = m.getAttribute(name);
    for (let i = 0; i < a.count; i += 3) {
      const b = new THREE.Vector3().fromBufferAttribute(a, i + 1), c = new THREE.Vector3().fromBufferAttribute(a, i + 2);
      a.setXYZ(i + 1, c.x, c.y, c.z);
      a.setXYZ(i + 2, b.x, b.y, b.z);
    }
  }
  return [g, m];
}

/** One mesh from all the parts. */
export function ship(parts: Geo[]): THREE.Object3D {
  const plain = parts.map((p) => {
    const g = p.index ? p.toNonIndexed() : p.clone();
    for (const name of Object.keys(g.attributes)) if (name !== 'position' && name !== 'normal') g.deleteAttribute(name);
    return g;
  });
  const group = new THREE.Group();
  group.add(new THREE.Mesh(mergeGeometries(plain)!, new THREE.MeshStandardMaterial()));
  return group;
}
