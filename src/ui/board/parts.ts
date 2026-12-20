// How parts look on the board, and the order the picker offers them in.
import { DIE_DAMAGE, type DieColour } from '../../combat/types';
import { PARTS, PART_BY_ID } from '../../data/parts';
import type { BlueprintTemplate, ShipPart } from '../../data/types';
import type { Expansions } from '../../state/battle';

export const DIE_HEX: Record<DieColour, string> = { yellow: '#f3c316', orange: '#f08a1c', blue: '#3b86d6', red: '#d6382f' };

/** Rare technologies (one tile of each in the game). */
const RARE = new Set(['absorption_shield', 'conifold_field', 'sentient_hull', 'transition_drive', 'zero_point_source']);

export type PartKind = 'base' | 'rare' | 'disc';
export const kindOf = (p: ShipPart): PartKind => (p.discovery ? 'disc' : RARE.has(p.id) ? 'rare' : 'base');

/** An energy source: makes energy and nothing else (initiative aside). */
export const isSource = (p: ShipPart) => p.energy > 0 && !p.dice.length && !p.computer && !p.shield && !p.hull && !p.isDrive;

export type Family = 'weapon' | 'missile' | 'computer' | 'shield' | 'hull' | 'drive' | 'source';
export const FAMILIES: Family[] = ['weapon', 'missile', 'computer', 'shield', 'hull', 'drive', 'source'];
export function familyOf(p: ShipPart): Family {
  if (p.dice.some((d) => d.kind === 'missile')) return 'missile';
  if (p.dice.length) return 'weapon';
  if (p.hull) return 'hull';
  if (p.computer) return 'computer';
  if (p.shield) return 'shield';
  if (p.isDrive) return 'drive';
  return 'source';
}

const KIND_ORDER: Record<PartKind, number> = { base: 0, rare: 1, disc: 2 };

/**
 * Parts the picker offers for a grid slot, in order: the replaced part's family first, then the fixed
 * family order; within a family base parts, then rare techs, then discoveries. Drives are left out on
 * ships that can't take them, Muon Source (outside the grid only) always, and parts from disabled
 * expansions.
 */
export function pickerOrder(template: BlueprintTemplate, current: string | null, expansions: Expansions): string[] {
  const first = current ? familyOf(PART_BY_ID[current]) : null;
  const rank = (p: ShipPart) => {
    const f = familyOf(p);
    return f === first ? -1 : FAMILIES.indexOf(f);
  };
  return PARTS.map((p, i) => [p, i] as const)
    .filter(([p]) => p.id !== 'muon_source' && !(p.isDrive && !template.allowsDrives) && (p.expansion === 'base' || expansions[p.expansion]))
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
  const d = p.dice[0];
  return d ? { color: DIE_HEX[d.colour], dmg: DIE_DAMAGE[d.colour], n: d.count, missile: d.kind === 'missile' } : null;
};
