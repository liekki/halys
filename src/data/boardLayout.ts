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

export interface BoardShape {
  /** Class name printed on the board; absent where there is none (Orbital). */
  cls?: string;
  /** Material cost printed on the board. */
  cost?: number;
  cols: BoardColumn[];
  /** Columns [first x, width] with an indent under them in the outline. */
  notch?: [number, number];
  /** True where the layout is not taken from a board scan. */
  unverified?: boolean;
}

export const BOARD: Record<ShipType, BoardShape> = {
  interceptor: {
    cls: 'Gladius',
    cost: 3,
    cols: [
      { x: 0, y: 0.8, nodes: ['nuclear_source'] },
      { x: 1, y: 0, nodes: ['ion_cannon', 'nuclear_drive'] },
      { x: 2, y: 0.8, nodes: [null] },
    ],
  },
  cruiser: {
    cls: 'Pilum',
    cost: 5,
    notch: [1, 1],
    cols: [
      { x: 0, y: 0.41, nodes: ['electron_computer', 'nuclear_source'] },
      { x: 1, y: 0, nodes: ['ion_cannon', 'hull'] },
      { x: 2, y: 0.41, nodes: [null, 'nuclear_drive'] },
    ],
  },
  dreadnought: {
    cls: 'Ballista',
    cost: 8,
    notch: [1, 2],
    cols: [
      { x: 0, y: 0.41, nodes: ['electron_computer', 'nuclear_source'] },
      { x: 1, y: 0, nodes: ['ion_cannon', 'hull'] },
      { x: 2, y: 0, nodes: ['ion_cannon', 'hull'] },
      { x: 3, y: 0.41, nodes: [null, 'nuclear_drive'] },
    ],
  },
  starbase: {
    cls: 'Scutum',
    cost: 3,
    cols: [
      { x: 0, y: 0, nodes: ['electron_computer', 'hull'] },
      { x: 1, y: 0.5, nodes: [null] },
      { x: 2, y: 0, nodes: ['ion_cannon', 'hull'] },
    ],
  },
  // Exiles Orbital (Outcasts rules p. 1): a diagonal of three slots, hull at the bottom left.
  orbital: {
    cols: [
      { x: 0, y: 1, nodes: ['hull'] },
      { x: 1, y: 0.5, nodes: ['ion_turret_exile'] },
      { x: 2, y: 0, nodes: ['electron_computer'] },
    ],
  },
};

export interface LaidColumn {
  x: number;
  y: number;
  /** Nodes that exist for this template: offset from the column top, and the template slot index. */
  nodes: { dy: number; slot: number }[];
}

/**
 * Lays a template's slots onto the board: each board node takes the first unused template slot whose
 * printed part matches the node's; slots left over then fill the unmatched nodes in order (the Exiles'
 * extra Electron Computer sits where other boards have an empty slot). Nodes still unfilled (Planta's
 * removed slot) are left out, and a column left with no nodes disappears.
 */
export function layoutFor(template: BlueprintTemplate): LaidColumn[] {
  const used = new Set<number>();
  const cols = BOARD[template.shipType].cols.map((col) =>
    col.nodes.map((printed) => {
      const slot = template.slots.findIndex((p, i) => !used.has(i) && p === printed);
      if (slot >= 0) used.add(slot);
      return slot;
    }),
  );
  const left = template.slots.map((_, i) => i).filter((i) => !used.has(i));
  for (const col of cols) col.forEach((slot, dy) => slot < 0 && left.length && (col[dy] = left.shift()!));
  return BOARD[template.shipType].cols
    .map((col, c) => ({ x: col.x, y: col.y, nodes: cols[c].flatMap((slot, dy) => (slot < 0 ? [] : [{ dy, slot }])) }))
    .filter((col) => col.nodes.length);
}

export function layoutOf(species: string, shipType: ShipType): LaidColumn[] {
  const t = templateFor(species, shipType);
  return t ? layoutFor(t) : [];
}
