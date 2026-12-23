// Whether a photographed blueprint can be the chosen species'. The strip above it tells
// best (strip.ts). When it can't be read, four things may: the built-in energy
// badge or shield, the number of initiative arrows, and slots that look empty where the species has a printed part
// (never empty, since the part shows when no tile covers it), unless a reflection hides them.
import { templateFor } from '../data/blueprints';
import type { ShipType } from '../data/types';
import type { Marks } from './marks';
import type { SlotReading } from './recognise';

/**
 * `others`: the species of `available` that fit what was seen, when the chosen one doesn't. Slots that
 * look empty where no fitting species has an empty slot were only hard to read: they get their best
 * part, to be checked.
 */
export function checkSpecies(readings: SlotReading[], marks: Marks, species: string, shipType: ShipType, available: string[]): { readings: SlotReading[]; others: string[] } {
  const chosen = templateFor(species, shipType)!, empty = readings.filter((r) => r.part === null && !r.hidden).map((r) => r.slot);
  // The marks' places are known for the usual slots only, which Planta and the Orbital don't have.
  const usual = templateFor('terran', shipType)?.slots.length === chosen.slots.length;
  const fits = (id: string, slots: number[]) => {
    const t = templateFor(id, shipType);
    if (marks.named && t && templateFor(marks.named, shipType)?.slots.length === chosen.slots.length) return id === marks.named;
    if (!t || t.slots.length !== chosen.slots.length || slots.some((s) => t.slots[s] !== null)) return false;
    if (usual && marks.shield) return t.extras.includes('gauss_shield'); // sure enough by itself
    return !usual || ((marks.energy === null || marks.energy === !!t.base.energy) && (marks.initiative === null || marks.initiative === t.base.initiative));
  };
  const others = (slots: number[]) => (fits(species, slots) ? [] : available.filter((id) => id !== species && fits(id, slots)));
  const byAll = others(empty);
  if (byAll.length) return { readings: readings.map((r) => (r.part === null && chosen.slots[r.slot] !== null ? { ...r, sure: false } : r)), others: byAll };
  return { readings: readings.map((r) => (r.part === null && chosen.slots[r.slot] !== null ? { ...r, part: r.runnerUp, runnerUp: null, sure: false } : r)), others: others([]) };
}
