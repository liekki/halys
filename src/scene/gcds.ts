// The GCDS (Galactic Center Defense System), modelled in code after photos and a side render of the
// miniature: a stepped upper dome crowned with crystal spires around a central eye, with gun claws in
// arched niches and a skirt of panels under its rim; a wide greebled core at the waist with two open
// ring arcs on arms; and a deep, ribbed lower bowl with gun shelves and hanging crystal clusters.
// Original geometry (no game assets).
// Model space: y up, radius ≈ 1; the caller scales it to its length.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { rng } from './lighting';

type Pt = [number, number]; // [radius, y]

/** A lathe with a hard crease at every profile point (one band per segment), so the tiers read as steps. */
const lathe = (profile: Pt[], segments = 48) =>
  mergeGeometries(profile.slice(1).map((p, i) => new THREE.LatheGeometry([profile[i], p].map(([r, y]) => new THREE.Vector2(r, y)), segments)))!;

/** Height of a lathe profile at radius r (profile ordered by radius, one y per r). */
function heightAt(profile: Pt[], r: number): number {
  for (let i = 1; i < profile.length; i++) {
    const [r0, y0] = profile[i - 1], [r1, y1] = profile[i];
    if ((r - r0) * (r - r1) <= 0 && r1 !== r0) return y0 + ((y1 - y0) * (r - r0)) / (r1 - r0);
  }
  return profile[profile.length - 1][1];
}

/** A box placed at `pos`, rotated so its local +y points along `up` and spun by `spin` around it. */
function box(w: number, h: number, d: number, pos: THREE.Vector3, up = new THREE.Vector3(0, 1, 0), spin = 0, anchorBase = true) {
  const g = new THREE.BoxGeometry(w, h, d);
  if (anchorBase) g.translate(0, h / 2, 0);
  g.rotateY(spin);
  g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), up.clone().normalize()));
  g.translate(pos.x, pos.y, pos.z);
  return g;
}

/** Unit vectors for angle a: outward (radial) and along the circle (tangent). */
const dirs = (a: number) => ({ out: new THREE.Vector3(Math.cos(a), 0, Math.sin(a)), tan: new THREE.Vector3(-Math.sin(a), 0, Math.cos(a)) });
const at = (a: number, rad: number, y: number) => new THREE.Vector3(Math.cos(a) * rad, y, Math.sin(a) * rad);

/** A gun claw: a cap block and four prongs leaning out (and `tilt` up or down) at angle a. */
function claw(a: number, rad: number, y: number, size: number, tilt: number): THREE.BufferGeometry[] {
  const { out, tan } = dirs(a);
  const parts = [box(size * 1.3, size * 0.35, size * 0.8, at(a, rad, y), undefined, Math.PI / 2 - a, false)];
  const lean = out.clone().multiplyScalar(0.7).add(new THREE.Vector3(0, tilt, 0));
  for (let k = 0; k < 4; k++) {
    const base = at(a, rad + size * 0.25, y).addScaledVector(tan, (k - 1.5) * size * 0.3);
    parts.push(box(size * 0.16, size, size * 0.16, base, lean));
  }
  return parts;
}

export function buildGcds(): THREE.Object3D {
  const r = rng(1234);
  const u = () => (r() + 1) / 2; // 0..1
  const parts: THREE.BufferGeometry[] = [];

  // ── Upper dome: underside, a short outer rim, the niche tier, then a rounded top to a recessed eye.
  const top: Pt[] = [
    [0.44, 0], [0.92, 0], [1.0, 0.05], [1.0, 0.16], [0.96, 0.19], [0.93, 0.33], [0.88, 0.44], [0.84, 0.47],
    [0.76, 0.55], [0.64, 0.62], [0.46, 0.67], [0.22, 0.69], [0.19, 0.63], [0, 0.61],
  ];
  parts.push(lathe(top, 64));
  for (const [rad, y] of [[1.0, 0.1], [0.8, 0.51]] as Pt[]) parts.push(new THREE.TorusGeometry(rad + 0.006, 0.012, 6, 80).rotateX(Math.PI / 2).translate(0, y, 0));

  // Niche tier: buttresses between arched openings, a claw hanging in each opening.
  const niches = 10;
  for (let i = 0; i < niches; i++) {
    const a = (i / niches) * Math.PI * 2, mid = a + Math.PI / niches;
    parts.push(box(0.12, 0.27, 0.1, at(mid, 0.95, 0.19), new THREE.Vector3(-Math.cos(mid) * 0.25, 1, -Math.sin(mid) * 0.25), Math.PI / 2 - mid, true));
    // The arch over the opening: a half ring facing outward.
    const arch = new THREE.TorusGeometry(0.135, 0.03, 6, 16, Math.PI).rotateX(-0.25).translate(0, 0.29, 0);
    arch.rotateY(Math.PI / 2 - a).translate(Math.cos(a) * 0.96, 0, Math.sin(a) * 0.96);
    parts.push(arch);
    parts.push(...claw(a, 0.92, 0.37, 0.13, -3));
  }

  // A skirt of panels hanging below the rim, uneven like the miniature's.
  for (let i = 0; i < 40; i++) {
    const a = (i / 40) * Math.PI * 2 + r() * 0.04;
    const h = 0.04 + u() ** 2 * 0.14;
    parts.push(box(0.03 + u() * 0.04, h, 0.1 + u() * 0.08, at(a, 0.86 + u() * 0.08, -h), undefined, -a));
  }
  // Emitters poking out along the rim.
  for (let i = 0; i < 16; i++) {
    const a = ((i + 0.5) / 16) * Math.PI * 2;
    parts.push(box(0.025, 0.1, 0.025, at(a, 0.99, 0.11), dirs(a).out));
  }

  // Crystal crown: clustered spires over the top, around (not over) the eye.
  const crownProfile = top.slice(7, 12).reverse();
  const clusters = Array.from({ length: 16 }, () => ({ a: u() * Math.PI * 2, rad: 0.3 + u() * 0.38, tall: 0.12 + u() ** 1.3 * 0.24 }));
  for (let i = 0; i < 230; i++) {
    const c = clusters[i % clusters.length];
    const a = c.a + r() * 0.35, rad = Math.min(0.74, Math.max(0.24, c.rad + r() * 0.1));
    const h = 0.025 + u() ** 1.5 * c.tall * (1.15 - rad * 0.5);
    const w = 0.03 + u() * 0.05;
    parts.push(box(w, h, w * (0.5 + u()), at(a, rad, heightAt(crownProfile, rad) - 0.02), undefined, a));
  }

  // ── Core: a wide, tapering, panelled column from the dome down into the lower bowl.
  parts.push(new THREE.CylinderGeometry(0.5, 0.36, 0.62, 40).translate(0, -0.31, 0));
  parts.push(new THREE.CylinderGeometry(0.55, 0.55, 0.05, 40).translate(0, -0.06, 0));
  for (let i = 0; i < 70; i++) {
    const a = u() * Math.PI * 2, y = -0.58 + u() * 0.48;
    const rad = 0.36 + ((y + 0.6) / 0.62) * 0.14;
    parts.push(box(0.03 + u() * 0.05, 0.04 + u() * 0.12, 0.05 + u() * 0.08, at(a, rad, y), undefined, -a, false));
  }

  // ── Lower bowl: deep and ribbed, with a jagged raised rim at the top.
  const low: Pt[] = [
    [0, -1.3], [0.2, -1.28], [0.38, -1.22], [0.55, -1.11], [0.68, -0.97], [0.77, -0.84], [0.83, -0.72], [0.86, -0.62], [0.8, -0.57], [0.5, -0.56], [0.36, -0.56],
  ];
  parts.push(lathe(low, 64));
  for (const y of [-0.7, -0.82, -0.95, -1.1]) {
    const rad = heightAtY(low, y);
    parts.push(new THREE.TorusGeometry(rad + 0.004, 0.014, 6, 72).rotateX(Math.PI / 2).translate(0, y, 0));
  }
  for (let i = 0; i < 46; i++) {
    const a = (i / 46) * Math.PI * 2 + r() * 0.05, h = 0.02 + u() ** 2 * 0.1;
    parts.push(box(0.04 + u() * 0.04, h, 0.05 + u() * 0.07, at(a, 0.76 + u() * 0.07, -0.58), undefined, -a));
  }

  // Gun shelves around the bowl, with claws standing on them.
  const shelves = 5;
  for (let i = 0; i < shelves; i++) {
    const a = (i / shelves) * Math.PI * 2 + 0.3;
    const len = 0.22 + u() * 0.08;
    parts.push(box(len + 0.3, 0.07, 0.5, at(a, 0.62 + len / 2 + 0.15, -0.93), undefined, -a, false));
    for (const off of [-0.14, 0.14]) parts.push(...claw(a + off, 0.72 + len, -0.89, 0.1, 2));
  }
  // Side gun pods sticking out higher up.
  for (const a of [Math.PI * 0.05, Math.PI * 1.1]) {
    parts.push(box(0.36, 0.1, 0.24, at(a, 0.92, -0.66), undefined, -a, false));
    parts.push(...claw(a, 1.08, -0.62, 0.1, 0.1));
  }

  // Crystal clusters hanging off the bowl, and a few under it.
  for (const [ca, cy, n] of [[Math.PI * 0.62, -0.62, 40], [Math.PI * 1.45, -0.7, 26], [Math.PI * 1.9, -0.88, 18], [Math.PI * 0.2, -0.98, 14]] as [number, number, number][]) {
    parts.push(box(0.36, 0.06, 0.3, at(ca, 0.86, cy), undefined, -ca, false));
    for (let i = 0; i < n; i++) {
      const a = ca + r() * 0.2, rad = 0.82 + u() * 0.2, h = 0.08 + u() ** 1.3 * 0.36;
      parts.push(box(0.03 + u() * 0.03, h, 0.03 + u() * 0.03, at(a, rad, cy - 0.02), new THREE.Vector3(0, -1, 0), a));
    }
  }
  for (let i = 0; i < 16; i++) {
    const a = u() * Math.PI * 2, rad = 0.1 + u() * 0.3;
    parts.push(box(0.03, 0.06 + u() * 0.12, 0.03, at(a, rad, heightAt(low.slice(0, 4), rad) + 0.02), new THREE.Vector3(0, -1, 0), a));
  }

  // ── Two open ring arcs on arms from the core, at the waist, each with a thicker pod and end knobs.
  const R = 1.36;
  for (const [start, span, tilt, yaw] of [
    [0.2, 2.2, 0.05, 0],
    [0.1, 2.0, -0.04, Math.PI + 0.3],
  ]) {
    const ring: THREE.BufferGeometry[] = [];
    ring.push(new THREE.TorusGeometry(R, 0.05, 8, 72, span).rotateZ(start));
    ring.push(new THREE.TorusGeometry(R, 0.085, 10, 24, span * 0.3).rotateZ(start + span * 0.62));
    for (const t of [start, start + span]) ring.push(new THREE.SphereGeometry(0.085, 12, 8).translate(Math.cos(t) * R, Math.sin(t) * R, 0));
    const mid = start + span * 0.35;
    ring.push(new THREE.CylinderGeometry(0.045, 0.045, R - 0.45, 8).rotateZ(Math.PI / 2).translate((R + 0.45) / 2, 0, 0).rotateZ(mid));
    ring.push(box(0.16, 0.1, 0.12, new THREE.Vector3(Math.cos(mid) * 0.62, Math.sin(mid) * 0.62, 0), new THREE.Vector3(Math.cos(mid), Math.sin(mid), 0), 0, false));
    for (let k = 1; k < 6; k++) {
      const t = start + (span * k) / 6;
      ring.push(box(0.06, 0.05, 0.13, new THREE.Vector3(Math.cos(t) * R, Math.sin(t) * R, 0), new THREE.Vector3(Math.cos(t), Math.sin(t), 0), 0, false));
    }
    const g = mergeGeometries(ring.map((x) => (x.index ? x.toNonIndexed() : x)))!;
    // Lay the arc around the waist (its plane horizontal), tilt it a little, turn it into place.
    g.rotateX(Math.PI / 2).rotateZ(tilt).rotateY(yaw).translate(0, -0.27, 0);
    parts.push(g);
  }

  const geo = mergeGeometries(parts.map((p) => (p.index ? p.toNonIndexed() : p)))!;
  const group = new THREE.Group();
  group.add(new THREE.Mesh(geo, new THREE.MeshStandardMaterial()));
  return group;
}

/** Radius of a lathe profile at height y (first crossing, walking the profile). */
function heightAtY(profile: Pt[], y: number): number {
  for (let i = 1; i < profile.length; i++) {
    const [r0, y0] = profile[i - 1], [r1, y1] = profile[i];
    if ((y - y0) * (y - y1) <= 0 && y1 !== y0) return r0 + ((r1 - r0) * (y - y0)) / (y1 - y0);
  }
  return profile[0][0];
}
