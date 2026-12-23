import type { DiceSpec, ShipPart } from './types';

const R19 = 'Rules p. 19 (tile image)';
const R12 = 'Rules p. 12 (tile image)';
const UNV = 'unverified';
const RIFT = 'Rift Cannon rules pamphlet (resources/expansions/Eclipse2_RC_rules_web.pdf)';
/** Photos of the printed tiles (Luminary's part images, resources/reference/luminary/src/assets/ship-parts). */
const TILE = 'Tile photo';
const REMNANTS = 'Remnants for Worlds Afar rules, Extra Discoveries (resources/expansions/Eclipse_2nd_Dawn_-_Remnants_for_Worlds_Afar_rules.pdf)';

type PartInput = Partial<Omit<ShipPart, 'id' | 'name'>> & { id: string; name: string };

function part(p: PartInput): ShipPart {
  return {
    expansion: 'base',
    tech: null,
    dice: [],
    computer: 0,
    shield: 0,
    hull: 0,
    initiative: 0,
    drive: 0,
    energy: 0,
    isDrive: false,
    discovery: false,
    source: UNV,
    ...p,
  };
}

const cannon = (colour: DiceSpec['colour'], count = 1): DiceSpec[] => [{ colour, count, kind: 'cannon' }];
const missile = (colour: DiceSpec['colour'], count: number): DiceSpec[] => [{ colour, count, kind: 'missile' }];

export const PARTS: ShipPart[] = [
  // ---- Weapons ----
  part({ id: 'ion_cannon', name: 'Ion Cannon', dice: cannon('yellow'), energy: -1, source: R19 }),
  part({ id: 'plasma_cannon', name: 'Plasma Cannon', tech: 'Plasma Cannon', dice: cannon('orange'), energy: -2, source: R19 }),
  part({ id: 'soliton_cannon', name: 'Soliton Cannon', tech: 'Soliton Cannon', dice: cannon('blue'), energy: -3, source: R19 }),
  part({ id: 'antimatter_cannon', name: 'Antimatter Cannon', tech: 'Antimatter Cannon', dice: cannon('red'), energy: -4, source: R19 }),
  part({ id: 'plasma_missile', name: 'Plasma Missile', tech: 'Plasma Missile', dice: missile('orange', 2), energy: -1, source: R19 }),
  part({ id: 'rift_cannon', name: 'Rift Cannon', tech: 'Rift Cannon', expansion: 'rift', rift: 1, energy: -2, source: RIFT }),
  part({ id: 'flux_missile', name: 'Flux Missile', tech: 'Flux Missile', dice: missile('yellow', 2), initiative: 1, source: R19 }),

  // ---- Computers ----
  part({ id: 'electron_computer', name: 'Electron Computer', computer: 1, source: R19 }),
  part({ id: 'positron_computer', name: 'Positron Computer', tech: 'Positron Computer', computer: 2, energy: -1, source: R19 }),
  part({ id: 'gluon_computer', name: 'Gluon Computer', tech: 'Gluon Computer', computer: 3, energy: -2, source: R19 }),

  // ---- Shields ----
  part({ id: 'gauss_shield', name: 'Gauss Shield', tech: 'Gauss Shield', shield: 1, source: R19 }),
  part({ id: 'phase_shield', name: 'Phase Shield', tech: 'Phase Shield', shield: 2, energy: -1, source: R19 }),
  part({ id: 'absorption_shield', name: 'Absorption Shield', tech: 'Absorption Shield', shield: 1, energy: 4, source: TILE }),

  // ---- Hulls ----
  part({ id: 'hull', name: 'Hull', hull: 1, source: R19 }),
  part({ id: 'improved_hull', name: 'Improved Hull', tech: 'Improved Hull', hull: 2, source: R19 }),
  part({ id: 'conifold_field', name: 'Conifold Field', tech: 'Conifold Field', hull: 3, energy: -2, source: R19 }),
  part({ id: 'sentient_hull', name: 'Sentient Hull', tech: 'Sentient Hull', hull: 1, computer: 1, source: TILE }),

  // ---- Drives ----
  part({ id: 'nuclear_drive', name: 'Nuclear Drive', drive: 1, initiative: 1, energy: -1, isDrive: true, source: R12 }),
  part({ id: 'fusion_drive', name: 'Fusion Drive', tech: 'Fusion Drive', drive: 2, initiative: 2, energy: -2, isDrive: true, source: 'Rules p. 18, 22 (text)' }),
  part({ id: 'tachyon_drive', name: 'Tachyon Drive', tech: 'Tachyon Drive', drive: 3, initiative: 3, energy: -3, isDrive: true, source: R12 }),
  part({ id: 'transition_drive', name: 'Transition Drive', tech: 'Transition Drive', drive: 3, isDrive: true, source: TILE }),

  // ---- Energy sources ----
  part({ id: 'nuclear_source', name: 'Nuclear Source', energy: 3, source: R12 }),
  part({ id: 'fusion_source', name: 'Fusion Source', tech: 'Fusion Source', energy: 6, source: TILE }),
  part({ id: 'tachyon_source', name: 'Tachyon Source', tech: 'Tachyon Source', energy: 9, source: R12 }),
  part({ id: 'zero_point_source', name: 'Zero-Point Source', tech: 'Zero-Point Source', energy: 12, source: TILE }),

  // ---- Ancient / Discovery ship parts (rules p. 9 lists names; stats from the tile photos) ----
  part({ id: 'ion_disruptor', name: 'Ion Disruptor', discovery: true, dice: cannon('yellow'), initiative: 3, source: TILE }),
  part({ id: 'ion_turret', name: 'Ion Turret', discovery: true, dice: cannon('yellow', 2), source: TILE }),
  part({ id: 'plasma_turret', name: 'Plasma Turret', discovery: true, dice: cannon('orange', 2), energy: -3, source: TILE }),
  part({ id: 'soliton_charger', name: 'Soliton Charger', discovery: true, dice: cannon('blue'), energy: -1, source: TILE }),
  part({ id: 'ion_missile', name: 'Ion Missile', discovery: true, dice: missile('yellow', 3), source: TILE }),
  part({ id: 'antimatter_missile', name: 'Antimatter Missile', discovery: true, dice: missile('red', 1), source: TILE }),
  part({ id: 'soliton_missile', name: 'Soliton Missile', discovery: true, dice: missile('blue', 1), initiative: 1, source: TILE }),
  part({ id: 'axion_computer', name: 'Axion Computer', discovery: true, computer: 2, initiative: 1, source: TILE }),
  part({ id: 'flux_shield', name: 'Flux Shield', discovery: true, shield: 3, initiative: 1, energy: -2, source: TILE }),
  part({ id: 'inversion_shield', name: 'Inversion Shield', discovery: true, shield: 2, energy: 2, source: TILE }),
  part({ id: 'morph_shield', name: 'Morph Shield', discovery: true, shield: 1, initiative: 1, repair: 1, source: REMNANTS }),
  part({ id: 'shard_hull', name: 'Shard Hull', discovery: true, hull: 3, source: TILE }),
  part({ id: 'conformal_drive', name: 'Conformal Drive', discovery: true, drive: 4, initiative: 2, energy: -2, isDrive: true, source: TILE }),
  part({ id: 'nonlinear_drive', name: 'Nonlinear Drive', discovery: true, drive: 2, energy: 2, isDrive: true, source: TILE }),
  // Moves to any neighbouring sector, wormholes or not; in combat only its energy counts.
  part({ id: 'jump_drive', name: 'Jump Drive', discovery: true, drive: 1, jump: true, energy: -2, isDrive: true, source: REMNANTS }),
  part({ id: 'hypergrid_source', name: 'Hypergrid Source', discovery: true, energy: 11, source: TILE }),
  // The Exiles' Orbital comes with its own Ion Turret, which (unlike the discovery tile) uses energy.
  part({ id: 'ion_turret_exile', name: 'Ion Turret', expansion: 'outcasts', dice: cannon('yellow', 2), energy: -1, source: 'Outcasts p. 1 (Exiles Orbital blueprint); tile photo' }),
  part({ id: 'muon_source', name: 'Muon Source', discovery: true, energy: 2, initiative: 1, source: 'Rules p. 9 (tile image; placed outside the grid)' }),
  part({ id: 'rift_conductor', name: 'Rift Conductor', expansion: 'rift', rift: 1, hull: 1, energy: -1, discovery: true, source: RIFT }),
];

export const PART_BY_ID: Record<string, ShipPart> = Object.fromEntries(PARTS.map((p) => [p.id, p]));

export function getPart(id: string): ShipPart {
  const p = PART_BY_ID[id];
  if (!p) throw new Error(`Unknown ship part: ${id}`);
  return p;
}

/** The parts that may be placed outside the grid, at most one per ship. */
export const OUTSIDE_PARTS = ['muon_source'];
