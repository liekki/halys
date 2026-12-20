// Look of the battlefield: side colours, the fixed light rig, nebula backdrop, planet, engine glows and
// the post-processing chain.
import * as THREE from 'three';
import { BokehPass } from 'three/addons/postprocessing/BokehPass.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';

export type Look = 'attacker' | 'player' | 'neutral';
export const SIDES: Record<Look, { color: string; glow: number; tint: [number, number, number] }> = {
  attacker: { color: '#3d8be0', glow: 0x8fd0ff, tint: [40, 110, 220] },
  player: { color: '#c9553f', glow: 0xffb27a, tint: [220, 80, 50] },
  neutral: { color: '#8a8f99', glow: 0x9dffe0, tint: [70, 170, 150] },
};
export const glowCss = (look: Look) => '#' + new THREE.Color(SIDES[look].glow).getHexString();

export function rng(seed: number) {
  return () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
}

/** Backdrop size in CSS px: wider and taller than any battlefield, so resizing only reveals more or less of it. */
export const BACKDROP = { w: 2400, h: 900 };

/**
 * Painted nebula, once, at a fixed size (BACKDROP × device pixel ratio, capped): dark base, attacker
 * tint lower-left of the centre, defender tint upper-right, soft clouds, crisp stars. It is shown 1:1
 * in pixels, centred (see `fitBackdrop`), so it never stretches with the window.
 */
export function nebula(defTint: [number, number, number], seed: number, dpr: number): THREE.CanvasTexture {
  const k = Math.min(dpr, 4096 / BACKDROP.w); // texture px per CSS px
  const W = Math.round(BACKDROP.w * k), H = Math.round(BACKDROP.h * k);
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const g = c.getContext('2d')!;
  g.fillStyle = '#04060c';
  g.fillRect(0, 0, W, H);
  const blob = (x: number, y: number, r: number, rgb: string, a: number) => {
    const gr = g.createRadialGradient(x, y, 0, x, y, r);
    gr.addColorStop(0, `rgba(${rgb},${a})`);
    gr.addColorStop(1, `rgba(${rgb},0)`);
    g.fillStyle = gr;
    g.fillRect(x - r, y - r, r * 2, r * 2);
  };
  // Design units are CSS px, origin at the centre; the original 600×640 composition sits in the middle.
  const X = (x: number) => W / 2 + x * k, Y = (y: number) => H / 2 + y * k;
  const att = SIDES.attacker.tint.join(','), def = defTint.join(',');
  blob(X(-210), Y(240), 420 * k, att, 0.28);
  blob(X(220), Y(-240), 420 * k, def, 0.24);
  const r = rng(seed);
  // Clouds along the battle's diagonal, then thinner ones out to the sides.
  for (let i = 0; i < 40; i++) {
    const t = (r() + 1) / 2 - 0.5;
    blob(X(600 * t + r() * 120), Y(-640 * t + r() * 160), (60 + Math.abs(r()) * 140) * k, i % 2 ? att : def, 0.05);
  }
  for (let i = 0; i < 70; i++) {
    const x = r() * BACKDROP.w * 0.5, y = r() * BACKDROP.h * 0.5;
    blob(X(x), Y(y), (90 + Math.abs(r()) * 220) * k, x < 0 ? att : def, 0.035);
  }
  // Stars: fixed density per CSS px², 1-2.5 px, a few brighter ones with a soft halo.
  const stars = Math.round((BACKDROP.w * BACKDROP.h) / 600);
  for (let i = 0; i < stars; i++) {
    const x = ((r() + 1) / 2) * W, y = ((r() + 1) / 2) * H;
    const a = 0.15 + Math.abs(r()) * 0.65;
    const big = Math.abs(r()) < 0.06;
    const sz = (big ? 2.2 : 1.1 + Math.abs(r()) * 0.6) * (k / dpr);
    if (big) blob(x, y, sz * 3, '200,220,255', a * 0.35);
    g.fillStyle = `rgba(255,255,255,${a})`;
    g.beginPath();
    g.arc(x, y, sz / 2, 0, Math.PI * 2);
    g.fill();
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.generateMipmaps = false;
  t.minFilter = THREE.LinearFilter;
  return t;
}

/**
 * Shows the centre W×H CSS px of the backdrop, 1:1. Only if the field is larger than the backdrop is it
 * scaled up, and then evenly, never stretched.
 */
export function fitBackdrop(t: THREE.Texture, W: number, H: number) {
  const u = Math.max(1, W / BACKDROP.w, H / BACKDROP.h);
  const rx = W / (BACKDROP.w * u), ry = H / (BACKDROP.h * u);
  t.repeat.set(rx, ry);
  t.offset.set((1 - rx) / 2, (1 - ry) / 2);
}

/** Exhaust plume: a cone along -x, alpha fading toward the tail and the rim, additive. */
export const plumeGeo = new THREE.ConeGeometry(1, 1, 20, 1, true).rotateZ(Math.PI / 2).translate(-0.5, 0, 0);
export function plumeMaterial(color: number) {
  return new THREE.ShaderMaterial({
    uniforms: { color: { value: new THREE.Color(color) } },
    vertexShader:
      'varying vec3 vP; varying vec3 vN; varying vec3 vV; void main(){ vP = position; vN = normalize(normalMatrix * normal); vec4 mv = modelViewMatrix * vec4(position,1.0); vV = normalize(-mv.xyz); gl_Position = projectionMatrix * mv; }',
    fragmentShader: `uniform vec3 color; varying vec3 vP; varying vec3 vN; varying vec3 vV;
      void main(){ float t = clamp(-vP.x, 0.0, 1.0);
        float edge = pow(abs(dot(vN, vV)), 1.5);
        float a = (1.0 - t) * (1.0 - t) * edge;
        vec3 c = mix(vec3(1.0), color, smoothstep(0.0, 0.35, t));
        gl_FragColor = vec4(c * a * 1.6, a); }`,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
  });
}

/** Soft round sprite texture for engine glows. */
let glowTexture: THREE.CanvasTexture | null = null;
export function glowTex() {
  if (!glowTexture) {
    const c = document.createElement('canvas');
    c.width = c.height = 64;
    const g = c.getContext('2d')!;
    const r = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    r.addColorStop(0, '#fff');
    r.addColorStop(0.25, '#ffffffaa');
    r.addColorStop(1, '#ffffff00');
    g.fillStyle = r;
    g.fillRect(0, 0, 64, 64);
    glowTexture = new THREE.CanvasTexture(c);
  }
  return glowTexture;
}

/** Film grain + slight chromatic fringe at the edges. */
const GrainShader = {
  uniforms: { tDiffuse: { value: null }, seed: { value: Math.random() } },
  vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
  fragmentShader: `uniform sampler2D tDiffuse; uniform float seed; varying vec2 vUv;
    float h(vec2 p){ return fract(sin(dot(p, vec2(12.9898,78.233)) + seed) * 43758.5453); }
    void main(){ vec2 d = (vUv - 0.5) * 0.004;
      vec3 c = vec3(texture2D(tDiffuse, vUv + d).r, texture2D(tDiffuse, vUv).g, texture2D(tDiffuse, vUv - d).b);
      c += (h(vUv * 800.0) - 0.5) * 0.045; gl_FragColor = vec4(c, 1.0); }`,
};

export interface Rig {
  key: THREE.DirectionalLight;
  rim: THREE.DirectionalLight;
  planet: THREE.Group;
}

export function addRig(scene: THREE.Scene): Rig {
  scene.add(new THREE.HemisphereLight(0xc8d6ff, 0x0c0c14, 0.7));
  const key = new THREE.DirectionalLight(0xfff1e0, 1.7);
  const rim = new THREE.DirectionalLight(0x9fc4ff, 2.4);
  scene.add(key, rim, key.target, rim.target);
  const planet = new THREE.Group();
  planet.add(new THREE.Mesh(new THREE.SphereGeometry(9, 64, 48), new THREE.MeshStandardMaterial({ color: 0x23405f, roughness: 1 })));
  planet.add(
    new THREE.Mesh(
      new THREE.SphereGeometry(9.4, 64, 48),
      new THREE.MeshBasicMaterial({ color: 0x6fb4ff, transparent: true, opacity: 0.14, side: THREE.BackSide }),
    ),
  );
  scene.add(planet);
  return { key, rim, planet };
}

/**
 * One fixed rig for every battle, aimed at the battle's centre: key from above and in front (the
 * camera always sits on the +z side), cool rim from behind. Planet off to the upper left, fog behind.
 */
export function aimRig(scene: THREE.Scene, rig: Rig, camera: THREE.PerspectiveCamera, centre: THREE.Vector3, dist: number) {
  rig.key.position.copy(centre).add(new THREE.Vector3(-9, 7, 4));
  rig.key.target.position.copy(centre);
  rig.rim.position.copy(centre).add(new THREE.Vector3(3, 5, -9));
  rig.rim.target.position.copy(centre);
  const ray = new THREE.Vector3(-1.0, 1.08, 0.5).unproject(camera).sub(camera.position).normalize();
  rig.planet.position.copy(camera.position).addScaledVector(ray, dist + 60);
  scene.fog = new THREE.Fog(0x05070d, dist * 0.98, dist * 2.4);
}

export interface Post {
  composer: EffectComposer;
  bokeh: BokehPass;
}

/** Depth of field on the battle's focal plane, bloom for engines, filmic output, grain. */
export function makePost(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera, W: number, H: number): Post {
  const composer = new EffectComposer(renderer);
  composer.setPixelRatio(renderer.getPixelRatio());
  composer.setSize(W, H);
  composer.addPass(new RenderPass(scene, camera));
  const bokeh = new BokehPass(scene, camera, { focus: 10, aperture: 0.0001, maxblur: 0.004 });
  composer.addPass(bokeh);
  composer.addPass(new UnrealBloomPass(new THREE.Vector2(W, H), 0.3, 0.4, 1.25));
  composer.addPass(new OutputPass());
  composer.addPass(new ShaderPass(GrainShader));
  return { composer, bokeh };
}

/** Focus on the battle. Blur is in screen fractions, so scale it to stay the same in pixels at any width. */
export function focus(post: Post, distance: number, dist: number, W: number) {
  const u = post.bokeh.uniforms as Record<string, { value: number }>;
  const k = Math.min(1, 460 / W);
  u.focus.value = distance;
  u.aperture.value = (0.0009 / dist) * k;
  u.maxblur.value = 0.004 * k;
}
