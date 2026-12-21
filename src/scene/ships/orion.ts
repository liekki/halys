// The Orion Hegemony's ships: heavy flat-sided slabs. Modelled by eye after the miniatures.
import * as THREE from 'three';
import { block, hull, pair, plate, ship, skin, type Geo, type P2, type P3 } from './kit';

const range = (n: number) => Array.from({ length: n }, (_, i) => i);

/** Contact class: a wide wedge with swept side wings, a slatted front and two engine housings. */
export function interceptor() {
  const parts: Geo[] = [
    // Centre body, sloping down to the bow.
    hull([
      { x: -0.72, w: [0.6, 0.52], y: [-0.28, 0.24], cut: 0.05 },
      { x: -0.3, w: [0.68, 0.6], y: [-0.32, 0.3], cut: 0.05 },
      { x: 0.4, w: [0.7, 0.6], y: [-0.32, 0.28], cut: 0.03 },
      { x: 0.8, w: [0.66, 0.56], y: [-0.3, 0.17], cut: 0.02 },
    ]),
    // Broad stern the engine housings sit on, its corners cut off.
    plate([[-0.86, -0.3], [-0.76, -0.72], [-0.6, -0.8], [-0.3, -0.8], [-0.3, 0.8], [-0.6, 0.8], [-0.76, 0.72], [-0.86, 0.3]], [-0.28, 0.22], 0.03),
    // Stern plate and the blunt nose between the front grilles.
    block([0.1, 0.36, 0.5], [-0.86, -0.03, 0]),
    hull([
      { x: 0.7, w: [0.3, 0.24], y: [-0.22, 0.17] },
      { x: 0.88, w: [0.24, 0.2], y: [-0.16, 0.06] },
    ]),
    // Raised spine and hatch.
    plate([[-0.62, -0.24], [0.1, -0.3], [0.5, -0.2], [0.5, 0.2], [0.1, 0.3], [-0.62, 0.24]], [0.2, 0.34], 0.04),
    block([0.26, 0.05, 0.3], [-0.38, 0.35, 0], 0.02),
  ];
  // Wing: thick at the root, thin and lower at the squared tip, its front edge swept back.
  parts.push(
    ...pair(
      skin([
        [[-0.34, -0.3, 0.5], [0.82, -0.3, 0.5], [0.8, 0.15, 0.5], [0.4, 0.27, 0.5], [-0.34, 0.29, 0.5]],
        [[-0.34, -0.29, 0.72], [0.8, -0.29, 0.72], [0.78, 0.1, 0.72], [0.38, 0.24, 0.72], [-0.34, 0.27, 0.72]],
        [[-0.34, -0.24, 1.2], [0.17, -0.24, 1.2], [0.17, -0.1, 1.2], [0.1, -0.02, 1.2], [-0.34, 0.0, 1.2]],
      ]),
    ),
  );
  // Rounded engine housings beside the stern.
  parts.push(
    ...pair(
      hull([
        { x: -0.8, w: [0.13, 0.11], y: [-0.12, 0.14], cut: 0.06 },
        { x: -0.72, w: [0.17, 0.15], y: [-0.2, 0.26], cut: 0.08 },
        { x: -0.36, w: [0.17, 0.15], y: [-0.2, 0.32], cut: 0.08 },
        { x: -0.24, w: [0.12, 0.1], y: [-0.14, 0.26], cut: 0.05 },
      ]).translate(0, 0.03, 0.6),
    ),
  );
  // Slats across the front, and vents on the shoulders.
  for (const i of range(5)) parts.push(...pair(block([0.05, 0.035, 0.3], [0.81, -0.22 + i * 0.075, 0.5])));
  for (const i of range(3)) parts.push(...pair(block([0.26 - i * 0.03, 0.05, 0.035], [0.44, 0.24 - i * 0.022, 0.46 + i * 0.075])));
  return ship(parts);
}

/** Control class: a long narrow bar with ribbed sides, rising to a tall stern. */
export function cruiser() {
  const parts: Geo[] = [
    hull([
      { x: -1.2, w: [0.29, 0.29], y: [-0.3, 0.28] },
      { x: -0.76, w: [0.29, 0.28], y: [-0.3, 0.28] },
      { x: -0.26, w: [0.24, 0.23], y: [-0.3, 0.17] },
      { x: 1.08, w: [0.23, 0.22], y: [-0.3, 0.16] },
      { x: 1.2, w: [0.11, 0.1], y: [-0.2, 0.05] },
    ]),
    // Bridge block across the stern, in two steps.
    block([0.2, 0.1, 0.56], [-1.08, 0.32, 0]),
    block([0.17, 0.08, 0.48], [-1.08, 0.4, 0], 0.02),
    block([0.36, 0.04, 0.34], [-0.72, 0.28, 0], 0.02),
    // A low ridge down the back.
    block([1.2, 0.035, 0.24], [0.42, 0.17, 0], 0.01),
    // Engine recess frame.
    block([0.06, 0.36, 0.4], [-1.21, -0.04, 0]),
  ];
  parts.push(...pair(block([0.34, 0.36, 0.03], [-0.94, -0.03, 0.295])));
  for (const i of range(9)) {
    const x = -0.16 + i * 0.14;
    parts.push(...pair(block([0.1, 0.11, 0.05], [x, 0.03, 0.235])));
    parts.push(...pair(block([0.1, 0.04, 0.05], [x, -0.1, 0.235])));
    if (i < 8 && i % 2 === 0) parts.push(...pair(block([0.18, 0.07, 0.04], [x + 0.03, -0.21, 0.235])));
  }
  return ship(parts);
}

/** Dominate class: a massive brick, three gun housings a side by the bow, a hatch amidships. */
export function dreadnought() {
  const parts: Geo[] = [
    hull([
      { x: -1.14, w: [0.44, 0.44], y: [-0.44, 0.4], cut: 0.04 },
      { x: -0.3, w: [0.46, 0.46], y: [-0.44, 0.42], cut: 0.04 },
      { x: 1.08, w: [0.46, 0.46], y: [-0.44, 0.38], cut: 0.04 },
    ]),
    // The wider middle.
    hull([
      { x: -0.3, w: [0.5, 0.5], y: [-0.46, 0.44], cut: 0.05 },
      { x: 0.33, w: [0.5, 0.5], y: [-0.46, 0.44], cut: 0.05 },
    ]),
    // Bow: a frame of four beams around a recessed face.
    block([0.16, 0.2, 0.86], [1.12, 0.27, 0]),
    block([0.16, 0.24, 0.86], [1.12, -0.31, 0]),
    ...pair(block([0.14, 0.5, 0.12], [1.11, 0, 0.37])),
    // Stepped top: stern deck, bridge, forward hatch.
    block([0.74, 0.07, 0.6], [-0.74, 0.43, 0], 0.02),
    block([0.24, 0.14, 0.4], [-0.5, 0.5, 0], 0.02),
    block([0.4, 0.05, 0.44], [0.72, 0.4, 0], 0.02),
    block([0.26, 0.05, 0.3], [0.72, 0.43, 0], 0.02),
  ];
  // Ribs over the stern deck and down its sides.
  for (const i of range(3)) {
    const x = -1.0 + i * 0.25;
    parts.push(...pair(block([0.14, 0.09, 0.16], [x, 0.42, 0.37], 0.015)));
    parts.push(...pair(block([0.13, 0.26, 0.07], [x, -0.29, 0.45])));
    parts.push(...pair(block([0.13, 0.16, 0.05], [x, 0.24, 0.45])));
  }
  // Gun housings: slabs leaning out towards the top, each capped by a step.
  for (const i of range(3)) {
    const x = 0.5 + i * 0.25;
    const side = (at: number): P3[] => [[at, -0.3, 0.42], [at, -0.3, 0.48], [at, 0.12, 0.6], [at, 0.24, 0.58], [at, 0.24, 0.42]];
    parts.push(...pair(skin([side(x - 0.095), side(x + 0.095)])));
    parts.push(...pair(block([0.13, 0.05, 0.1], [x, 0.26, 0.5])));
  }
  // Octagonal hatches amidships.
  const hatch = (r: number, z: number): P3[] => range(8).map((i) => [Math.cos(((i + 0.5) * Math.PI) / 4) * r, 0.02 + Math.sin(((i + 0.5) * Math.PI) / 4) * r, z]);
  parts.push(...pair(skin([hatch(0.17, 0.48), hatch(0.17, 0.52), hatch(0.13, 0.55)])));
  // Engines.
  for (const y of [-0.18, 0.16]) parts.push(...pair(new THREE.CylinderGeometry(0.13, 0.16, 0.12, 14).rotateZ(Math.PI / 2).translate(-1.18, y, 0.21).toNonIndexed()));
  return ship(parts);
}

/** Protect class: a cube with a sunken dome in every face and grooves running to the corners. */
export function starbase() {
  const DEEP = 0.8, PIT = 0.62, GAP = 0.05;
  // A quarter of a face: from the pit's rim out to the edge, a groove's width short of the diagonals,
  // with a notch in the middle of the edge. At the bottom the grooves close and the pit is narrower, so
  // their sides slope and show from straight above.
  const outline = (edge: number, pit: number, gap: number): P2[] => {
    const rim = range(9).map((i): P2 => {
      const a = Math.PI / 4 - (i / 8) * (Math.PI / 2), k = 1 - gap / pit / (Math.PI / 4);
      return [Math.cos(a * k) * pit, Math.sin(a * k) * pit];
    });
    const c = edge - gap * 1.4;
    return [...rim, [edge, -c], [edge, -0.13], [edge - 0.07, -0.13], [edge - 0.07, 0.13], [edge, 0.13], [edge, c]];
  };
  const quarter = skin([outline(DEEP, PIT * 0.92, 0.005).map(([x, z]): P3 => [x, DEEP, z]), outline(1, PIT, GAP).map(([x, z]): P3 => [x, 1, z])]);
  const face: Geo[] = range(4).map((i) => quarter.clone().rotateY((i * Math.PI) / 2));
  // The dome fills the pit up to just under the face.
  face.push(new THREE.SphereGeometry(1, 28, 7, 0, Math.PI * 2, 0, Math.PI / 2).scale(PIT * 0.88, 0.17, PIT * 0.88).translate(0, DEEP, 0));
  const parts: Geo[] = [block([DEEP * 2, DEEP * 2, DEEP * 2], [0, 0, 0])];
  for (const turn of [[0, 0], [Math.PI, 0], [Math.PI / 2, 0], [-Math.PI / 2, 0], [0, Math.PI / 2], [0, -Math.PI / 2]])
    for (const g of face) parts.push(g.clone().rotateX(turn[0]).rotateZ(turn[1]));
  return ship(parts);
}
