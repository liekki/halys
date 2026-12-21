// The Eridani Empire's ships: armoured blocks, fins and struts. Modelled by eye after the miniatures.
import { around, ball, block, fin, hull, pair, plate, range, sheet, ship, skin, tube, type Geo, type P3 } from './kit';

/** Gladius class: four blade wings around a small body, under a tall curved fin. */
export function interceptor() {
  const parts: Geo[] = [
    hull([
      { x: -0.36, w: [0.28, 0.24], y: [-0.79, -0.4], cut: 0.06 },
      { x: 0.1, w: [0.32, 0.26], y: [-0.79, -0.3], cut: 0.06 },
      { x: 0.55, w: [0.3, 0.24], y: [-0.79, -0.36], cut: 0.06 },
      { x: 0.76, w: [0.17, 0.12], y: [-0.76, -0.42], cut: 0.05 },
    ]),
    // The fin, with a thicker spine up its front edge.
    fin([[0.74, -0.45], [0.76, -0.25], [0.42, 0.4], [0.15, 0.64], [-0.13, 0.79], [-0.34, 0.75], [-0.17, 0.52], [-0.05, 0.28], [0.13, -0.45]], [-0.085, 0.085]),
    fin([[0.78, -0.5], [0.8, -0.24], [0.46, 0.4], [0.36, 0.36], [0.62, -0.24], [0.6, -0.5]], [-0.12, 0.12]),
    block([0.2, 0.14, 0.24], [-0.2, -0.32, 0], 0.04),
  ];
  parts.push(...pair(block([0.3, 0.1, 0.1], [-0.18, -0.3, 0.22], 0.03)));
  // Aft blade, long; forward blade, short.
  parts.push(...pair(sheet([[-0.34, 0.26, -0.79, -0.4], [0.42, 0.26, -0.79, -0.4], [0.42, 0.63, -0.79, -0.43], [0.13, 0.63, -0.79, -0.42], [-0.12, 0.88, -0.79, -0.43], [-0.65, 1.06, -0.78, -0.46], [-1.11, 1.49, -0.76, -0.5], [-1.11, 1.3, -0.76, -0.48]])));
  parts.push(...pair(sheet([[0.38, 0.3, -0.79, -0.42], [0.53, 0.3, -0.79, -0.42], [0.85, 0.48, -0.78, -0.42], [1.11, 0.81, -0.78, -0.42], [0.38, 0.54, -0.79, -0.42]])));
  // Launchers under the long blades.
  parts.push(...pair(block([0.5, 0.14, 0.2], [-0.42, -0.62, 0.95])));
  // Not at the wingtips, though they reach further back.
  return ship(parts, [[-0.36, -0.58, -0.14], [-0.36, -0.58, 0.14]]);
}

/** Pilum class: an armoured fore hull and a slimmer stern on runners. */
export function cruiser() {
  const parts: Geo[] = [
    // Fore hull, leaning forward, with a skid plate under it.
    skin([
      [[-0.32, -0.38, -0.42], [0.04, 0.42, -0.36], [0.04, 0.42, 0.36], [-0.32, -0.38, 0.42]],
      [[1.05, -0.38, -0.38], [1.2, 0.33, -0.3], [1.2, 0.33, 0.3], [1.05, -0.38, 0.38]],
    ]),
    plate([[-0.32, -0.45], [1.04, -0.39], [1.04, 0.39], [-0.32, 0.45]], [-0.46, -0.38]),
    // Neck and stern hull.
    hull([
      { x: -0.6, w: [0.22, 0.22], y: [-0.24, 0.28] },
      { x: 0.1, w: [0.26, 0.26], y: [-0.28, 0.36] },
    ]),
    hull([
      { x: -1.38, w: [0.16, 0.14], y: [-0.12, 0.2], cut: 0.05 },
      { x: -1.26, w: [0.23, 0.2], y: [-0.18, 0.26], cut: 0.05 },
      { x: -0.5, w: [0.31, 0.27], y: [-0.34, 0.35], cut: 0.04 },
      { x: -0.44, w: [0.31, 0.27], y: [-0.34, 0.33], cut: 0.04 },
    ]),
    // Crossbar between the runners, and engines.
    block([0.07, 0.07, 0.76], [-1.42, -0.28, 0]),
    tube([-1.5, -1.3], [0.06, 0.07], 0.12, 0),
    block([0.12, 0.14, 0.24], [-1.4, -0.08, 0]),
  ];
  // Nose: three rounded layers.
  for (const [low, top, x] of [[-0.3, -0.1, 1.48], [-0.08, 0.1, 1.46], [0.12, 0.29, 1.5]])
    parts.push(plate([[1.05, -0.31], [x - 0.12, -0.29], [x - 0.03, -0.18], [x, 0], [x - 0.03, 0.18], [x - 0.12, 0.29], [1.05, 0.31]], [low, top], 0.02));
  parts.push(...pair(tube([-1.45, -0.56], [0.035, 0.055], -0.29, 0.38, 8)), ...pair(ball(0.1, -0.56, -0.25, 0.4)));
  // Strut across the stern's side, a rail and five gun ports along the fore hull, ribs on the neck.
  parts.push(...pair(skin([[-1.25, 0.12, 0.23], [-0.52, -0.12, 0.3]].map(([x, y, z]): P3[] => [[x, y - 0.03, z], [x, y + 0.03, z], [x, y + 0.03, z + 0.03], [x, y - 0.03, z + 0.03]]))));
  parts.push(...pair(block([1.0, 0.045, 0.06], [0.56, 0.18, 0.37])));
  for (const i of range(5)) parts.push(...pair(block([0.075, 0.2, 0.08], [0.12 + i * 0.2, -0.01, 0.39 - i * 0.008])));
  for (const i of range(4)) parts.push(block([0.035, 0.03, 0.44], [-0.34 + i * 0.09, 0.32 + i * 0.012, 0]));
  for (const i of range(3)) parts.push(block([0.05, 0.03, 0.3], [-1.05 + i * 0.17, 0.3 + i * 0.022, 0]));
  return ship(parts);
}

/** Ballista class: a siege engine, with a hammerhead stern, open trusswork amidships and a sloping prow. */
export function dreadnought() {
  const parts: Geo[] = [
    // Prow, under the overhanging roof of the fore block.
    hull([
      { x: 0.95, w: [0.28, 0.24], y: [-0.32, 0.28] },
      { x: 1.38, w: [0.15, 0.12], y: [-0.3, -0.12] },
    ]),
    tube([1.36, 1.5], [0.045, 0.04], -0.24, 0, 8),
    block([0.72, 0.62, 0.58], [0.62, -0.01, 0]),
    sheet([[0.24, -0.29, 0.28, 0.33], [0.6, -0.29, 0.28, 0.38], [1.12, -0.22, 0.28, 0.38], [1.12, 0.22, 0.28, 0.38], [0.6, 0.29, 0.28, 0.38], [0.24, 0.29, 0.28, 0.33]]),
    sheet([[0.5, -0.12, 0.36, 0.4], [1.0, -0.2, 0.36, 0.43], [1.0, 0.2, 0.36, 0.43], [0.5, 0.12, 0.36, 0.4]]),
    // Midships.
    block([0.75, 0.58, 0.54], [-0.05, -0.02, 0]),
    block([0.5, 0.05, 0.34], [-0.02, 0.28, 0], 0.02),
    // Hammerhead stern with a chevron deck.
    hull([
      { x: -1.02, w: [0.3, 0.26], y: [-0.3, 0.26], cut: 0.08 },
      { x: -0.92, w: [0.39, 0.36], y: [-0.38, 0.36], cut: 0.06 },
      { x: -0.3, w: [0.39, 0.36], y: [-0.38, 0.36], cut: 0.06 },
    ]),
    plate([[-0.9, -0.33], [-0.33, -0.33], [-0.23, 0], [-0.33, 0.33], [-0.9, 0.33]], [0.34, 0.44], 0.03),
    // Neck and engine drum.
    tube([-1.22, -1.0], [0.17, 0.17], 0, 0, 12),
    tube([-1.5, -1.2], [0.19, 0.22], 0, 0, 8),
  ];
  for (const i of range(4)) parts.push(block([0.22, 0.05, 0.05], [-1.35, 0, 0.2]).rotateX((i * Math.PI) / 2));
  // Trusses.
  const beam = (a: P3, b: P3) => skin([a, b].map(([x, y, z]): P3[] => [[x, y - 0.025, z - 0.02], [x, y + 0.025, z - 0.02], [x, y + 0.025, z + 0.02], [x, y - 0.025, z + 0.02]]));
  parts.push(...pair(beam([-0.28, 0.25, 0.28], [0.26, -0.28, 0.28])), ...pair(beam([-0.28, -0.28, 0.28], [0.26, 0.25, 0.28])));
  // Rods along the keel, ending in pods.
  parts.push(...pair(tube([-0.32, 0.45], [0.03, 0.03], -0.3, 0.33, 8)), ...pair(tube([0.36, 0.66], [0.05, 0.05], -0.3, 0.33, 8)));
  for (const i of range(6)) parts.push(...pair(block([0.025, 0.09, 0.09], [-0.22 + i * 0.1, -0.3, 0.33])));
  // Wings hanging from the stern.
  parts.push(...pair(sheet([[-0.38, 0.34, -0.42, -0.12], [-0.38, 0.76, -0.44, -0.33], [-0.64, 0.76, -0.44, -0.33], [-0.8, 0.66, -0.43, -0.3], [-0.84, 0.5, -0.42, -0.24], [-0.92, 0.34, -0.42, -0.14]])));
  parts.push(...pair(sheet([[-0.44, 0.42, -0.2, -0.13], [-0.44, 0.62, -0.3, -0.23], [-0.72, 0.62, -0.3, -0.25], [-0.8, 0.42, -0.2, -0.15]])));
  for (const x of [-0.8, -0.6, -0.42]) parts.push(...pair(block([0.08, 0.3, 0.05], [x, 0.05, 0.39])));
  return ship(parts);
}

/** Scutum class: a stepped tower on four armoured feet. */
export function starbase() {
  const parts: Geo[] = [
    plate([[-0.82, -0.38], [-0.38, -0.82], [0.38, -0.82], [0.82, -0.38], [0.82, 0.38], [0.38, 0.82], [-0.38, 0.82], [-0.82, 0.38]], [-0.32, 0.0], 0.03),
    // Tower.
    block([0.8, 0.5, 0.8], [0, -0.05, 0]),
    block([0.76, 0.26, 0.76], [0, 0.29, 0], 0.07),
    block([0.5, 0.06, 0.5], [0, 0.44, 0], 0.05),
  ];
  // One arm, along +x: bridge, a barrel lying on it, and the foot sloping down to its toe.
  const foot = (x0: number, x1: number, w0: number, w1: number, y0: P3, y1: P3) =>
    skin([[x0, w0, y0], [x1, w1, y1]].map(([x, w, y]): P3[] => {
      const [low, mid, top] = y as P3, k = w as number, at = x as number;
      return [[at, low, -k], [at, mid, -k], [at, top, -k * 0.82], [at, top, k * 0.82], [at, mid, k], [at, low, k]];
    }));
  const arm = [
    block([0.44, 0.24, 0.7], [0.6, 0.0, 0], 0.03),
    ...pair(block([0.3, 0.06, 0.2], [0.6, 0.14, 0.22], 0.02)),
    tube([0.3, 0.9], [0.14, 0.14], 0.07, 0, 14),
    foot(0.8, 1.5, 0.39, 0.3, [-0.45, -0.1, 0.02], [-0.45, -0.38, -0.34]),
    foot(0.98, 1.36, 0.26, 0.22, [-0.2, 0.0, 0.03], [-0.4, -0.24, -0.21]),
  ];
  for (const g of arm) parts.push(...around(4, g));
  return ship(parts);
}
