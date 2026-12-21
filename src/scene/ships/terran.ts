// The Terrans' ships: flat hulls with domes, needle guns and swept wings. Modelled by eye after the miniatures.
import { around, ball, block, drum, fin, pair, plate, range, sheet, ship, skin, tube, type Geo, type P2, type P3 } from './kit';

/** A single dart with a tail fin, long guns under its wings and a dome amidships. */
export function interceptor() {
  const parts: Geo[] = [
    plate([[-0.9, -0.36], [-0.72, -0.56], [0, -0.52], [0.6, -0.38], [0.8, -0.27], [0.9, -0.1], [0.9, 0.1], [0.8, 0.27], [0.6, 0.38], [0, 0.52], [-0.72, 0.56], [-0.9, 0.36]], [-0.13, -0.02], 0.04),
    // Ridged back, falling away to the bow.
    skin([
      [[-0.88, -0.03, -0.3], [-0.88, 0.05, 0], [-0.88, -0.03, 0.3]],
      [[0, -0.03, -0.45], [0, 0.08, 0], [0, -0.03, 0.45]],
      [[0.6, -0.03, -0.26], [0.6, 0.0, 0], [0.6, -0.03, 0.26]],
    ]),
    plate([[0.25, -0.1], [0.85, -0.12], [0.85, 0.12], [0.25, 0.1]], [-0.03, 0.02], 0.02),
    block([0.24, 0.14, 0.4], [-0.98, -0.06, 0]),
    fin([[-1.1, -0.1], [-1.2, 0.27], [-0.65, 0.27], [-0.08, 0.04], [-0.08, -0.04]], [-0.045, 0.045]),
    ball(0.18, 0.05, 0.05, 0),
  ];
  parts.push(...pair(sheet([[-0.77, 0.5, -0.1, 0], [-0.18, 0.5, -0.1, 0], [-0.45, 1.26, -0.08, -0.03], [-0.94, 1.49, -0.08, -0.03]])));
  parts.push(...pair(drum([-0.02, 0.02], [0.1, 0.08], -0.5, 0.46, 14)));
  // Guns: a long barrel in three steps, with an engine at its tail; two short prongs at the bow.
  parts.push(...pair(tube([-0.88, -0.66], [0.08, 0.08], -0.12, 0.46)), ...pair(tube([-0.66, 0.6], [0.06, 0.06], -0.12, 0.46)));
  parts.push(...pair(tube([0.6, 0.86], [0.045, 0.045], -0.12, 0.46)), ...pair(tube([0.86, 1.04], [0.03, 0.008], -0.12, 0.46)));
  parts.push(...pair(tube([0.8, 1.18], [0.02, 0.02], -0.08, 0.13, 6)));
  return ship(parts);
}

/** A round-nosed hull with a gun pod on each wing and four engines. */
export function cruiser() {
  const parts: Geo[] = [
    plate([[0, -0.4], [0.7, -0.35], [0.87, -0.22], [0.94, 0], [0.87, 0.22], [0.7, 0.35], [0, 0.4]], [-0.22, -0.03], 0.04),
    sheet([[-0.66, -0.33, -0.2, 0.06], [0.28, -0.3, -0.2, -0.02], [0.28, 0.3, -0.2, -0.02], [-0.66, 0.33, -0.2, 0.06]]),
    sheet([[-0.66, -0.16, 0, 0.12], [0.24, -0.1, -0.06, 0.02], [0.24, 0.1, -0.06, 0.02], [-0.66, 0.16, 0, 0.12]]),
    fin([[-0.62, 0.05], [-0.62, 0.29], [-0.42, 0.24], [0.12, 0.23], [0.3, 0.02]], [-0.035, 0.035]),
    drum([-0.04, 0.0], [0.2, 0.18], 0.68, 0, 18),
    ball(0.15, 0.68, 0, 0),
  ];
  parts.push(...pair(tube([0.85, 1.12], [0.022, 0.022], -0.1, 0.13, 6)));
  // Main engines.
  parts.push(...pair(tube([-0.84, -0.6], [0.18, 0.18], -0.05, 0.22, 8)), ...pair(tube([-0.96, -0.84], [0.09, 0.16], -0.05, 0.22, 8)));
  // Inner wing, pod with engine and twin guns, then the hooked outer wing.
  parts.push(...pair(sheet([[-0.56, 0.3, -0.18, -0.04], [0.12, 0.3, -0.18, -0.04], [0.02, 0.45, -0.16, -0.06], [0.12, 0.64, -0.16, -0.06], [-0.52, 0.64, -0.16, -0.06]])));
  parts.push(...pair(plate([[-0.82, 0.6], [0.48, 0.6], [0.56, 0.65], [0.56, 0.75], [0.48, 0.8], [-0.82, 0.8]], [-0.2, 0.0], 0.025)));
  parts.push(...pair(tube([-0.96, -0.8], [0.14, 0.14], -0.1, 0.7, 8)), ...pair(tube([-1.05, -0.96], [0.07, 0.13], -0.1, 0.7, 8)));
  parts.push(...pair(tube([0.5, 0.86], [0.03, 0.03], -0.12, 0.74, 8)), ...pair(tube([0.5, 0.76], [0.03, 0.03], -0.08, 0.65, 8)));
  parts.push(
    ...pair(
      sheet([
        [0.14, 0.78, -0.16, -0.04], [-0.06, 1.3, -0.14, -0.05], [-0.33, 1.46, -0.14, -0.06], [-0.63, 1.49, -0.14, -0.07],
        [-1.1, 1.3, -0.14, -0.1], [-0.88, 1.08, -0.14, -0.06], [-0.68, 0.78, -0.16, -0.02],
      ]),
    ),
  );
  return ship(parts);
}

/** A long arrowhead under two tall fins, with hooked gun wings. */
export function dreadnought() {
  const parts: Geo[] = [
    // Lower hull, and the deck over it sloping to the bow.
    sheet([
      [-1.34, -0.6, -0.42, -0.2], [-0.3, -0.57, -0.36, -0.17], [0.45, -0.58, -0.34, -0.17], [1.32, -0.24, -0.28, -0.19],
      [1.32, 0.24, -0.28, -0.19], [0.45, 0.58, -0.34, -0.17], [-0.3, 0.57, -0.36, -0.17], [-1.34, 0.6, -0.42, -0.2],
    ]),
    sheet([[-1.36, -0.26, -0.3, -0.04], [0, -0.28, -0.3, -0.06], [1.35, -0.2, -0.26, -0.17], [1.35, 0.2, -0.26, -0.17], [0, 0.28, -0.3, -0.06], [-1.36, 0.26, -0.3, -0.04]]),
    drum([-0.12, -0.09], [0.17, 0.15], 0.62, 0, 16),
    ball(0.12, 0.62, -0.09, 0),
    ball(0.13, -1.36, -0.17, 0),
  ];
  for (const z of [-0.13, 0, 0.13]) parts.push(tube([1.3, 1.48], [0.035, 0.035], -0.22, z, 8));
  // The two fins, and the lower ones leaning out beside them.
  parts.push(...pair(fin([[-1.36, -0.1], [-1.36, 0.42], [-0.95, 0.42], [-0.62, 0.46], [0.08, -0.09]], [0.1, 0.17])));
  parts.push(
    ...pair(
      skin([
        [[-1.36, -0.25, 0.3], [-1.36, -0.05, 0.42], [-1.36, 0.15, 0.74], [-1.36, 0.1, 0.82], [-1.36, -0.25, 0.8]],
        [[-0.92, -0.25, 0.3], [-0.92, -0.05, 0.42], [-0.92, 0.15, 0.74], [-0.92, 0.1, 0.84], [-0.92, -0.25, 0.8]],
        [[-0.2, -0.25, 0.3], [-0.2, -0.18, 0.34], [-0.2, -0.17, 0.4], [-0.2, -0.18, 0.44], [-0.2, -0.25, 0.44]],
      ]),
    ),
  );
  parts.push(...pair(tube([-1.44, -1.2], [0.1, 0.12], -0.2, 0.36)));
  // Turrets on the shoulders.
  parts.push(...pair(drum([-0.34, -0.15], [0.19, 0.17], 0.5, 0.52, 6)), ...pair(ball(0.08, 0.5, -0.14, 0.52)));
  const hook: P2[] = [[0, 0.5], [0, 0.88], [-0.09, 1.08], [-0.24, 1.23], [-0.45, 1.31], [-0.9, 1.33], [-1.18, 1.31], [-1.2, 1.27], [-0.98, 1.13], [-0.76, 0.9], [-0.55, 0.6], [-0.5, 0.45]];
  parts.push(...pair(plate(hook, [-0.3, -0.18], 0.015)), ...pair(drum([-0.19, -0.155], [0.25, 0.23], -0.34, 0.95, 20)));
  for (const z of [0.66, 0.74, 0.82]) parts.push(...pair(tube([-0.05, 0.16], [0.03, 0.03], -0.24, z, 8)));
  return ship(parts);
}

/** Four long blades crossed over a ring, with a hub beneath. */
export function starbase() {
  // One blade, along +x: a ridge from the middle out to a point, a little lower at the tip.
  const blade = skin(
    [[0, 0.24, 0.2, -0.12], [0.55, 0.23, 0.17, -0.14], [1.3, 0.17, 0.06, -0.14], [1.85, 0.08, -0.05, -0.15], [2.06, 0.012, -0.1, -0.13]].map(([x, w, top, low]): P3[] => {
      const mid = (top + low) / 2;
      return [[x, low, -w * 0.5], [x, mid, -w], [x, top, 0], [x, mid, w], [x, low, w * 0.5]];
    }),
  );
  const N = 14, OUT = 1.48, IN = 1.15, step = (Math.PI * 2) / N;
  const at = (r: number, a: number, y: number): P3 => [Math.cos(a) * r, y, Math.sin(a) * r];
  const segment = skin([-step / 2, step / 2].map((a) => [at(IN, a, -0.16), at(OUT, a, -0.16), at(OUT, a, -0.02), at(IN, a, -0.02)]));
  const tile = skin([-step * 0.33, step * 0.33].map((a) => [at(1.23, a, -0.03), at(1.41, a, -0.03), at(1.4, a, 0.03), at(1.24, a, 0.03)]));
  const parts: Geo[] = [
    ...around(4, blade, Math.PI / 4), ...around(N, segment), ...around(N, tile),
    drum([-0.18, 0.02], [0.7, 0.66], 0, 0, 20), drum([-0.42, -0.18], [0.5, 0.66], 0, 0, 20), drum([-0.62, -0.42], [0.3, 0.36], 0, 0, 12),
    ...around(4, drum([0.02, 0.08], [0.15, 0.12], 0.45, 0, 12)),
  ];
  for (const i of range(10)) parts.push(block([0.1, 0.16, 0.16], [0.62, -0.28, 0]).rotateY((i / 10) * Math.PI * 2));
  return ship(parts);
}
