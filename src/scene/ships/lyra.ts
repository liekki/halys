// The Enlightened of Lyra's ships: grown shells, beaks and gills. Modelled by eye after the miniatures.
import { around, block, drum, fin, pair, plate, pod, range, seed, sheet, shell, ship, skin, tube, turned, type Geo, type P3 } from './kit';

/** Satori class: a long arched beak over a gilled, winged stern. */
export function interceptor() {
  const parts: Geo[] = [
    // Back and beak.
    pod([[-1.49, 0.03, 0.05, 0.22], [-1.2, 0.12, 0.12, 0.27], [-0.95, 0.25, 0.16, 0.32], [-0.4, 0.3, 0.17, 0.3], [0.2, 0.3, 0.24, 0.24], [0.6, 0.27, 0.25, 0.14], [0.95, 0.22, 0.2, -0.04], [1.25, 0.14, 0.12, -0.24], [1.43, 0.08, 0.06, -0.46], [1.49, 0.02, 0.01, -0.6]], 14, 0.5),
    // Shoulders: one broad rounded mass from side to side.
    pod([[-1.1, 0.24, 0.78, -0.1], [-0.8, 0.32, 0.88, -0.1], [-0.4, 0.33, 0.82, -0.12], [-0.05, 0.3, 0.58, -0.12], [0.15, 0.2, 0.32, -0.1], [0.22, 0.08, 0.14, -0.08]], 18, 0.6),
    pod([[-1.24, 0.12, 0.5, -0.36], [-0.7, 0.16, 0.5, -0.36], [-0.3, 0.12, 0.4, -0.34], [0, 0.04, 0.2, -0.3]], 12, 0.6),
    block([0.72, 0.05, 0.12], [-0.68, 0.6, 0], 0.02),
  ];
  parts.push(
    // Gills: slats standing out behind and above the shoulders, and a blade at each tip.
    ...pair(sheet([[-1.3, 0.24, -0.1, 0.18], [-0.35, 0.24, 0.1, 0.36], [-0.33, 0.35, 0.1, 0.33], [-1.3, 0.35, -0.1, 0.16]])),
    ...pair(sheet([[-1.18, 0.41, -0.15, 0.14], [-0.45, 0.41, 0.05, 0.26], [-0.45, 0.48, 0.05, 0.24], [-1.18, 0.48, -0.15, 0.12]])),
    ...pair(sheet([[-1.14, 0.655, -0.2, 0.1], [-0.07, 0.675, -0.06, -0.03], [-0.55, 0.7, -0.1, 0.15], [-1.14, 0.7, -0.2, 0.09]])),
    ...pair(sheet([[-1.27, 0.9, -0.16, -0.1], [-0.1, 0.91, -0.12, -0.08], [-0.28, 0.97, -0.13, -0.06], [-0.5, 1.04, -0.14, -0.06], [-0.75, 1.07, -0.14, -0.07], [-1.05, 1.0, -0.15, -0.09]])),
    ...pair(block([0.5, 0.06, 0.3], [-0.72, -0.11, 0.84], 0.02)),
    // Cheeks along the beak.
    ...pair(sheet([[0.5, 0.2, 0.1, 0.3], [1.28, 0.07, -0.34, -0.12], [1.28, 0.14, -0.36, -0.18], [0.9, 0.24, -0.1, 0.08], [0.5, 0.28, 0.0, 0.24]])),
    ...pair(tube([-1.3, -1.0], [0.09, 0.12], -0.05, 0.22)), ...pair(tube([-1.26, -1.0], [0.08, 0.11], -0.12, 0.54)),
  );
  return ship(parts, [[-1.3, -0.05, -0.22], [-1.3, -0.05, 0.22]]);
}

/** Bodhi class: a tall thin hull like a gauntlet, rolled halfway onto its side so it shows from above. */
export function cruiser() {
  // Built flat (z = its height, y = its thickness), then rolled.
  const side = (g: Geo) => [g, g.clone().rotateX(Math.PI).scale(1, 1, 1)];
  const parts: Geo[] = [];
  const hull = plate([[-1.06, -0.6], [1.2, -0.58], [1.42, -0.42], [1.47, -0.2], [1.46, 0.42], [1.38, 0.58], [1.08, 0.6], [0.92, 0.45], [-0.1, 0.2], [-0.62, 0.02], [-1.0, -0.02]], [0, 0.11], 0.05);
  const under = plate([[-1.06, 0.6], [1.2, 0.58], [1.42, 0.42], [1.47, 0.2], [1.46, -0.42], [1.38, -0.58], [1.08, -0.6], [0.92, -0.45], [-0.1, -0.2], [-0.62, -0.02], [-1.0, 0.02]], [0, 0.11], 0.05).rotateX(Math.PI);
  parts.push(hull, under);
  // Armour on both faces: the knuckle at the bow, a long keel plate, a flank plate.
  for (const outline of [
    [[1.02, -0.42], [1.34, -0.34], [1.4, -0.1], [1.38, 0.42], [1.12, 0.48], [1.0, 0.3]],
    [[-1.0, -0.56], [0.95, -0.54], [0.95, -0.36], [-0.95, -0.36]],
    [[-0.45, -0.28], [0.9, -0.28], [0.9, 0.3], [0.6, 0.28], [-0.4, 0.02]],
  ] as [number, number][][]) {
    parts.push(plate(outline, [0.08, 0.15], 0.025));
    parts.push(plate(outline.map(([x, z]) => [x, -z]), [0.08, 0.15], 0.025).rotateX(Math.PI));
  }
  // Gun barrels astern, and claws at the knuckle.
  for (const [z, x] of [[-0.42, -1.49], [-0.26, -1.49], [-0.1, -1.4]]) parts.push(tube([x, -0.9], [0.055, 0.07], 0, z, 8), tube([-1.15, -1.02], [0.09, 0.09], 0, z, 8));
  parts.push(tube([-0.7, -0.3], [0.05, 0.05], 0, 0.1, 8), block([0.2, 0.16, 0.12], [-0.45, 0, 0.12]));
  parts.push(plate([[0.8, 0.46], [1.06, 0.62], [1.02, 0.72], [0.86, 0.64]], [-0.06, 0.06]));
  for (const i of range(3)) parts.push(...side(block([0.05, 0.03, 0.2], [0.05 + i * 0.22, 0.16, -0.12])));
  return ship(parts.map((g) => g.scale(1, 0.75, 0.92).rotateX((Math.PI * 3) / 4)));
}

/** Nirvana class: a great hooked carapace, split at the bow, with plates hanging under its waist. */
export function dreadnought() {
  const parts: Geo[] = [
    // Rear and fore carapace, the fore one overlapping.
    shell([
      [-1.49, [[0.0, -0.22], [0.12, -0.14], [0.15, 0], [0.12, 0.14], [0.0, 0.22]]],
      [-1.25, [[0.0, -0.34], [0.26, -0.24], [0.35, 0], [0.26, 0.24], [0.0, 0.34]]],
      [-0.9, [[0.08, -0.42], [0.42, -0.28], [0.52, 0], [0.42, 0.28], [0.08, 0.42]]],
      [-0.5, [[0.25, -0.4], [0.55, -0.26], [0.64, 0], [0.55, 0.26], [0.25, 0.4]]],
      [0.0, [[0.35, -0.34], [0.6, -0.24], [0.67, 0], [0.6, 0.24], [0.35, 0.34]]],
    ], 0.12),
    shell([
      [-0.14, [[0.3, -0.36], [0.62, -0.28], [0.75, 0], [0.62, 0.28], [0.3, 0.36]]],
      [0.2, [[-0.05, -0.47], [0.5, -0.36], [0.69, 0], [0.5, 0.36], [-0.05, 0.47]]],
      [0.6, [[-0.25, -0.5], [0.26, -0.4], [0.47, 0], [0.26, 0.4], [-0.25, 0.5]]],
      [0.95, [[-0.42, -0.46], [-0.02, -0.37], [0.17, 0], [-0.02, 0.37], [-0.42, 0.46]]],
      [1.1, [[-0.5, -0.43], [-0.18, -0.34], [0.0, 0], [-0.18, 0.34], [-0.5, 0.43]]],
    ], 0.16),
    pod([[-1.2, 0.12, 0.22, 0.05], [-0.6, 0.2, 0.3, 0.28], [0, 0.24, 0.3, 0.36], [0.5, 0.2, 0.34, 0.1], [0.9, 0.12, 0.28, -0.2]], 10),
    pod([[-0.7, 0.02, 0.08, 0.68], [-0.5, 0.05, 0.13, 0.7], [-0.1, 0.05, 0.14, 0.72], [0.0, 0.02, 0.1, 0.7]], 8),
    tube([-1.23, -0.75], [0.12, 0.12], -0.36, 0, 12),
    block([0.24, 0.4, 0.2], [-0.95, -0.12, 0]),
  ];
  parts.push(
    // The two tusks of the bow.
    ...pair(skin([[1.02, 0.02, -0.5, 0.42], [1.2, -0.13, -0.6, 0.4], [1.36, -0.36, -0.68, 0.33], [1.49, -0.64, -0.72, 0.2]].map(([x, top, low, w]): P3[] => [[x, low, w], [x, (top + low) / 2 + 0.05, w * 0.96], [x, top, 0.05], [x, top - 0.12, 0.025], [x, low, w - 0.12]]))),
    // Hanging plates and struts at the waist.
    ...pair(fin([[-0.72, 0.28], [-0.15, 0.38], [-0.12, -0.2], [-0.18, -0.66], [-0.35, -0.5], [-0.78, -0.12]], [0.36, 0.44])),
    ...pair(fin([[-0.3, 0.3], [-0.08, 0.36], [0.1, -0.3], [0.03, -0.8], [-0.12, -0.8], [-0.1, -0.3]], [0.42, 0.5])),
    ...pair(fin([[0.02, 0.1], [0.24, 0.0], [0.42, -0.7], [0.34, -0.84], [0.2, -0.5]], [0.34, 0.42])),
    ...pair(block([0.8, 0.12, 0.1], [-0.36, -0.02, 0.57], 0.03)), ...pair(block([0.2, 0.1, 0.24], [-0.22, 0.12, 0.45])),
    ...pair(block([0.1, 0.2, 0.06], [0.6, -0.36, 0.34])), ...pair(block([0.1, 0.18, 0.06], [0.82, -0.44, 0.34])),
    // Seams over the fore carapace.
    ...pair(seed(0.4, 0.05, 0.07, [0.86, -0.02, 0.42])),
  );
  return ship(parts, [[-1.23, -0.36, 0]]);
}

/** Void class: six great fins around a spine, crowned with thorns, fungus growing between them. */
export function starbase() {
  const parts: Geo[] = [
    turned([[0.3, -0.6], [0.32, -0.45], [0.14, -0.3], [0.12, 0.2], [0.3, 0.45], [0.22, 0.6], [0.1, 0.76], [0, 0.82]], 12),
  ];
  // One sixth, along +x.
  const blade = skin([[0.05, 0.05, 0.45, -0.6], [0.55, 0.07, 0.4, -0.6], [1.05, 0.05, -0.12, -0.6], [1.49, 0.006, -0.53, -0.57]].map(([r, w, top, low]): P3[] => [[r, low, -w], [r, top - 0.03, -w * 0.5], [r, top, 0], [r, top - 0.03, w * 0.5], [r, low, w]]));
  const spike = skin([[0.05, 0.62, 0.09, 0.12], [0.35, 0.56, 0.08, 0.09], [0.66, 0.42, 0.005, 0.005]].map(([r, y, w, h]): P3[] => [[r, y - h, 0], [r, y, -w], [r, y + h, 0], [r, y, w]]));
  const thorn = skin([[0.05, 0.72, 0.05], [0.16, 0.82, 0.03], [0.22, 0.88, 0.004]].map(([r, y, w]): P3[] => [[r, y - w, 0], [r, y, -w], [r, y + w, 0], [r, y, w]]));
  // A bracket of fungus: a half disc, thin at its edge, with ribs.
  const bracket = (r: number, w: number): Geo[] => {
    const rim = (k: number, y: number): P3[] => [...range(9).map((i): P3 => { const a = -Math.PI / 2 + (i / 8) * Math.PI; return [Math.cos(a) * r * k, y, Math.sin(a) * w * k]; }), [-0.08 * k, y, 0]];
    return [skin([rim(0.7, -0.07), rim(1, 0), rim(0.45, 0.07)]), ...range(5).map((i) => block([r * 0.62, 0.03, 0.018], [r * 0.52, 0.045, 0]).rotateY(-1 + i * 0.5))];
  };
  for (const g of [blade, spike]) parts.push(...around(6, g, Math.PI / 6));
  parts.push(...around(6, thorn));
  for (const g of bracket(0.3, 0.26)) parts.push(...around(6, g.translate(0.3, 0.02, 0)));
  // Two to each fin, near its foot, one growing from each side.
  for (const s of [-1, 1]) for (const g of bracket(0.32, 0.34)) parts.push(...around(6, g.rotateY(-s * 1.2).translate(1.08, s * 0.03 - 0.44, s * 0.05), Math.PI / 6));
  parts.push(drum([-0.6, -0.52], [0.62, 0.55], 0, 0, 12));
  return ship(parts);
}
