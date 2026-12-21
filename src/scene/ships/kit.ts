// Shapes for building ships in code. Ship space: bow towards +x, y up, z to starboard; any size, since
// the loader centres and scales. Every shape is a plain triangle list with its own normals.
import * as THREE from 'three';
import { mergeGeometries, toCreasedNormals } from 'three/addons/utils/BufferGeometryUtils.js';

export type Geo = THREE.BufferGeometry;
export type P2 = [number, number];
export type P3 = [number, number, number];

export const range = (n: number) => Array.from({ length: n }, (_, i) => i);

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

/** The outline drawn in by `d` along every edge. */
function shrink(outline: P2[], d: number): P2[] {
  const area = outline.reduce((t, [x, z], i) => { const [u, w] = outline[(i + 1) % outline.length]; return t + x * w - u * z; }, 0);
  const n = outline.length, side = Math.sign(area);
  /** Inward normal of the edge from a to b. */
  const inward = (a: P2, b: P2): P2 => { const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1; return [(-(b[1] - a[1]) / l) * side, ((b[0] - a[0]) / l) * side]; };
  return outline.map((p, i): P2 => {
    const u = inward(outline[(i + n - 1) % n], p), v = inward(p, outline[(i + 1) % n]);
    // Along the corner's bisector; sharp corners are held back so they don't shoot across.
    const k = d / Math.max(0.35, 1 + u[0] * v[0] + u[1] * v[1]);
    return [p[0] + (u[0] + v[0]) * k, p[1] + (u[1] + v[1]) * k];
  });
}

/** A plate from an outline seen from above ([x, z]), whose top edge is drawn in by `inset`. */
export function plate(outline: P2[], y: P2, inset = 0): Geo {
  return skin([outline.map(([x, z]): P3 => [x, y[0], z]), shrink(outline, inset).map(([x, z]): P3 => [x, y[1], z])]);
}

/** A plate whose corners each have their own bottom and top: [x, z, bottom, top]. For wings and sloping hulls. */
export const sheet = (corners: [number, number, number, number][]): Geo =>
  skin([corners.map(([x, z, b]): P3 => [x, b, z]), corners.map(([x, z, , t]): P3 => [x, t, z])]);

/** An upright plate from its outline seen from the side ([x, y]), between two z values. */
export const fin = (profile: P2[], z: P2): Geo => skin(z.map((at) => profile.map(([x, y]): P3 => [x, y, at])));

/** A round (or few-sided) tube along x, from one x and radius to another. */
export function tube(x: P2, r: P2, y: number, z: number, sides = 10): Geo {
  const ring = (at: number, rad: number): P3[] =>
    Array.from({ length: sides }, (_, i) => { const a = ((i + 0.5) / sides) * Math.PI * 2; return [at, y + Math.cos(a) * rad, z + Math.sin(a) * rad]; });
  const g = skin([ring(x[0], r[0]), ring(x[1], r[1])]);
  return sides < 9 ? g : toCreasedNormals(g, 0.9);
}

/** An upright drum: y from bottom to top, with its radius at each. */
export function drum(y: P2, r: P2, x: number, z: number, sides = 24): Geo {
  const ring = (at: number, rad: number): P3[] =>
    Array.from({ length: sides }, (_, i) => { const a = ((i + 0.5) / sides) * Math.PI * 2; return [x + Math.cos(a) * rad, at, z + Math.sin(a) * rad]; });
  const g = skin([ring(y[0], r[0]), ring(y[1], r[1])]);
  return sides < 9 ? g : toCreasedNormals(g, 0.6);
}

/** A ball, or a flattened one. */
export const ball = (r: number, x: number, y: number, z: number, flat = 1): Geo =>
  new THREE.SphereGeometry(r, 16, 10).scale(1, flat, 1).translate(x, y, z);

/** A rounded body along x. Each station: x, half height, half width, and how far its middle is off the axis (y, z). */
export function pod(stations: [number, number, number, number?, number?][], sides = 16, crease = 0.7): Geo {
  return toCreasedNormals(
    skin(stations.map(([x, h, w, y = 0, z = 0]) => range(sides).map((i): P3 => { const a = ((i + 0.5) / sides) * Math.PI * 2; return [x, y + Math.cos(a) * h, z + Math.sin(a) * w]; }))),
    crease,
  );
}

/** A long seed shape along x: a ridge, blister or fuel tank. */
export const seed = (length: number, h: number, w: number, at: P3, sides = 8): Geo =>
  pod([[-0.5, 0.05], [-0.4, 0.6], [-0.15, 1], [0.15, 1], [0.4, 0.6], [0.5, 0.05]].map(([x, k]) => [x * length, h * k, w * k]), sides, 1).translate(...at);

/** A body turned on the upright axis, from its outline [radius, y] going up. */
export const turned = (outline: P2[], sides = 24, crease = 0.6): Geo =>
  toCreasedNormals(skin(outline.map(([r, y]) => range(sides).map((i): P3 => { const a = ((i + 0.5) / sides) * Math.PI * 2; return [Math.cos(a) * Math.max(r, 0.002), y, Math.sin(a) * Math.max(r, 0.002)]; }))), crease);

/** A curved thorn or fin: at each point of its path, half its length along x and half its thickness. */
export function thorn(path: [...P3, number][], thick = 0.04): Geo {
  const n = path.length;
  return skin(
    path.map(([x, y, z, half], i): P3[] => {
      const [, y0, z0] = path[Math.max(0, i - 1)], [, y1, z1] = path[Math.min(n - 1, i + 1)];
      const l = Math.hypot(y1 - y0, z1 - z0) || 1, t = thick * (1 - (i / (n - 1)) * 0.8), ny = (-(z1 - z0) / l) * t, nz = ((y1 - y0) / l) * t;
      return [[x + half, y, z], [x, y + ny, z + nz], [x - half, y, z], [x, y - ny, z - nz]];
    }),
  );
}

/** A curved panel: sections along x, each a line of [y, z] points across it, given a thickness downward. */
export const shell = (sections: [number, P2[]][], thick = 0.05): Geo =>
  toCreasedNormals(skin(sections.map(([x, line]): P3[] => [...line.map(([y, z]): P3 => [x, y, z]), ...line.slice().reverse().map(([y, z]): P3 => [x, y - thick, z * 0.985])])), 0.5);

/** Copies of a shape turned evenly around the lengthwise axis. */
export const rolled = (n: number, g: Geo, start = 0): Geo[] => range(n).map((i) => g.clone().rotateX(start + (i / n) * Math.PI * 2));

/** Copies of a shape turned evenly around the upright axis. */
export const around = (n: number, g: Geo, start = 0): Geo[] => Array.from({ length: n }, (_, i) => g.clone().rotateY(start + (i / n) * Math.PI * 2));

/** A box by its size and centre, with the top narrowed by `taper` on every side. */
export function block(size: P3, at: P3, taper = 0): Geo {
  const [l, h, w] = size.map((s) => s / 2), [x, y, z] = at;
  const ring = (dy: number, t: number): P3[] => [[x - l + t, y + dy, z - w + t], [x + l - t, y + dy, z - w + t], [x + l - t, y + dy, z + w - t], [x - l + t, y + dy, z + w - t]];
  return skin([ring(-h, 0), ring(h, taper)]);
}

/** The shape and its mirror image on the port side. */
export function pair(shape: Geo): Geo[] {
  const g = shape.index ? shape.toNonIndexed() : shape;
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

/** One mesh from all the parts. `engines`: where the exhaust comes out, if not simply at the rearmost points. */
export function ship(parts: Geo[], engines?: P3[]): THREE.Object3D {
  const plain = parts.map((p) => {
    const g = p.index ? p.toNonIndexed() : p.clone();
    for (const name of Object.keys(g.attributes)) if (name !== 'position' && name !== 'normal') g.deleteAttribute(name);
    return g;
  });
  const group = new THREE.Group();
  group.add(new THREE.Mesh(mergeGeometries(plain)!, new THREE.MeshStandardMaterial()));
  if (engines) group.userData.engines = engines;
  return group;
}
