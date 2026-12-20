// Framing: place the two fleets facing each other, search camera angles for the shot where both fleets
// read well (attacker bottom-left, defender top-right, similar on-screen size), then re-place every ship
// where its formation slot falls on screen so ranks don't fold onto each other.
import * as THREE from 'three';

export interface Squad {
  /** The squad's group: its children are ships plus their glows (userData.glow, userData.ship). */
  obj: THREE.Group;
  attacker: boolean;
}

export const shipsOf = (sq: THREE.Object3D) => sq.children.filter((c) => !c.userData.glow);

export interface Framing {
  centre: THREE.Vector3;
  dist: number;
  /** Vertical lens shift in NDC (half-heights); `setViewOffset(W, H, 0, shift * H / 2, W, H)`. */
  shift: number;
}

function corners(b: THREE.Box3, out: number[]) {
  for (const x of [b.min.x, b.max.x]) for (const y of [b.min.y, b.max.y]) for (const z of [b.min.z, b.max.z]) out.push(x, y, z);
}

/** `bottom`: CSS px at the bottom of the canvas kept free of ships (the field fades out there). */
export function frame(A: THREE.Group, D: THREE.Group, squads: Squad[], scene: THREE.Scene, camera: THREE.PerspectiveCamera, W: number, H: number, bottom = 0, colW = W, top = 0): Framing {
  // Ships fit within the centre `colW` px of the canvas; the backdrop fills the rest.
  const kx = Math.min(1, colW / W);
  // The ships fit in the area above `bottom`: its NDC height and centre.
  // Ships fit between `top` and `bottom` (CSS px kept clear: header and odds above, the fade below),
  // with a small margin; roomMid is that band's centre in NDC.
  const room = (top ? 0.92 : 0.8) * 2 * (1 - (top + bottom) / H), roomMid = (bottom - top) / H;
  camera.clearViewOffset();
  camera.aspect = W / H;
  camera.updateProjectionMatrix();
  let pts = new Float32Array(0);
  let attPts = new Float32Array(0);
  let defPts = new Float32Array(0);
  const centre = new THREE.Vector3();
  const layout = (gap: number, spread: number) => {
    const a = new THREE.Vector3(-gap, 0, spread);
    const d = new THREE.Vector3(gap, 0, -spread);
    A.position.copy(a);
    A.rotation.set(0, Math.atan2(-(d.z - a.z), d.x - a.x), 0);
    D.position.copy(d);
    D.rotation.set(0, Math.atan2(-(a.z - d.z), a.x - d.x), 0);
    scene.updateMatrixWorld(true);
    const all: number[] = [];
    const att: number[] = [];
    const def: number[] = [];
    for (const s of squads)
      for (const ship of shipsOf(s.obj)) {
        const box = new THREE.Box3().setFromObject(ship);
        corners(box, all);
        corners(box, s.attacker ? att : def);
      }
    pts = new Float32Array(all);
    attPts = new Float32Array(att);
    defPts = new Float32Array(def);
    centre.set(0, 0, 0);
    for (let i = 0; i < pts.length; i += 3) centre.add(new THREE.Vector3(pts[i], pts[i + 1], pts[i + 2]));
    centre.divideScalar(pts.length / 3 || 1);
  };
  let roll = 0;
  const dir = new THREE.Vector3();
  const place = (yaw: number, elev: number, dist: number) => {
    dir.set(Math.sin(yaw) * Math.cos(elev), Math.sin(elev), Math.cos(yaw) * Math.cos(elev));
    camera.position.copy(centre).addScaledVector(dir, dist);
    camera.lookAt(centre);
    camera.rotateZ(roll);
    camera.updateMatrixWorld();
  };
  // Projection of many points, without allocating: NDC bounds.
  const M = new THREE.Matrix4();
  const bounds = (vs: Float32Array) => {
    M.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    const m = M.elements;
    let x0 = 9, x1 = -9, y0 = 9, y1 = -9;
    for (let i = 0; i < vs.length; i += 3) {
      const x = vs[i], y = vs[i + 1], z = vs[i + 2];
      const w = m[3] * x + m[7] * y + m[11] * z + m[15];
      const px = (m[0] * x + m[4] * y + m[8] * z + m[12]) / w;
      const py = (m[1] * x + m[5] * y + m[9] * z + m[13]) / w;
      if (px < x0) x0 = px;
      if (px > x1) x1 = px;
      if (py < y0) y0 = py;
      if (py > y1) y1 = py;
    }
    return { x0, x1, y0, y1 };
  };
  const fitDist = (yaw: number, elev: number) => {
    let lo = 0.5, hi = 200;
    for (let i = 0; i < 22; i++) {
      const mid = (lo + hi) / 2;
      place(yaw, elev, mid);
      const b = bounds(pts);
      if (b.x0 > -0.88 * kx && b.x1 < 0.88 * kx && b.y1 - b.y0 < room) hi = mid;
      else lo = mid;
    }
    return hi;
  };

  let best: { score: number; gap: number; spread: number; yaw: number; elev: number; dist: number; roll: number } | null = null;
  for (const gap of [0.7, 1.1, 1.5])
    for (const spread of [0.5, 0.9, 1.3, 1.7]) {
      layout(gap, spread);
      for (let yawDeg = -18; yawDeg <= 10; yawDeg += 7)
        for (let elevDeg = 20; elevDeg <= 40; elevDeg += 5)
          for (const rollDeg of [0, -7, -14]) {
            roll = (rollDeg * Math.PI) / 180;
            const yaw = (yawDeg * Math.PI) / 180, elev = (elevDeg * Math.PI) / 180, dist = fitDist(yaw, elev);
            place(yaw, elev, dist);
            const ba = bounds(attPts), bd = bounds(defPts);
            const aA = (ba.x1 - ba.x0) * (ba.y1 - ba.y0), aD = (bd.x1 - bd.x0) * (bd.y1 - bd.y0);
            const dx = (bd.x0 + bd.x1) / 2 - (ba.x0 + ba.x1) / 2, dy = (((bd.y0 + bd.y1) / 2 - (ba.y0 + ba.y1) / 2) * H) / W / kx;
            const ang = (Math.atan2(dy, dx) * 180) / Math.PI;
            if (dx < 0.45 * kx || ang < 30 || ang > 60) continue;
            const score = Math.sqrt(aA * aD) * (Math.min(aA, aD) / Math.max(aA, aD)) ** 0.35 - Math.abs(ang - 45) * 0.002;
            if (!best || score > best.score) best = { score, gap, spread, yaw, elev, dist, roll };
          }
    }
  // No angle met the constraints (shouldn't happen): fall back to a plain three-quarter view.
  best ??= { score: 0, gap: 1.1, spread: 0.9, yaw: -0.1, elev: 0.5, dist: 0, roll: 0 };
  layout(best.gap, best.spread);
  roll = best.roll;
  if (!best.dist) best.dist = fitDist(best.yaw, best.elev);
  place(best.yaw, best.elev, best.dist);

  // Formations are designed flat (rows across, ranks behind), but seen at an angle the ranks fold onto
  // each other on screen. With the camera chosen, re-place every ship where its formation slot falls
  // *on screen*: sideways along the fleet's on-screen row line, back along its on-screen heading, evenly
  // scaled, then cast that screen point back onto the ship's own height in the scene.
  const toScr = (v: THREE.Vector3) => {
    const p = v.clone().project(camera);
    return new THREE.Vector2((p.x * W) / 2, (p.y * H) / 2);
  };
  for (const F of [A, D]) {
    const q = F.getWorldQuaternion(new THREE.Quaternion()), O = F.getWorldPosition(new THREE.Vector3());
    const o = toScr(O);
    const side = toScr(O.clone().add(new THREE.Vector3(0, 0, 1).applyQuaternion(q))).sub(o);
    const head = toScr(O.clone().add(new THREE.Vector3(1, 0, 0).applyQuaternion(q))).sub(o).normalize();
    const k = side.length(), lat = new THREE.Vector2(-head.y, head.x);
    if (lat.dot(side) < 0) lat.negate();
    const moves: [THREE.Object3D, THREE.Object3D, THREE.Vector3][] = [];
    for (const sq of F.children)
      for (const ship of shipsOf(sq)) {
        const z = sq.position.z + ship.position.z, depth = -(sq.position.x + ship.position.x);
        const target = o.clone().addScaledVector(lat, z * k).addScaledVector(head, -depth * k * 1.3);
        const from = ship.getWorldPosition(new THREE.Vector3());
        const ray = new THREE.Vector3(target.x / (W / 2), target.y / (H / 2), 0.5).unproject(camera).sub(camera.position).normalize();
        const t = (from.y - camera.position.y) / ray.y;
        const to = camera.position.clone().addScaledVector(ray, t);
        moves.push([sq, ship, sq.worldToLocal(to.clone()).sub(sq.worldToLocal(from.clone()))]);
      }
    for (const [sq, ship, d] of moves) for (const c of sq.children) if (c === ship || c.userData.ship === ship) c.position.add(d);
  }
  layout(best.gap, best.spread);
  best.dist = fitDist(best.yaw, best.elev);
  place(best.yaw, best.elev, best.dist);
  // Lens shift: centre the fleets vertically.
  const b = bounds(pts);
  const shift = -((b.y0 + b.y1) / 2 - roomMid);
  camera.setViewOffset(W, H, 0, (shift * H) / 2, W, H);
  camera.updateProjectionMatrix();
  return { centre: centre.clone(), dist: best.dist, shift };
}
