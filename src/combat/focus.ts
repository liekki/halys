// The rule that makes battles too big for exact odds solvable: a player's shots leave at most so many damaged ships
// in each enemy group. See docs/specs/2026-12-24-focus-fire-design.md.
import type { Battle } from './types';

export interface FocusRule {
  /** The most damaged ships a group may be left with; without it, any number. */
  maxDamaged?: number;
  /** Limit only this side's shots. Its odds then come out no better than with optimal play. */
  onlySide?: 'attacker' | 'defender';
}

/** How many damaged ships each group of a side may have. Neutral ships aim by the rulebook, so what they shoot at isn't limited. */
export const damagedLimits = (battle: Battle, { maxDamaged = Infinity, onlySide }: FocusRule): [number, number] => [
  battle.defender.isNeutral || onlySide === 'attacker' ? Infinity : maxDamaged,
  battle.attacker.isNeutral || onlySide === 'defender' ? Infinity : maxDamaged,
];

/** Multisets of up to `count` ships from `numDamages` damage values (0 among them), at most `maxDamaged` of them damaged. */
export function limitedMultisetCount(count: number, numDamages: number, maxDamaged: number): number {
  let total = 0;
  let ways = 1; // multisets of `damaged` ships from the values above 0
  for (let damaged = 0; damaged <= Math.min(count, maxDamaged); damaged++) {
    total += ways * (count - damaged + 1);
    ways = (ways * (numDamages - 1 + damaged)) / (damaged + 1);
  }
  return Math.round(total);
}
