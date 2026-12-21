// The Wardens of Magellan's ships: paired blades split down the middle. Modelled by eye after the miniatures.
import { block, ball, drum, hull, pair, plate, range, sheet, ship, skin, tube, type Geo, type P2, type P3 } from './kit';

/** Mercury class: two long wedges side by side, a small twin-pronged body between them. */
export function interceptor() {
  const parts: Geo[] = [
    hull([
      { x: -1.14, w: [0.2, 0.16], y: [-0.12, 0.08] },
      { x: -1.04, w: [0.29, 0.24], y: [-0.18, 0.14] },
      { x: -0.4, w: [0.29, 0.24], y: [-0.18, 0.1] },
    ]),
  ];
  parts.push(
    ...pair(skin([
      [[-1.38, -0.2, 0.42], [-1.38, 0.18, 0.42], [-1.38, 0.18, 0.86], [-1.38, -0.2, 0.86]],
      [[-1.23, -0.3, 0.27], [-1.23, 0.28, 0.27], [-1.23, 0.28, 0.93], [-1.23, -0.3, 0.99]],
      [[1.47, -0.3, 0.27], [1.47, -0.18, 0.27], [1.47, -0.18, 0.31], [1.47, -0.3, 0.32]],
    ])),
    ...pair(tube([-1.5, -1.36], [0.1, 0.17], 0, 0.64, 8)),
    ...pair(sheet([[-0.86, 0.42, 0.1, 0.27], [0.1, 0.42, 0, 0.12], [0.1, 0.48, 0, 0.11], [-0.4, 0.66, 0.05, 0.18], [-0.86, 0.72, 0.1, 0.25]])),
    // Armour strips along the outer side, in three lengths.
    ...pair(skin([[[-1.08, -0.2, 0.9], [-1.08, 0.2, 0.86], [-1.08, 0.18, 0.99], [-1.08, -0.18, 1.0]], [[-0.4, -0.2, 0.72], [-0.4, 0.12, 0.7], [-0.4, 0.1, 0.84], [-0.4, -0.18, 0.86]]])),
    ...pair(skin([[[-0.4, -0.16, 0.74], [-0.4, 0.06, 0.72], [-0.4, 0.05, 0.82], [-0.4, -0.15, 0.83]], [[0.35, -0.2, 0.55], [0.35, 0.0, 0.54], [0.35, -0.01, 0.64], [0.35, -0.19, 0.65]]])),
    // Prongs.
    ...pair(hull([
      { x: -0.5, w: [0.1, 0.09], y: [-0.14, 0.09], cut: 0.02 },
      { x: 0.05, w: [0.09, 0.07], y: [-0.14, 0.0], cut: 0.02 },
      { x: 0.17, w: [0.05, 0.04], y: [-0.13, -0.06], cut: 0.01 },
    ]).translate(0, 0, 0.15)),
    block([0.3, 0.07, 0.12], [-0.42, 0.1, 0], 0.03),
    block([0.24, 0.05, 0.36], [-0.8, 0.15, 0], 0.03),
  );
  return ship(parts);
}

/** Xenon class: two unequal blades with a pod between them, and a gun mount outside the shorter. */
export function cruiser() {
  // A blade: its flat inner side at z = `at`, bulging `s` ways, thickest amidships.
  const blade = (s: number, at: number, stations: [number, number, number][]) =>
    skin(stations.map(([x, w, h]): P3[] => [[x, -h, at], [x, h, at], [x, h * 0.72, at + s * w * 0.45], [x, h * 0.18, at + s * w], [x, -h * 0.18, at + s * w], [x, -h * 0.72, at + s * w * 0.45]]));
  const parts: Geo[] = [
    blade(-1, -0.16, [[-1.5, 0.03, 0.06], [-1.44, 0.07, 0.08], [-0.94, 0.17, 0.15], [-0.79, 0.48, 0.24], [-0.5, 0.48, 0.24], [0, 0.38, 0.21], [1.43, 0.08, 0.1], [1.49, 0.02, 0.08]]),
    blade(1, 0.11, [[-1.5, 0.03, 0.05], [-1.42, 0.07, 0.07], [-0.92, 0.17, 0.15], [-0.74, 0.27, 0.24], [-0.48, 0.27, 0.24], [-0.2, 0.2, 0.18], [0.58, 0.08, 0.09], [0.67, 0.03, 0.07]]),
    hull([
      { x: -0.9, w: [0.1, 0.08], y: [-0.08, 0.06] },
      { x: -0.66, w: [0.16, 0.14], y: [-0.13, 0.12] },
      { x: -0.42, w: [0.16, 0.14], y: [-0.13, 0.12] },
      { x: 0.17, w: [0.1, 0.08], y: [-0.08, 0.04] },
    ]).translate(0, 0, -0.03),
    plate([[-0.82, 0.3], [-0.34, 0.3], [-0.38, 0.38], [-0.54, 0.65], [-0.66, 0.65], [-0.8, 0.38]], [-0.1, 0.06], 0.02),
    ball(0.065, -0.58, 0.07, 0.44),
    block([0.24, 0.05, 0.05], [-0.42, 0.18, -0.4]),
  ];
  for (const s of [-1, 1]) parts.push(block([0.3, 0.03, 0.04], [-0.44 + s * 0.02, 0.17 - (s + 1) * 0.02, -0.36 - s * 0.07], 0.005));
  return ship(parts);
}

/** Krypton class: a hull split along its keel, with folded wings and two engine booms. */
export function dreadnought() {
  const parts: Geo[] = [block([0.5, 0.26, 0.4], [-0.7, 0, 0], 0.04)];
  parts.push(
    // Engine boom.
    ...pair(hull([
      { x: -1.46, w: [0.06, 0.05], y: [-0.08, 0.14], cut: 0.02 },
      { x: -1.3, w: [0.1, 0.08], y: [-0.12, 0.2], cut: 0.03 },
      { x: -0.85, w: [0.2, 0.17], y: [-0.18, 0.28], cut: 0.05 },
    ]).translate(0, 0, 0.37)),
    ...pair(tube([-1.5, -1.42], [0.03, 0.04], 0.03, 0.37, 8)),
    // Inner hull, from the shoulder to the long point beside the slot.
    ...pair(sheet([[-0.95, 0.2, -0.2, 0.2], [-0.45, 0.05, -0.24, 0.18], [1.49, 0.05, -0.25, -0.18], [1.49, 0.1, -0.25, -0.18], [-0.05, 0.72, -0.24, 0.12], [-0.95, 0.56, -0.2, 0.24]])),
    // Ridge plates along it.
    ...pair(sheet([[-0.42, 0.1, 0.1, 0.3], [0.05, 0.1, 0, 0.24], [0.05, 0.42, 0, 0.22], [-0.42, 0.5, 0.1, 0.3]])),
    ...pair(sheet([[0.05, 0.1, -0.05, 0.2], [1.2, 0.1, -0.24, -0.08], [1.1, 0.17, -0.24, -0.08], [0.05, 0.38, -0.05, 0.17]])),
    ...pair(sheet([[0.0, 0.46, -0.05, 0.17], [0.9, 0.24, -0.2, -0.06], [0.86, 0.29, -0.2, -0.07], [0.0, 0.64, -0.05, 0.13]])),
    // Wing: out and back to its elbow, then a blade forward.
    ...pair(sheet([[-0.95, 0.42, -0.18, 0.26], [-0.45, 0.4, -0.18, 0.28], [-0.04, 0.7, -0.22, 0.1], [-0.05, 1.27, -0.2, 0.06], [-0.34, 1.31, -0.18, 0.1], [-0.43, 1.25, -0.18, 0.12], [-0.95, 0.58, -0.16, 0.22]])),
    ...pair(sheet([[-0.05, 1.27, -0.2, 0.06], [-0.04, 0.7, -0.22, 0.1], [1.15, 0.58, -0.24, -0.16]])),
    // Emblem and vents on the wing.
    ...pair(plate([[-0.55, 0.84], [-0.4, 0.74], [-0.22, 0.92], [-0.36, 1.04]], [0.05, 0.19], 0.02)),
    ...pair(block([0.09, 0.08, 0.32], [0.15, 0.05, 0.92], 0.02)), ...pair(block([0.16, 0.05, 0.08], [0.72, -0.06, 0.7], 0.02)),
  );
  return ship(parts);
}

/** Rhodium class: a weapon turret with two folded blades, turned on a heavy base. */
export function starbase() {
  const base: P2[] = [[-0.6, -0.02], [0.3, -0.38], [1.18, -0.32], [1.27, 0.36], [0.45, 0.65], [-0.52, 0.5]];
  const parts: Geo[] = [
    plate(base, [-0.68, -0.2], 0.03),
    plate(base.map(([x, z]): P2 => [0.35 + (x - 0.35) * 0.95, 0.12 + (z - 0.12) * 0.95]), [-0.86, -0.66]),
    drum([-0.22, -0.14], [0.36, 0.34], 0.35, 0.1), drum([-0.16, 0.2], [0.25, 0.22], 0.38, 0.08),
  ];
  // Rows of launch tubes on the base's long sides.
  for (const i of range(5)) for (const j of range(2)) {
    parts.push(block([0.07, 0.06, 0.06], [-0.32 + i * 0.13, -0.38 - j * 0.09, 0.53 + i * 0.02]));
    parts.push(block([0.07, 0.06, 0.06], [0.66 + i * 0.11, -0.38 - j * 0.09, 0.58 - i * 0.04]));
  }
  // Turret, built along z and then turned: a ribbed block with a blade folded forward at each end.
  const turret: Geo[] = [
    skin([-0.86, -0.7, 0.7, 0.86].map((z, i): P3[] => {
      const k = i % 3 ? 1 : 0.72;
      return [[-0.3 * k, 0.1, z], [-0.34 * k, 0.38, z], [-0.1, 0.56 * (0.8 + 0.2 * k), z], [0.26 * k, 0.5, z], [0.42 * k, 0.24, z], [0.3 * k, 0.04, z]];
    })),
  ];
  for (const i of range(7)) turret.push(block([0.46, 0.06, 0.09], [0.04, 0.54, -0.6 + i * 0.2], 0.02).rotateZ(-0.1));
  for (const i of range(4)) for (const j of range(2)) turret.push(...pair(block([0.05, 0.05, 0.06], [-0.34, 0.2 + j * 0.09, 0.2 + i * 0.1])));
  turret.push(
    ...pair(sheet([[-0.2, 0.78, 0.18, 0.46], [0.3, 0.8, 0.12, 0.38], [0.16, 1.58, 0.24, 0.4], [-0.02, 1.62, 0.26, 0.42]])),
    ...pair(sheet([[-0.18, 0.78, 0.22, 0.46], [0.04, 1.62, 0.26, 0.42], [-0.1, 1.66, 0.28, 0.43], [-1.42, 1.0, 0.56, 0.66], [-1.4, 0.72, 0.58, 0.68]])),
    ...pair(sheet([[-0.36, 0.92, 0.4, 0.53], [-0.24, 1.42, 0.4, 0.5], [-1.2, 0.98, 0.55, 0.68], [-1.2, 0.8, 0.55, 0.69]])),
  );
  for (const g of turret) parts.push(g.rotateY(-0.5).translate(0.42, 0, 0));
  return ship(parts);
}
