// Framing: the two fleets face each other up and down the screen (attacker below, defender above), seen
// from one fixed angle. Only the distance changes, so that every ship fits the clear part of the field.
import * as THREE from 'three';

export const shipsOf = (sq: THREE.Object3D) => sq.children.filter((c) => !c.userData.glow);

/** The field in CSS px, and the bands at its edges kept clear of ships (`side`: left and right each). */
export interface View {
  W: number;
  H: number;
  top: number;
  bottom: number;
  side: number;
}

/** Camera height above the battle plane. High enough that formations read as designed. */
export const ELEVATION = THREE.MathUtils.degToRad(55);
/** Space between the two front rows, in scene units. */
const GAP = 1.4;
/** Largest scale, in CSS px per scene unit, so a lone ship doesn't fill the screen. */
const MAX_SCALE = 72;

/** Places the fleets and the camera; returns the point the camera looks at. */
export function frame(A: THREE.Object3D, D: THREE.Object3D, camera: THREE.PerspectiveCamera, view: View): THREE.Vector3 {
  const { W, H } = view;
  // Fleets head along their own +x: turn the attacker up the screen (-z), the defender down (+z).
  A.position.set(0, 0, GAP / 2);
  A.rotation.set(0, Math.PI / 2, 0);
  D.position.set(0, 0, -GAP / 2);
  D.rotation.set(0, -Math.PI / 2, 0);

  const pts: THREE.Vector3[] = [];
  const all = new THREE.Box3();
  for (const fleet of [A, D]) {
    fleet.updateMatrixWorld(true);
    for (const squad of fleet.children)
      for (const ship of shipsOf(squad)) {
        const b = new THREE.Box3().setFromObject(ship);
        all.union(b);
        for (const x of [b.min.x, b.max.x]) for (const y of [b.min.y, b.max.y]) for (const z of [b.min.z, b.max.z]) pts.push(new THREE.Vector3(x, y, z));
      }
  }
  const centre = new THREE.Vector3();
  if (pts.length) all.getCenter(centre).setX(0);

  camera.clearViewOffset();
  camera.aspect = W / H;
  camera.updateProjectionMatrix();
  const v = new THREE.Vector3();
  /** On-screen bounds in CSS px from the middle of the field, y up. */
  const boundsAt = (dist: number) => {
    camera.position.set(centre.x, centre.y + Math.sin(ELEVATION) * dist, centre.z + Math.cos(ELEVATION) * dist);
    camera.lookAt(centre);
    camera.updateMatrixWorld();
    const b = { x: 0, y0: Infinity, y1: -Infinity };
    for (const p of pts) {
      v.copy(p).project(camera);
      b.x = Math.max(b.x, (Math.abs(v.x) * W) / 2);
      b.y0 = Math.min(b.y0, (v.y * H) / 2);
      b.y1 = Math.max(b.y1, (v.y * H) / 2);
    }
    return b;
  };

  const roomX = Math.max(20, W / 2 - view.side), roomY = Math.max(20, H - view.top - view.bottom);
  // The closest distance allowed by MAX_SCALE that is also in front of every ship; then back off to fit.
  const size = all.isEmpty() ? 0 : all.getSize(v).length() / 2;
  let lo = Math.max(H / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2) * MAX_SCALE), size + 1);
  const fits = (dist: number) => {
    const b = boundsAt(dist);
    return b.x <= roomX && b.y1 - b.y0 <= roomY;
  };
  if (!fits(lo)) {
    let hi = lo * 2;
    while (!fits(hi) && hi < 1e4) hi *= 2;
    for (let i = 0; i < 20; i++) {
      const mid = (lo + hi) / 2;
      if (fits(mid)) hi = mid;
      else lo = mid;
    }
    lo = hi;
  }
  const b = boundsAt(lo);
  // Lens shift: centre the fleets in the clear band without changing the perspective.
  if (pts.length) camera.setViewOffset(W, H, 0, (view.bottom - view.top) / 2 - (b.y0 + b.y1) / 2, W, H);
  return centre;
}
