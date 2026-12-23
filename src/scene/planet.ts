// The sector's planet: a globe floating below the tile, seen through it, with a ring or a moon so it can't be
// taken for anything else. It is scenery: the tile's tint and grid lie over it, it sits on
// one of the hex's slanted sides, away from the ships: muted where the tile covers it, solid where it
// reaches out from under it. It casts nothing and turns slowly.
import * as THREE from 'three';

/** Where and how large it appears on the tile: lengths in hex radii from the centre, as in Tile.project. */
export interface PlanetSpec {
  u: number;
  v: number;
  r: number;
  colour: string;
  /** How its axis leans to the side, in radians. */
  tilt: number;
  company: 'ring' | 'moon';
  /** Where its moon starts, and which side it shows first, in radians. */
  phase: number;
}

/** Muted versions of the board's planet colours: money, science, materials, and the grey ones that take any. */
const COLOURS = ['#d0924f', '#ba6f98', '#a06f55', '#a6b8ca'];
/** How far a ring or moon reaches, in the planet's radii. */
export const REACH = 1.8;
/** How far below the tile it floats: its distance from the camera, against that of the spot on the tile it appears at. */
const DEPTH = 1.3;
/** How far the axis leans back from standing straight up on the tile, in radians: rings and orbits lie nearly level with
    the hex, so they are seen from the same height as everything else, but still cross in front of their globe. */
const LEAN = 0.24;
/** Seconds for the planet to turn once, and for a moon to go around. */
const DAY = 60, MONTH = 40;

/** A random planet. `random` gives numbers from 0 up to 1. */
export function drawPlanet(random: () => number = Math.random): PlanetSpec {
  const r = 0.13 + 0.04 * random();
  // Lower right or upper left: the + buttons stand at the other two.
  const side = random() < 0.5 ? 1 : -1;
  // Along a slanted side, from its outer corner (0) to its inner one (1): not near the outer one, which phones may
  // cut off, nor the inner one, close to the ships. Then in from the side, so that most of the globe shows.
  const along = 0.32 + 0.4 * random(), into = r * (0.1 + 0.4 * random());
  const x = 1 - along / 2 - (into * Math.sqrt(3)) / 2, y = (along * Math.sqrt(3)) / 2 - into / 2;
  return {
    u: side * x,
    v: side * y,
    r,
    colour: COLOURS[Math.floor(random() * COLOURS.length)],
    tilt: 0.5 * (random() - 0.5),
    company: random() < 0.5 ? 'ring' : 'moon',
    phase: 2 * Math.PI * random(),
  };
}

/** Faint bands, with dark lands and pale spots to multiply the colour with. The bands alone look the same from every
    side, so it takes the lands and spots passing by to see the planet turn. */
let surface: THREE.CanvasTexture | null = null;
function surfaceTexture() {
  if (surface) return surface;
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 128;
  const g = c.getContext('2d')!;
  const img = g.createImageData(c.width, c.height);
  // Longitude, latitude from the pole, size, and how much lighter or darker.
  const spots = [[0.6, 1.75, 0.2, 60], [2.5, 1.05, 0.16, 55], [3.9, 1.85, 0.24, -75], [5.3, 1.2, 0.19, 60]];
  for (let y = 0; y < c.height; y++)
    for (let x = 0; x < c.width; x++) {
      const a = (x / c.width) * 2 * Math.PI, b = (y / c.height) * Math.PI;
      // On the globe itself, so that nothing shows where the two ends meet or at the poles.
      const X = Math.sin(b) * Math.cos(a), Y = Math.cos(b), Z = Math.sin(b) * Math.sin(a);
      const land = Math.sin(3.1 * X + 1.7 * Y + 0.6) + Math.sin(3.7 * Z - 2.3 * Y + 1.9) + 0.6 * Math.sin(6.3 * X - 5.1 * Z + 2.2 * Y) + 0.35 * Math.sin(11 * Y + 9 * Z - 7 * X);
      let l = 200 + 14 * Math.sin(9 * b + land) - 80 * THREE.MathUtils.smoothstep(land, 0.1, 0.6);
      for (const [sa, sb, size, light] of spots) {
        const cos = X * Math.sin(sb) * Math.cos(sa) + Y * Math.cos(sb) + Z * Math.sin(sb) * Math.sin(sa);
        l += light * (1 - THREE.MathUtils.smoothstep(Math.acos(Math.min(1, cos)), 0.7 * size, 1.2 * size));
      }
      img.data.set([l, l, l, 255], (y * c.width + x) * 4);
    }
  g.putImageData(img, 0, 0);
  surface = new THREE.CanvasTexture(c);
  surface.colorSpace = THREE.SRGBColorSpace;
  return surface;
}

const globe = new THREE.SphereGeometry(1, 48, 32);
/** A ring's bands, with a gap between them: inner and outer radius, and opacity against the globe's. */
const RING = [[1.26, 1.4, 0.28], [1.42, 1.58, 0.5], [1.63, 1.72, 0.32]].map(([from, to, share]) => ({ band: new THREE.RingGeometry(from, to, 96).rotateX(-Math.PI / 2), share }));
const MOON = 0.2;
/** Opacity of the part outside the hex, where no tile covers it. */
const OUTSIDE = 0.8;

export class Planet {
  /** Placed and tilted; holds the globe, which turns in it, and the ring or moon. */
  readonly group = new THREE.Group();
  private spec: PlanetSpec;
  private globe: THREE.Object3D;
  private moon: THREE.Object3D | null = null;
  /** `share`: of the opacity the planet has there. */
  private materials: { material: THREE.Material; outside: boolean; share: number }[] = [];
  /** The hex's sides as seen from the camera, facing in and facing out. */
  private inward = Array.from({ length: 6 }, () => new THREE.Plane());
  private outward = Array.from({ length: 6 }, () => new THREE.Plane());

  constructor(spec = drawPlanet()) {
    this.spec = spec;
    // Everything is drawn twice, the part seen through the hex and the part outside it, each at its own opacity.
    // All before the tile (-1), which then tints it; the globe first, so it hides what passes behind it.
    const add = (geometry: THREE.BufferGeometry, look: THREE.Material, order: number, share = 1) => {
      const both = new THREE.Group();
      for (const outside of [false, true]) {
        const material = outside ? look.clone() : look;
        material.transparent = true;
        material.clippingPlanes = outside ? this.outward : this.inward;
        material.clipIntersection = outside; // out past any one side is outside
        const m = new THREE.Mesh(geometry, material);
        m.renderOrder = order;
        this.materials.push({ material, outside, share });
        both.add(m);
      }
      this.group.add(both);
      return both;
    };
    const rock = (map: THREE.Texture | null, color: string) => new THREE.MeshStandardMaterial({ color, map, roughness: 1, metalness: 0 });
    this.globe = add(globe, rock(surfaceTexture(), spec.colour), -3);
    if (spec.company === 'ring') for (const { band, share } of RING) add(band, new THREE.MeshBasicMaterial({ color: new THREE.Color(spec.colour).multiplyScalar(0.7), side: THREE.DoubleSide }), -2, share);
    else {
      this.moon = add(globe, rock(null, '#b8c0c8'), -2);
      this.moon.scale.setScalar(MOON);
    }
    this.group.rotation.set(-LEAN, 0, spec.tilt);
    this.turn(0);
  }

  /** Turns the globe and moves the moon to where they are after `t` seconds. */
  turn(t: number) {
    const { phase } = this.spec;
    this.globe.rotation.y = phase + (2 * Math.PI * t) / DAY;
    const a = phase + (2 * Math.PI * t) / MONTH, orbit = REACH - MOON;
    this.moon?.position.set(orbit * Math.cos(a), 0, -orbit * Math.sin(a));
  }

  /** Puts it behind its spot on the hex, as seen from the camera, with the tile's edge at `frame` hex radii. `strength` (0 to 1) is how visible something under the tile at v may be. */
  place(centre: THREE.Vector3, radius: number, camera: THREE.Camera, frame: number, strength: (v: number) => number) {
    const { u, v, r } = this.spec;
    this.group.position.set(centre.x + u * radius, 0, centre.z + v * radius).sub(camera.position).multiplyScalar(DEPTH).add(camera.position);
    this.group.scale.setScalar(r * radius * DEPTH);
    const corner = (i: number) => new THREE.Vector3(Math.cos((i * Math.PI) / 3), 0, Math.sin((i * Math.PI) / 3)).multiplyScalar(frame * radius).add(centre);
    this.inward.forEach((side, i) => {
      side.setFromCoplanarPoints(camera.position, corner(i), corner(i + 1));
      if (side.distanceToPoint(centre) < 0) side.negate();
      this.outward[i].copy(side).negate();
    });
    for (const m of this.materials) m.material.opacity = m.share * (m.outside ? OUTSIDE : strength(v));
  }

  dispose() {
    for (const m of this.materials) m.material.dispose();
  }
}
