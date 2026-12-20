// Selection marks: a dashed outline that follows a group's silhouette a few pixels out, and the
// convex hover/tap zone around a group.
import * as THREE from 'three';

type Pt = [number, number];

/**
 * 1. Render only these ships, flat white, into an offscreen mask at device resolution.
 * 2. Grow the mask by `gapCss` pixels (stamp a disc on every edge pixel).
 * 3. Trace the grown mask's boundary with marching squares, smooth it, return an SVG path in CSS px.
 */
export function silhouettePath(
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
  camera: THREE.Camera,
  ships: THREE.Object3D[],
  mask: THREE.WebGLRenderTarget,
  white: THREE.Material,
  gapCss = 3,
): string {
  const dpr = renderer.getPixelRatio();
  const MW = mask.width, MH = mask.height, GAP = Math.round(gapCss * dpr);
  const keep = new Set<THREE.Object3D>();
  for (const ship of ships) {
    ship.traverse((o) => keep.add(o));
    for (let o = ship.parent; o; o = o.parent) keep.add(o);
  }
  const vis = new Map<THREE.Object3D, boolean>();
  scene.traverse((o) => {
    vis.set(o, o.visible);
    o.visible = keep.has(o);
  });
  const bg = scene.background;
  scene.background = null;
  scene.overrideMaterial = white;
  const clear = renderer.getClearColor(new THREE.Color()), clearA = renderer.getClearAlpha();
  renderer.setRenderTarget(mask);
  renderer.setClearColor(0x000000, 1);
  renderer.clear();
  renderer.render(scene, camera);
  renderer.setRenderTarget(null);
  renderer.setClearColor(clear, clearA);
  scene.overrideMaterial = null;
  scene.background = bg;
  for (const [o, v] of vis) o.visible = v;

  const px = new Uint8Array(MW * MH * 4);
  renderer.readRenderTargetPixels(mask, 0, 0, MW, MH, px);
  const m = new Uint8Array(MW * MH);
  for (let y = 0; y < MH; y++) for (let x = 0; x < MW; x++) m[(MH - 1 - y) * MW + x] = px[(y * MW + x) * 4] > 40 ? 1 : 0; // flip to top-down
  const g = m.slice(), disc: Pt[] = [];
  for (let dy = -GAP; dy <= GAP; dy++) for (let dx = -GAP; dx <= GAP; dx++) if (dx * dx + dy * dy <= GAP * GAP) disc.push([dx, dy]);
  for (let y = 1; y < MH - 1; y++)
    for (let x = 1; x < MW - 1; x++) {
      const i = y * MW + x;
      if (!m[i] || (m[i - 1] && m[i + 1] && m[i - MW] && m[i + MW])) continue;
      for (const [dx, dy] of disc) {
        const X = x + dx, Y = y + dy;
        if (X >= 0 && Y >= 0 && X < MW && Y < MH) g[Y * MW + X] = 1;
      }
    }
  // Marching squares: segments between edge midpoints, oriented so the filled side is always on the
  // same hand (saddles split), chained into closed loops.
  const at = (x: number, y: number) => (x < 0 || y < 0 || x >= MW || y >= MH ? 0 : g[y * MW + x]);
  const next = new Map<string, Pt>();
  const key = (p: Pt) => p[0] * 4 + ',' + p[1] * 4;
  const seg = (a: Pt, b: Pt) => next.set(key(a), b);
  for (let y = -1; y < MH; y++)
    for (let x = -1; x < MW; x++) {
      const c = at(x, y) | (at(x + 1, y) << 1) | (at(x + 1, y + 1) << 2) | (at(x, y + 1) << 3);
      if (c === 0 || c === 15) continue;
      const T: Pt = [x + 0.5, y], R: Pt = [x + 1, y + 0.5], B: Pt = [x + 0.5, y + 1], L: Pt = [x, y + 0.5];
      switch (c) {
        case 1: seg(L, T); break;
        case 2: seg(T, R); break;
        case 3: seg(L, R); break;
        case 4: seg(R, B); break;
        case 5: seg(L, B); seg(R, T); break;
        case 6: seg(T, B); break;
        case 7: seg(L, B); break;
        case 8: seg(B, L); break;
        case 9: seg(B, T); break;
        case 10: seg(T, L); seg(B, R); break;
        case 11: seg(B, R); break;
        case 12: seg(R, L); break;
        case 13: seg(R, T); break;
        case 14: seg(T, L); break;
      }
    }
  const css = ([x, y]: Pt) => `${((x + 0.5) / dpr).toFixed(1)},${((y + 0.5) / dpr).toFixed(1)}`;
  let d = '';
  const seen = new Set<string>();
  for (const [k0, first] of next) {
    if (seen.has(k0)) continue;
    const loop: Pt[] = [];
    let k = k0;
    let p: Pt | undefined = first;
    while (p && !seen.has(k)) {
      seen.add(k);
      loop.push(p);
      k = key(p);
      p = next.get(k);
    }
    if (loop.length < 8) continue;
    // One Chaikin pass takes the stair-steps off.
    const sm = loop.flatMap((a, i): Pt[] => {
      const b = loop[(i + 1) % loop.length];
      return [
        [a[0] * 0.75 + b[0] * 0.25, a[1] * 0.75 + b[1] * 0.25],
        [a[0] * 0.25 + b[0] * 0.75, a[1] * 0.25 + b[1] * 0.75],
      ];
    });
    d += 'M' + sm.map(css).join('L') + 'Z';
  }
  return d;
}

export interface Zone {
  c: Pt;
  pts: Pt[];
}

/** Convex hull (monotone chain), pushed out from its centre by `pad` px. */
export function hull(points: Pt[], pad: number): Zone {
  const P = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cr = (o: Pt, a: Pt, b: Pt) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lo: Pt[] = [], up: Pt[] = [];
  for (const p of P) {
    while (lo.length > 1 && cr(lo[lo.length - 2], lo[lo.length - 1], p) <= 0) lo.pop();
    lo.push(p);
  }
  for (const p of P.reverse()) {
    while (up.length > 1 && cr(up[up.length - 2], up[up.length - 1], p) <= 0) up.pop();
    up.push(p);
  }
  const h = lo.slice(0, -1).concat(up.slice(0, -1));
  const cx = h.reduce((t, p) => t + p[0], 0) / (h.length || 1), cy = h.reduce((t, p) => t + p[1], 0) / (h.length || 1);
  return {
    c: [cx, cy],
    pts: h.map(([x, y]): Pt => {
      const d = Math.hypot(x - cx, y - cy) || 1;
      return [x + ((x - cx) / d) * pad, y + ((y - cy) / d) * pad];
    }),
  };
}

export function inside(z: Zone, x: number, y: number): boolean {
  let c = false;
  for (let i = 0, j = z.pts.length - 1; i < z.pts.length; j = i++) {
    const [xi, yi] = z.pts[i], [xj, yj] = z.pts[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
  }
  return c;
}
