// The Mechanema's ships: angular frames of pods and bars. Modelled by eye after the miniatures.
import { around, ball, block, drum, fin, hull, pair, plate, range, sheet, ship, skin, tube, type Geo, type P3 } from './kit';

/** Gamma class: a tapering armoured body with forward-swept wings low at its sides, guns at the narrow end. */
export function interceptor() {
  const parts: Geo[] = [
    hull([
      { x: -1.37, w: [0.42, 0.38], y: [-0.17, 0.28], cut: 0.05 },
      { x: -0.1, w: [0.75, 0.68], y: [-0.21, 0.4], cut: 0.07 },
      { x: 0.62, w: [0.5, 0.45], y: [-0.21, 0.13], cut: 0.05 },
      { x: 1.35, w: [0.24, 0.21], y: [-0.2, -0.11], cut: 0.03 },
    ]),
    // Armour down the back: forward hatch, middle panel, ribs over the stern.
    sheet([[0.72, -0.24, 0.05, 0.13], [1.22, -0.16, -0.14, -0.05], [1.22, 0.16, -0.14, -0.05], [0.72, 0.24, 0.05, 0.13]]),
    sheet([[0.02, -0.36, 0.3, 0.41], [0.6, -0.26, 0.08, 0.18], [0.6, 0.26, 0.08, 0.18], [0.02, 0.36, 0.3, 0.41]]),
    // Gun.
    block([0.22, 0.1, 0.16], [1.2, -0.05, 0]),
    tube([1.28, 1.4], [0.045, 0.045], -0.04, 0, 8),
  ];
  for (const z of [-0.2, 0, 0.2]) parts.push(sheet([[-1.26, z - 0.03, 0.2, 0.33], [-0.26, z - 0.03, 0.3, 0.43], [-0.26, z + 0.03, 0.3, 0.43], [-1.26, z + 0.03, 0.2, 0.33]]));
  // Raised rails along both edges.
  parts.push(
    ...pair(sheet([[-1.35, 0.3, 0.2, 0.32], [-0.1, 0.55, 0.3, 0.44], [-0.1, 0.66, 0.3, 0.42], [-1.35, 0.38, 0.2, 0.3]])),
    ...pair(sheet([[-0.1, 0.55, 0.3, 0.44], [1.3, 0.13, -0.2, -0.06], [1.3, 0.21, -0.2, -0.08], [-0.1, 0.66, 0.3, 0.42]])),
  );
  parts.push(...pair(tube([1.25, 1.4], [0.05, 0.05], -0.13, 0.19, 8)));
  // Tail fins, wings, and the curved blades above them.
  parts.push(...pair(skin([[[-0.98, 0.22, 0.42], [-1.37, 0.26, 0.4], [-1.49, 0.47, 0.32], [-1.16, 0.44, 0.34]], [[-0.98, 0.22, 0.36], [-1.37, 0.26, 0.34], [-1.49, 0.47, 0.29], [-1.16, 0.44, 0.3]]])));
  parts.push(...pair(sheet([[0.35, 0.5, -0.16, 0.02], [0.9, 0.36, -0.2, -0.06], [1.0, 0.44, -0.24, -0.14], [1.32, 0.82, -0.44, -0.38], [1.5, 0.89, -0.47, -0.41], [0.82, 1.06, -0.47, -0.41], [0.67, 1.06, -0.45, -0.36], [0.45, 0.75, -0.3, -0.12]])));
  parts.push(...pair(sheet([[-0.05, 0.6, 0.12, 0.34], [0.52, 0.55, 0.08, 0.2], [0.5, 0.82, 0.14, 0.22], [0.4, 0.91, 0.18, 0.25], [0.28, 0.95, 0.2, 0.27], [0.1, 0.92, 0.18, 0.28]])));
  return ship(parts);
}

/** Beta class: two pointed hulls joined by a bridge, with drooping blade wings outside them. */
export function cruiser() {
  const parts: Geo[] = [
    block([0.48, 0.22, 0.8], [-0.16, 0.02, 0], 0.03),
    // The long antenna that only one side has.
    tube([0.05, 0.4], [0.05, 0.03], 0.02, 0.26, 8),
    tube([0.4, 0.8], [0.02, 0.014], 0.02, 0.26, 6),
  ];
  for (const i of range(5)) parts.push(tube([0.3 + i * 0.09, 0.34 + i * 0.09], [0.04, 0.04], 0.02, 0.26, 8));
  for (const i of range(4)) parts.push(block([0.06, 0.05, 0.12], [0.02, 0.13, -0.24 + i * 0.15]));
  parts.push(
    ...pair(
      sheet([
        [-0.95, 0.26, 0.06, 0.2], [-0.84, 0.26, 0.05, 0.2], [-0.76, 0.33, 0.03, 0.2], [0.82, 0.33, 0.12, 0.19], [0.46, 0.53, 0.05, 0.19],
        [0.08, 0.7, -0.04, 0.17], [0.05, 0.84, -0.1, 0.12], [-0.4, 0.84, -0.1, 0.12], [-0.95, 0.62, 0.06, 0.2],
      ]),
    ),
  );
  parts.push(...pair(plate([[-0.82, 0.36], [-0.3, 0.36], [-0.3, 0.72], [-0.82, 0.55]], [0.18, 0.225], 0.03)));
  parts.push(...pair(sheet([[-0.4, 0.8, -0.12, 0.1], [0.08, 0.8, -0.12, 0.1], [0.08, 1.05, -0.2, -0.05], [0.92, 1.3, -0.23, -0.12], [0.68, 1.41, -0.23, -0.14], [-0.58, 1.49, -0.18, -0.12], [-0.4, 1.26, -0.18, -0.06]])));
  // Twin guns along each wing.
  parts.push(...pair(tube([0.05, 0.6], [0.045, 0.045], -0.12, 1.03, 8)), ...pair(tube([0.6, 0.95], [0.025, 0.025], -0.12, 1.05, 6)), ...pair(tube([0.6, 0.85], [0.025, 0.025], -0.12, 0.96, 6)));
  return ship(parts);
}

/** Alpha class: a heavy crossbar strung with unlike pods, an arrowhead at each end. */
export function dreadnought() {
  const parts: Geo[] = [
    skin([-1.2, 1.2].map((z): P3[] => [[-0.46, -0.14, z], [-0.46, 0.08, z], [-0.38, 0.13, z], [-0.08, 0.13, z], [0.03, 0.02, z], [0.03, -0.14, z]])),
    // Tall pod to port, its edges cut off.
    hull([
      { x: -0.57, w: [0.1, 0.09], y: [-0.22, 0.2], cut: 0.03 },
      { x: -0.5, w: [0.13, 0.11], y: [-0.29, 0.27], cut: 0.04 },
      { x: 0.32, w: [0.13, 0.11], y: [-0.29, 0.27], cut: 0.04 },
      { x: 0.4, w: [0.1, 0.09], y: [-0.22, 0.2], cut: 0.03 },
    ]).translate(0, 0, -0.54),
    // Low round-nosed pod to starboard.
    plate([[-0.55, 0.44], [0.36, 0.44], [0.46, 0.49], [0.51, 0.59], [0.46, 0.69], [0.36, 0.74], [-0.55, 0.74]], [-0.3, 0.12], 0.02),
    // Bridge in the middle, with a gun.
    block([0.7, 0.26, 0.34], [-0.17, 0.0, 0.22]),
    block([0.3, 0.14, 0.22], [-0.25, 0.18, 0.18], 0.03),
    fin([[-0.4, 0.2], [-0.4, 0.3], [-0.2, 0.24], [-0.16, 0.18]], [0.24, 0.3]),
    block([0.44, 0.09, 0.1], [0.16, -0.05, 0.08]),
    // Gun beside the starboard arrowhead, launcher beside the port one.
    block([1.18, 0.16, 0.2], [-0.1, -0.12, 1.02]),
    tube([0.48, 0.7], [0.07, 0.035], -0.12, 1.02, 8),
    block([0.55, 0.12, 0.12], [0.49, -0.1, -1.08]),
  ];
  for (const s of [-1, 1])
    parts.push(sheet([[-0.36, s * 1.49, -0.2, 0.1], [-0.87, s * 1.21, -0.1, 0.03], [-0.87, s * 1.11, -0.1, 0.05], [-0.36, s * 1.11, -0.2, 0.17], [0.84, s * 1.11, -0.07, 0], [0.7, s * 1.17, -0.08, 0]]));
  for (const z of [-1.02, -0.8, -0.3, -0.1, 0.38, 0.84]) parts.push(block([0.1, 0.1, 0.13], [-0.42, 0.09, z], 0.015));
  for (const i of range(7)) parts.push(block([0.04, 0.03, 0.22], [-0.44 + i * 0.12, 0.13, 0.59]));
  for (const i of range(3)) parts.push(...[-0.68, -0.4].map((z) => block([0.8, 0.03, 0.03], [-0.08, -0.16 + i * 0.12, z])));
  return ship(parts);
}

/** Delta class: twelve clawed pods hanging around a disc, a dish on top. */
export function starbase() {
  // One pod, along +x: flat on top, its outer half hanging down as a tapering leg.
  const cross = (x: number, w: number, low: number, top: number): P3[] => [[x, low, -w * 0.8], [x, top - 0.05, -w], [x, top, -w * 0.8], [x, top, w * 0.8], [x, top - 0.05, w], [x, low, w * 0.8]];
  const pod = [
    skin([cross(0.62, 0.07, -0.05, 0.12), cross(1.02, 0.15, -0.12, 0.13), cross(1.38, 0.2, -0.16, 0.13), cross(1.46, 0.18, -0.16, 0.07)]),
    skin([
      [[1.12, -0.1, -0.17], [1.46, -0.1, -0.19], [1.46, -0.1, 0.19], [1.12, -0.1, 0.17]],
      [[1.16, -0.4, -0.16], [1.46, -0.4, -0.18], [1.46, -0.4, 0.18], [1.16, -0.4, 0.16]],
      [[1.26, -0.67, -0.07], [1.42, -0.67, -0.08], [1.42, -0.67, 0.08], [1.26, -0.67, 0.07]],
    ]),
    block([0.05, 0.08, 0.2], [1.47, -0.05, 0]),
    ...range(5).map((i) => block([0.035, 0.03, 0.12 + i * 0.045], [0.88 + i * 0.1, 0.135, 0])),
  ];
  const parts: Geo[] = [
    drum([-0.1, 0.02], [0.95, 1.07], 0, 0, 24), drum([0, 0.12], [0.8, 0.72], 0, 0, 24), drum([0.1, 0.19], [0.69, 0.66], 0, 0, 24),
    drum([-0.24, -0.1], [0.4, 0.5], 0, 0, 16),
    // Dish: a post in a fork, carrying a tilted panel.
    drum([0.18, 0.36], [0.1, 0.07], 0, 0, 10),
    block([0.12, 0.12, 0.72], [0, 0.26, 0], 0.02),
    block([0.42, 0.13, 0.46], [0, 0, 0], 0.03).rotateZ(-0.75).translate(0.02, 0.47, 0),
    ball(0.09, 0, 0.38, 0),
  ];
  for (const g of pod) parts.push(...around(12, g));
  return ship(parts);
}
