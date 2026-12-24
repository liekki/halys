// How large the sector hex is in the scene, and where its centre goes, so that both fleets fit on it. The fleets
// face each other along z, the attacker nearer the viewer. Without three.js: the server's share pictures use it too.
import { ELEVATION, SQRT3, sectorTile, type View } from './tile';

/** Space between the two front rows, in scene units. */
export const GAP = 0.4;
/** Height of each group's lowest hull above the hex, in scene units: the ships hover, their shadows fall beside them. */
export const HOVER = 0.4;
/** Largest scale, in CSS px per scene unit, so a lone ship doesn't fill the screen. */
const MAX_SCALE = 72;
/** How far the hex's centre goes from the middle of all the ships (0) to where the fleets meet (1): halfway, a deeper fleet doesn't crowd its edge. */
const MEET = 0.5;
/** Most the hex may grow, and the ships shrink, to have its centre there. */
const SHRINK = 1.1;
/** Space kept between the ships and the field's sides, in CSS px, where the hex runs past them. */
const EDGE = 6;
/** Share of the hex's radius kept clear between its outline and the ships. */
const MARGIN = 0.12;

export interface Point {
  x: number;
  y: number;
  z: number;
}

/** The hex that holds the points of both fleets: the z of its centre, and its radius in scene units. */
export function fitHex(attacker: readonly Point[], defender: readonly Point[], view: View, maxScale = MAX_SCALE): { z: number; radius: number } {
  const pts = [...attacker, ...defender], ofA = attacker.length;
  const tile = sectorTile(view);
  /** The smallest radius allowed by maxScale. */
  const least = tile.f / maxScale / tile.dist;
  let centre = 0, radius = least;
  let eyeY = Math.sin(ELEVATION) * 1e6, eyeZ = Math.cos(ELEVATION) * 1e6;
  // A hex around every point as seen against the battle plane. That depends on where the camera is, and the
  // camera on the hex: a few rounds, starting from far away, settle both.
  for (let round = 0; round < 8 && pts.length; round++) {
    const seen = pts.map((p) => {
      const t = eyeY / (eyeY - p.y);
      return [Math.abs(p.x) * t, eyeZ + (p.z - eyeZ) * t];
    });
    /** Radius of the smallest hex centred at z that holds them all. */
    const around = (cz: number) => {
      let r = least;
      for (const [x, z] of seen) {
        const dz = Math.abs(z - cz) / SQRT3;
        r = Math.max(r, Math.max(2 * dz, x + dz) / (1 - MARGIN));
        // On screen too, x px across: only the hex's empty corners may run off the field.
        r = Math.max(r, ((x * tile.f) / (view.W / 2 - EDGE) + (z - cz) * Math.cos(ELEVATION)) / tile.dist);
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
    centre = block + (meet - block) * part;
    radius = around(centre);
    eyeY = Math.sin(ELEVATION) * tile.dist * radius;
    eyeZ = Math.cos(ELEVATION) * tile.dist * radius + centre;
  }
  return { z: centre, radius };
}
