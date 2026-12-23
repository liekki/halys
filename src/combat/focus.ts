// The rule that makes battles too big for exact odds solvable: a player's shots leave at most so many damaged ships
// in each enemy group. See docs/specs/2026-12-24-focus-fire-design.md.
import { TooLargeError, type Battle } from './types';

export interface FocusRule {
  /** The most damaged ships a group may be left with; without it, any number. */
  maxDamaged?: number;
  /** Limit only this side's shots. Its odds then come out no better than with optimal play. */
  onlySide?: 'attacker' | 'defender';
  /** In battles with Rift weapons: gives up with a TooLargeError after this much work (see Work). */
  workLimit?: number;
}

/**
 * Counts what a solve does and stops it when that gets too much. The time a battle with Rift weapons takes can't be told
 * from its size, and a clock would give other odds on other devices. A unit takes about a nanosecond on an M1 Pro.
 */
export class Work {
  done = 0;
  private limit: number;
  constructor(limit: number) {
    this.limit = limit;
  }
  add(units: number) {
    this.done += units;
    if (this.done > this.limit) throw new TooLargeError(this.limit);
  }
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
