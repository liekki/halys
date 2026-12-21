// How parts look on the board, and the order the picker offers them in.
import { DIE_DAMAGE, type DieColour } from '../../combat/types';
import { PARTS, PART_BY_ID } from '../../data/parts';
import type { BlueprintTemplate, ShipPart } from '../../data/types';
import type { Expansions } from '../../state/battle';

export const DIE_HEX: Record<DieColour, string> = { yellow: '#f3c316', orange: '#f08a1c', blue: '#3b86d6', red: '#d6382f' };
/** Rift dice are pink; their faces carry no fixed damage (shown as 0). */
export const RIFT_HEX = '#e0559f';

/** Rare technologies that give ship parts (Rules p. 11; one tile of each in the game). */
const RARE = new Set(['absorption_shield', 'conifold_field', 'sentient_hull', 'soliton_cannon', 'transition_drive', 'flux_missile', 'zero_point_source', 'rift_cannon']);

export type PartKind = 'base' | 'rare' | 'disc';
export const kindOf = (p: ShipPart): PartKind => (p.discovery ? 'disc' : RARE.has(p.id) ? 'rare' : 'base');

/** An energy source: makes energy and nothing else (initiative aside). */
export const isSource = (p: ShipPart) => p.energy > 0 && !p.dice.length && !p.rift && !p.computer && !p.shield && !p.hull && !p.isDrive;

export type Family = 'weapon' | 'missile' | 'computer' | 'shield' | 'hull' | 'drive' | 'source';
export const FAMILIES: Family[] = ['weapon', 'missile', 'computer', 'shield', 'hull', 'drive', 'source'];
export function familyOf(p: ShipPart): Family {
  if (p.dice.some((d) => d.kind === 'missile')) return 'missile';
  if (p.dice.length || p.rift) return 'weapon';
  if (p.hull) return 'hull';
  if (p.computer) return 'computer';
  if (p.shield) return 'shield';
  if (p.isDrive) return 'drive';
  return 'source';
}

/** Parts that never come from the supply: Muon Source (outside the grid), the Exiles' own turret. */
const BOARD_ONLY = new Set(['muon_source', 'ion_turret_exile']);

const KIND_ORDER: Record<PartKind, number> = { base: 0, rare: 1, disc: 2 };

/**
 * Parts the picker offers for a grid slot, in order: the replaced part's family first, then the fixed
 * family order; within a family base parts, then rare techs, then discoveries. Drives are left out on
 * ships that can't take them, board-only parts (BOARD_ONLY) always, and parts from disabled
 * expansions.
 */
export function pickerOrder(template: BlueprintTemplate, current: string | null, expansions: Expansions): string[] {
  const first = current ? familyOf(PART_BY_ID[current]) : null;
  const rank = (p: ShipPart) => {
    const f = familyOf(p);
    return f === first ? -1 : FAMILIES.indexOf(f);
  };
  return PARTS.map((p, i) => [p, i] as const)
    .filter(([p]) => !BOARD_ONLY.has(p.id) && !(p.isDrive && !template.allowsDrives) && (p.expansion === 'base' || expansions[p.expansion] !== false))
    .sort(([a, i], [b, j]) => rank(a) - rank(b) || KIND_ORDER[kindOf(a)] - KIND_ORDER[kindOf(b)] || i - j)
    .map(([p]) => p.id);
}

/** Parts that may go outside the grid. */
export const OUTSIDE_PARTS = ['muon_source'];

export interface DiceView {
  color: string;
  dmg: number;
  n: number;
  missile: boolean;
}
export const diceOf = (p: ShipPart): DiceView | null => {
  if (p.rift) return { color: RIFT_HEX, dmg: 0, n: p.rift, missile: false };
  const d = p.dice[0];
  return d ? { color: DIE_HEX[d.colour], dmg: DIE_DAMAGE[d.colour], n: d.count, missile: d.kind === 'missile' } : null;
};
