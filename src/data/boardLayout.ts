// Blueprint geometry as printed on the player board, in slot units (one slot = 1×1), and how each
// node maps onto a species template's flat slot list.
import { templateFor } from './blueprints';
import type { BlueprintTemplate, ShipType } from './types';

export interface BoardColumn {
  x: number;
  /** Top of the column. */
  y: number;
  /** The part printed in each node on the standard board, top to bottom (null = empty node). */
  nodes: (string | null)[];
}

/** Where the plate with what is built in goes: under the column at `x`, or under `w` columns from there, or above it. */
export interface PlatePlace {
  x: number;
  w?: number;
  above?: boolean;
}

export interface BoardShape {
  cols: BoardColumn[];
  plate: PlatePlace;
}

export const BOARD: Record<ShipType, BoardShape> = {
  interceptor: {
    plate: { x: 0, above: true },
    cols: [
      { x: 0, y: 0.8, nodes: ['nuclear_source'] },
      { x: 1, y: 0, nodes: ['ion_cannon', 'nuclear_drive'] },
      { x: 2, y: 0.8, nodes: [null] },
    ],
  },
  cruiser: {
    plate: { x: 1 },
    cols: [
      { x: 0, y: 0.41, nodes: ['electron_computer', 'nuclear_source'] },
      { x: 1, y: 0, nodes: ['ion_cannon', 'hull'] },
      { x: 2, y: 0.41, nodes: [null, 'nuclear_drive'] },
    ],
  },
  dreadnought: {
    plate: { x: 1, w: 2 },
    cols: [
      { x: 0, y: 0.41, nodes: ['electron_computer', 'nuclear_source'] },
      { x: 1, y: 0, nodes: ['ion_cannon', 'hull'] },
      { x: 2, y: 0, nodes: ['ion_cannon', 'hull'] },
      { x: 3, y: 0.41, nodes: [null, 'nuclear_drive'] },
    ],
  },
  starbase: {
    plate: { x: 1 },
    cols: [
      { x: 0, y: 0, nodes: ['electron_computer', 'hull'] },
      { x: 1, y: 0.5, nodes: [null] },
      { x: 2, y: 0, nodes: ['ion_cannon', 'hull'] },
    ],
  },
  // Exiles Orbital (Outcasts rules p. 1): a diagonal of three slots, hull at the bottom left.
  orbital: {
    plate: { x: 0, above: true },
    cols: [
      { x: 0, y: 1, nodes: ['hull'] },
      { x: 1, y: 0.5, nodes: ['ion_turret_exile'] },
      { x: 2, y: 0, nodes: ['electron_computer'] },
    ],
  },
};

/** Boards laid out otherwise than the standard one (photos of the boards). */
const OWN: Record<string, Partial<Record<ShipType, BoardShape>>> = {
  planta: {
    interceptor: { plate: { x: 1 }, cols: [{ x: 0, y: 0.8, nodes: ['nuclear_source'] }, { x: 1, y: 0, nodes: ['ion_cannon'] }, { x: 2, y: 0.8, nodes: ['nuclear_drive'] }] },
    cruiser: { plate: { x: 0 }, cols: [{ x: 0, y: 0.41, nodes: ['nuclear_source'] }, { x: 1, y: 0, nodes: ['ion_cannon', 'hull'] }, { x: 2, y: 0.41, nodes: [null, 'nuclear_drive'] }] },
    dreadnought: {
      plate: { x: 0 },
      cols: [{ x: 0, y: 0.41, nodes: ['nuclear_source'] }, { x: 1, y: 0, nodes: ['ion_cannon', 'hull'] }, { x: 2, y: 0, nodes: ['ion_cannon', 'hull'] }, { x: 3, y: 0.41, nodes: [null, 'nuclear_drive'] }],
    },
    starbase: { plate: { x: 0 }, cols: [{ x: 0, y: 0, nodes: ['electron_computer'] }, { x: 1, y: 0.5, nodes: ['ion_cannon'] }, { x: 2, y: 0, nodes: ['hull', 'hull'] }] },
  },
  orion: { starbase: { plate: { x: 1 }, cols: [{ x: 0, y: 0, nodes: ['electron_computer', 'hull'] }, { x: 1, y: 0.5, nodes: ['ion_cannon'] }, { x: 2, y: 0, nodes: ['gauss_shield', 'hull'] }] } },
};
export const shapeOf = (species: string, shipType: ShipType): BoardShape => OWN[species]?.[shipType] ?? BOARD[shipType];

export interface ShipLabel {
  /** Class name printed on the board; absent for the Terrans, whose six factions each have their own. */
  cls?: string;
  /** Material cost printed on the board. */
  cost: number;
}

const STANDARD_COST: Partial<Record<ShipType, number>> = { interceptor: 3, cruiser: 5, dreadnought: 8, starbase: 3 };

/** Class names, and the costs that differ from the standard ones, as printed on each species board (scans). */
const PRINTED: Record<string, { cls: Partial<Record<ShipType, string>>; cost?: Partial<Record<ShipType, number>> }> = {
  eridani: { cls: { interceptor: 'Gladius', cruiser: 'Pilum', dreadnought: 'Ballista', starbase: 'Scutum' } },
  hydran: { cls: { interceptor: 'Advance', cruiser: 'Discovery', dreadnought: 'Achievement', starbase: 'Knowledge' } },
  planta: { cls: { interceptor: 'Seed', cruiser: 'Leaf', dreadnought: 'Branch', starbase: 'Root' } },
  draco: { cls: { interceptor: 'Wight', cruiser: 'Banshee', dreadnought: 'Wraith', starbase: 'Revenant' } },
  mechanema: {
    cls: { interceptor: 'Gamma', cruiser: 'Beta', dreadnought: 'Alpha', starbase: 'Delta' },
    cost: { interceptor: 2, cruiser: 4, dreadnought: 7, starbase: 2 },
  },
  orion: { cls: { interceptor: 'Contact', cruiser: 'Control', dreadnought: 'Dominate', starbase: 'Protect' } },
  exiles: { cls: { interceptor: 'Bronze', cruiser: 'Silver', dreadnought: 'Gold', orbital: 'Steel' }, cost: { orbital: 5 } },
  rho_indi: { cls: { interceptor: 'Privateer', cruiser: 'Corsair', starbase: 'Marauder' }, cost: { interceptor: 4, cruiser: 6, starbase: 4 } },
  magellan: { cls: { interceptor: 'Mercury', cruiser: 'Xenon', dreadnought: 'Krypton', starbase: 'Rhodium' } },
  lyra: { cls: { interceptor: 'Satori', cruiser: 'Bodhi', dreadnought: 'Nirvana', starbase: 'Void' } },
};

/** The class name and cost a species board prints for a ship; undefined if the species has no such ship. */
export function labelOf(species: string, shipType: ShipType): ShipLabel | undefined {
  const cost = PRINTED[species]?.cost?.[shipType] ?? STANDARD_COST[shipType];
  if (cost === undefined || !templateFor(species, shipType)) return undefined;
  return { cls: PRINTED[species]?.cls[shipType], cost };
}

export interface LaidColumn {
  x: number;
  y: number;
  /** Nodes that exist for this template: offset from the column top, and the template slot index. */
  nodes: { dy: number; slot: number }[];
}

/**
 * Lays a template's slots onto the board: each board node takes the first unused template slot whose
 * printed part matches the node's; slots left over then fill the unmatched nodes in order (the Exiles'
 * extra Electron Computer sits where other boards have an empty slot).
 */
export function layoutFor(template: BlueprintTemplate): LaidColumn[] {
  const used = new Set<number>(), shape = shapeOf(template.species, template.shipType);
  const cols = shape.cols.map((col) =>
    col.nodes.map((printed) => {
      const slot = template.slots.findIndex((p, i) => !used.has(i) && p === printed);
      if (slot >= 0) used.add(slot);
      return slot;
    }),
  );
  const left = template.slots.map((_, i) => i).filter((i) => !used.has(i));
  for (const col of cols) col.forEach((slot, dy) => slot < 0 && left.length && (col[dy] = left.shift()!));
  return shape.cols
    .map((col, c) => ({ x: col.x, y: col.y, nodes: cols[c].flatMap((slot, dy) => (slot < 0 ? [] : [{ dy, slot }])) }))
    .filter((col) => col.nodes.length);
}

export function layoutOf(species: string, shipType: ShipType): LaidColumn[] {
  const t = templateFor(species, shipType);
  return t ? layoutFor(t) : [];
}
