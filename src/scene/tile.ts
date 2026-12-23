// The sector hex as it lies on the screen. Without three.js, so that the interface can place things around it
// before the 3D scene has loaded.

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

export const SQRT3 = Math.sqrt(3);
const radians = (degrees: number) => degrees * (Math.PI / 180);
/** Camera height above the battle plane. High enough that formations read as designed. */
export const ELEVATION = radians(55);
/** The camera's vertical field of view, in degrees. */
export const FOV = 26;
/** Most the hex is raised from the bottom of the clear part of the field, in CSS px. */
const LIFT = 16;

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
  const f = H / 2 / Math.tan(radians(FOV) / 2); // focal length in px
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
