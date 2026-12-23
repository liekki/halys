// The sector tile the battle takes place on: a hex printed behind the fleets in the player board's style
// (off-white double frame, blue fill, faint grid and rings). It lies on the battle plane, seen as the ships are.
import * as THREE from 'three';
import { sectorTile, type Tile, type View } from './camera';
import { Planet } from './planet';

/** Radius of the tile's inner frame, in hex radii. */
const INNER = 0.965;
/** What is left of the tile at its far edge: it fades into space there, away from the header above it. */
const FAR = 0.12;
/** Opacity of the tile's fill, near enough, and how much of the planet's light should come through it. */
const COVER = 0.72, SEEN = 0.28;

/** Where the fade starts and where the tile is whole, as heights on screen. */
const fadeSpan = (project: Tile['project']) => [project(0, -Math.sqrt(3) / 2)[1], project(0, -0.05)[1]];
const ease = (t: number) => FAR + (1 - FAR) * t * t * (3 - 2 * t);
/** How much of the tile is left at v. */
function fadeAt(project: Tile['project'], v: number) {
  const [far, whole] = fadeSpan(project);
  return ease(Math.min(1, Math.max(0, (project(0, v)[1] - far) / (whole - far))));
}

export class Sector {
  readonly mesh: THREE.Mesh<THREE.CircleGeometry, THREE.ShaderMaterial>;
  /** The ships' shadows on the tile. */
  readonly shadows: THREE.Mesh<THREE.CircleGeometry, THREE.ShadowMaterial>;
  private texture: THREE.CanvasTexture | null = null;
  private key = '';
  /** Under the tile. Chosen once, so it stays put while the fleets change. */
  readonly planet = new Planet();

  constructor() {
    // The tile's own surface, a little larger than its frame, wearing the picture painted for the whole screen.
    this.mesh = new THREE.Mesh(
      new THREE.CircleGeometry(1.05, 6).rotateX(-Math.PI / 2),
      new THREE.ShaderMaterial({
        uniforms: { map: { value: null }, size: { value: new THREE.Vector2(1, 1) } },
        vertexShader: 'void main(){ gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
        fragmentShader: 'uniform sampler2D map; uniform vec2 size; void main(){ gl_FragColor = texture2D(map, gl_FragCoord.xy / size); }',
        transparent: true,
        depthWrite: false,
      }),
    );
    this.mesh.renderOrder = -1; // over the planet, and before the engine glows, which are transparent too
    this.shadows = new THREE.Mesh(new THREE.CircleGeometry(1, 6).rotateX(-Math.PI / 2), new THREE.ShadowMaterial({ color: 0x01040a, opacity: 0.55, depthWrite: false }));
    this.shadows.receiveShadow = true;
    this.shadows.renderOrder = -0.5;
  }

  /** Moves the tile, its shadows and its planet to where the hex lies in the scene. */
  place(centre: THREE.Vector3, radius: number, camera: THREE.Camera, view: View) {
    this.mesh.position.copy(centre);
    this.mesh.scale.setScalar(radius);
    this.shadows.position.copy(centre);
    this.shadows.scale.setScalar(radius * INNER);
    // The tile covers less towards its faded far edge: the planet fades there itself instead.
    const { project } = sectorTile(view);
    this.planet.place(centre, radius, camera, INNER, (v) => {
      const covered = fadeAt(project, v);
      return Math.min(1, ((0.5 + 0.5 * covered) * SEEN) / (1 - COVER * covered));
    });
  }

  /** Repaints the hex if the field has changed. */
  fit(view: View, dpr: number) {
    const key = [view.W, view.H, view.top, view.bottom, view.side, dpr].join();
    if (key === this.key) return;
    this.key = key;
    const c = document.createElement('canvas');
    c.width = Math.round(view.W * dpr);
    c.height = Math.round(view.H * dpr);
    const g = c.getContext('2d')!;
    g.scale(dpr, dpr);
    paint(g, sectorTile(view));
    this.texture?.dispose();
    this.texture = new THREE.CanvasTexture(c);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.generateMipmaps = false;
    this.texture.minFilter = THREE.LinearFilter;
    this.mesh.material.uniforms.map.value = this.texture;
    this.mesh.material.uniforms.size.value.set(c.width, c.height);
  }

  dispose() {
    this.texture?.dispose();
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
    this.shadows.geometry.dispose();
    this.planet.dispose();
    this.shadows.material.dispose();
  }
}

/** Lengths here are in hex radii, on the tile; line widths are in CSS px. */
function paint(g: CanvasRenderingContext2D, { project }: Tile) {
  /** A closed polygon with n corners, the first to the right: 6 is the hex, many a circle. */
  const ring = (radius: number, n: number) => {
    g.beginPath();
    for (let i = 0; i < n; i++) {
      const a = (2 * Math.PI * i) / n;
      g.lineTo(...project(radius * Math.cos(a), radius * Math.sin(a)));
    }
    g.closePath();
  };
  g.save();
  ring(INNER, 6);
  g.clip();
  const [x, y] = project(0, 0), reach = project(1, 0)[0] - x;
  const fill = g.createRadialGradient(x, y, 0, x, y, reach);
  fill.addColorStop(0, '#2a4763b8');
  fill.addColorStop(1, '#182c42b4');
  g.fillStyle = fill;
  g.fillRect(x - 2 * reach, y - 2 * reach, 4 * reach, 4 * reach);
  g.lineWidth = 1;
  g.strokeStyle = '#e9f1fa0a';
  g.beginPath();
  for (let i = -6; i <= 6; i++) {
    const d = i * 0.15;
    g.moveTo(...project(d, -1));
    g.lineTo(...project(d, 1));
    g.moveTo(...project(-1, d));
    g.lineTo(...project(1, d));
  }
  g.stroke();
  g.strokeStyle = '#e9f1fa0e';
  for (const r of [0.36, 0.78]) {
    ring(r, 96);
    g.stroke();
  }
  g.restore();
  g.lineJoin = 'miter';
  ring(INNER, 6);
  g.lineWidth = 2;
  g.strokeStyle = '#e9f1fa52';
  g.stroke();
  ring(1, 6);
  g.lineWidth = 1.25;
  g.strokeStyle = '#e9f1fa26';
  g.stroke();
  // The fade: whole from just beyond the middle, easing out to the far edge.
  const [far, whole] = fadeSpan(project);
  const fade = g.createLinearGradient(0, far, 0, whole);
  for (let t = 0; t <= 1; t += 0.125) fade.addColorStop(t, `rgba(0,0,0,${ease(t)})`);
  g.globalCompositeOperation = 'destination-in';
  g.fillStyle = fade;
  g.fillRect(0, 0, g.canvas.width, g.canvas.height);
}
