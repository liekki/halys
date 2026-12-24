// Framing: the two fleets face each other up and down the screen (attacker below, defender above), seen
// from one fixed angle, on a sector hex that lies on the battle plane (y = 0). The hex is always as large on
// screen as the field allows; its size in the scene, and with it the camera's distance, follows the fleets.
import * as THREE from 'three';
import { fitHex, GAP, HOVER } from './fit';
import { ELEVATION, FOV, sectorTile, type View } from './tile';

export const shipsOf = (sq: THREE.Object3D) => sq.children.filter((c) => !c.userData.glow);

/** Places the fleets and the camera; returns the hex: its centre, which the camera looks at, and its radius in scene units. */
export function frame(A: THREE.Object3D, D: THREE.Object3D, camera: THREE.PerspectiveCamera, view: View): { centre: THREE.Vector3; radius: number } {
  const { W, H } = view;
  // Fleets head along their own +x: turn the attacker up the screen (-z), the defender down (+z).
  A.position.set(0, 0, GAP / 2);
  A.rotation.set(0, Math.PI / 2, 0);
  D.position.set(0, 0, -GAP / 2);
  D.rotation.set(0, -Math.PI / 2, 0);

  for (const fleet of [A, D]) {
    fleet.updateMatrixWorld(true);
    for (const squad of fleet.children) {
      const hulls = new THREE.Box3();
      for (const ship of shipsOf(squad)) hulls.expandByObject(ship);
      if (!hulls.isEmpty()) squad.position.y += HOVER - hulls.min.y;
    }
  }

  const pts: THREE.Vector3[] = [];
  let ofA = 0; // how many of them, the first ones, are the attacker's
  for (const fleet of [A, D]) {
    if (fleet === D) ofA = pts.length;
    fleet.updateMatrixWorld(true);
    for (const squad of fleet.children)
      for (const o of squad.children) {
        if (o.userData.glow && !(o instanceof THREE.Mesh)) continue; // a nozzle's round glow: the plume reaches further
        const b = new THREE.Box3().setFromObject(o);
        if (o.userData.glow) {
          // Most of its length, away from the enemy: the tip has faded.
          const p = b.getCenter(new THREE.Vector3());
          p.z += (fleet === A ? 0.3 : -0.3) * (b.max.z - b.min.z);
          pts.push(p);
        }
        else for (const x of [b.min.x, b.max.x]) for (const y of [b.min.y, b.max.y]) for (const z of [b.min.z, b.max.z]) pts.push(new THREE.Vector3(x, y, z));
      }
  }

  const tile = sectorTile(view);
  const { z, radius } = fitHex(pts.slice(0, ofA), pts.slice(ofA), view);
  const centre = new THREE.Vector3(0, 0, z);
  const dist = tile.dist * radius;
  camera.fov = FOV;
  camera.aspect = W / H;
  camera.position.set(0, Math.sin(ELEVATION) * dist, centre.z + Math.cos(ELEVATION) * dist);
  camera.lookAt(centre);
  camera.updateMatrixWorld();
  // Lens shift: puts the hex in the clear part of the field without changing the perspective.
  camera.setViewOffset(W, H, 0, H / 2 - tile.y, W, H);
  return { centre, radius };
}
