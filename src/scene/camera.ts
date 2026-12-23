// Framing: the two fleets face each other up and down the screen (attacker below, defender above), seen
// from one fixed angle, on a sector hex that lies on the battle plane (y = 0). The hex is always as large on
// screen as the field allows; its size in the scene, and with it the camera's distance, follows the fleets.
import * as THREE from 'three';

export const shipsOf = (sq: THREE.Object3D) => sq.children.filter((c) => !c.userData.glow);

/** The field in CSS px, and the bands at its edges kept clear of the hex (`side`: left and right each; negative lets its corners run off the field). */
export interface View {
  W: number;
  H: number;
  top: number;
  bottom: number;
  side: number;
  /** Puts the hex halfway up the clear part, not near the bottom of it. */
  centred?: boolean;
}

const SQRT3 = Math.sqrt(3);
/** Camera height above the battle plane. High enough that formations read as designed. */
export const ELEVATION = THREE.MathUtils.degToRad(55);
/** The camera's vertical field of view, in degrees. */
export const FOV = 26;
/** Space between the two front rows, in scene units. */
const GAP = 0.4;
/** Largest scale, in CSS px per scene unit, so a lone ship doesn't fill the screen. */
const MAX_SCALE = 72;
/** Most the hex is raised from the bottom of the clear part of the field, in CSS px. */
const LIFT = 16;
/** How far the hex's centre goes from the middle of all the ships (0) to where the fleets meet (1): halfway, a deeper fleet doesn't crowd its edge. */
const MEET = 0.5;
/** Most the hex may grow, and the ships shrink, to have its centre there. */
const SHRINK = 1.1;
/** Space kept between the ships and the field's sides, in CSS px, where the hex runs past them. */
const EDGE = 6;
/** Share of the hex's radius kept clear between its outline and the ships. */
const MARGIN = 0.12;

export interface Tile {
  /** Camera distance from the hex's centre, in hex radii (centre to corner). */
  dist: number;
  /** Focal length in CSS px. */
  f: number;
  /** Height on screen of the hex's centre, in CSS px. */
  y: number;
  /** A point on the battle plane, in hex radii from the centre (u right, v towards the viewer), in CSS px. */
  project: (u: number, v: number) => [number, number];
}

/** The sector hex as seen on screen, two sides level: as large as the clear part of the field allows, near the bottom of it or centred. */
export function sectorTile({ W, H, top, bottom, side, centred }: View): Tile {
  const roomX = Math.max(40, W - 2 * side), roomY = Math.max(40, H - top - bottom);
  const f = H / 2 / Math.tan(THREE.MathUtils.degToRad(FOV) / 2); // focal length in px
  const s = Math.sin(ELEVATION), c = Math.cos(ELEVATION), a = SQRT3 / 2; // a: centre to a level side
  // Wide enough at the left and right corners; high enough between the near and far sides (a quadratic in the distance).
  const dist = Math.max((2 * f) / roomX, (f * a * s + Math.hypot(f * a * s, roomY * a * c)) / roomY);
  const at = (v: number) => (f * v * s) / (dist - v * c); // px below the centre
  // Unless centred, at the bottom of the clear part, raised a little into any height to spare: its near side divides the battle from the blueprint.
  const spare = roomY - (at(a) - at(-a));
  const y = H - bottom - (centred ? spare / 2 : Math.min(spare / 2, LIFT)) - at(a);
  return { dist, f, y, project: (u, v) => [W / 2 + (f * u) / (dist - v * c), y + at(v)] };
}

/** How far right of the hex's left corner its slanted sides are at a height on screen, in CSS px; the right side mirrors it. */
export function slantAt({ project }: Tile, y: number): number {
  const [x0, y0] = project(-1, 0), [x1, y1] = project(-0.5, y < y0 ? -SQRT3 / 2 : SQRT3 / 2);
  return (x1 - x0) * Math.min(1, (y - y0) / (y1 - y0));
}

/** Height of each group's lowest hull above the hex, in scene units: the ships hover, their shadows fall beside them. */
const HOVER = 0.4;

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
  /** The smallest radius allowed by MAX_SCALE. */
  const least = tile.f / MAX_SCALE / tile.dist;
  const centre = new THREE.Vector3();
  const eye = new THREE.Vector3(0, Math.sin(ELEVATION), Math.cos(ELEVATION)).multiplyScalar(1e6);
  let radius = least;
  // A hex around every point as seen against the battle plane. That depends on where the camera is, and the
  // camera on the hex: a few rounds, starting from far away, settle both.
  for (let round = 0; round < 8 && pts.length; round++) {
    const seen = pts.map((p) => {
      const t = eye.y / (eye.y - p.y);
      return [Math.abs(p.x) * t, eye.z + (p.z - eye.z) * t];
    });
    /** Radius of the smallest hex centred at z that holds them all. */
    const around = (cz: number) => {
      let r = least;
      for (const [x, z] of seen) {
        const dz = Math.abs(z - cz) / SQRT3;
        r = Math.max(r, Math.max(2 * dz, x + dz) / (1 - MARGIN));
        // On screen too, x px across: only the hex's empty corners may run off the field.
        r = Math.max(r, ((x * tile.f) / (W / 2 - EDGE) + (z - cz) * Math.cos(ELEVATION)) / tile.dist);
      }
      return r;
    };
    const zs = seen.map((p) => p[1]), zsA = zs.slice(0, ofA), zsD = zs.slice(ofA);
    const block = (Math.min(...zs) + Math.max(...zs)) / 2;
    // The fleets meet near the hex's centre. When one is much deeper than the other that would leave the ships
    // small, so then the centre goes less of the way there from the middle of both.
    const meet = zsA.length && zsD.length ? block + ((Math.min(...zsA) + Math.max(...zsD)) / 2 - block) * MEET : block;
    const most = around(block) * SHRINK;
    let part = 1;
    if (around(meet) > most) {
      let hi = 1;
      part = 0;
      for (let i = 0; i < 12; i++) {
        const mid = (part + hi) / 2;
        if (around(block + (meet - block) * mid) <= most) part = mid;
        else hi = mid;
      }
    }
    centre.z = block + (meet - block) * part;
    radius = around(centre.z);
    eye.set(0, Math.sin(ELEVATION), Math.cos(ELEVATION)).multiplyScalar(tile.dist * radius).add(centre);
  }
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
