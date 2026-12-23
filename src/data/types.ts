import type { DieColour } from '../combat/types';

export type Expansion = 'base' | 'outcasts' | 'seekers' | 'rift';

export interface DiceSpec {
  colour: DieColour;
  count: number;
  kind: 'cannon' | 'missile';
}

export interface ShipPart {
  id: string;
  name: string;
  expansion: Expansion;
  /** Tech that unlocks it (informational only; the tool does not track research). */
  tech: string | null;
  dice: DiceSpec[];
  /** Rift dice (Rift Cannon expansion): pink, ignore computers and shields, can hurt the shooter. */
  rift?: number;
  computer: number;
  /** Positive number: Gauss Shield = 1 (the tile prints "-1"). */
  shield: number;
  hull: number;
  /** Damage the ship removes after each engagement round. */
  repair?: number;
  initiative: number;
  drive: number;
  /** + produced, - consumed. */
  energy: number;
  isDrive: boolean;
  /** Moves without wormholes: drawn as a ring of sectors instead of a number. */
  jump?: boolean;
  discovery: boolean;
  /** Where the numbers come from: a document + page, a tile image or a board scan. "unverified" if not given, which the tests reject. */
  source: string;
}

export type ShipType = 'interceptor' | 'cruiser' | 'dreadnought' | 'starbase' | 'orbital';

export const SHIP_TYPE_NAMES: Record<ShipType, string> = {
  interceptor: 'Interceptor',
  cruiser: 'Cruiser',
  dreadnought: 'Dreadnought',
  starbase: 'Starbase',
  orbital: 'Orbital',
};

/** Targeting rank for neutral ships ("largest to smallest"). The Starbase's place is our reading. */
export const SHIP_SIZE: Record<ShipType, number> = {
  dreadnought: 5,
  cruiser: 4,
  starbase: 3,
  interceptor: 2,
  orbital: 1,
};

export interface BlueprintTemplate {
  species: string;
  shipType: ShipType;
  /** Pre-printed part ids per slot; null = empty slot. */
  slots: (string | null)[];
  /** Parts printed outside the grid; cannot be replaced. */
  extras: string[];
  /** Built-in values printed on the blueprint (initiative bonus, extra energy/computer/hull). */
  base: { initiative: number; computer?: number; energy?: number; hull?: number };
  allowsDrives: boolean;
  requiresDrive: boolean;
  source: string;
}

export interface Species {
  id: string;
  name: string;
  expansion: Expansion;
  /** Short note on combat-relevant species rules shown in the UI. */
  note?: string;
  source: string;
}

export interface Blueprint {
  id: string;
  name: string;
  species: string;
  shipType: ShipType;
  slots: (string | null)[];
  /** Parts the player placed outside the grid (e.g. Muon Source). */
  outside: string[];
}
