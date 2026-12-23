// When the live picture's readings are trusted, and how they help the photo's.
import { describe, expect, it } from 'vitest';
import { checkSpecies } from '../src/scan/species';
import { washedOut } from '../src/scan/model';
import { votes, withSettled } from '../src/scan/live';
import type { SlotReading } from '../src/scan/recognise';

const r = (slot: number, part: string | null, sure = true): SlotReading => ({ slot, part, sure, runnerUp: null, fit: sure ? 0.9 : 0.4 });
const after = (frames: SlotReading[][], every = 300) => {
  const v = votes();
  frames.forEach((f, i) => v.add(f, i * every));
  return v.settled().map((x) => [x.slot, x.part]);
};

describe('settling', () => {
  it('needs three sure frames that agree', () => {
    expect(after([[r(0, 'hull')], [r(0, 'hull')]])).toEqual([]);
    expect(after([[r(0, 'hull')], [r(0, 'hull')], [r(0, 'hull')]])).toEqual([[0, 'hull']]);
    expect(after([[r(0, 'hull')], [r(0, 'hull', false)], [r(0, 'hull')]])).toEqual([]);
  });
  it('needs them spread over time, as frames taken at once share their mistakes', () => {
    expect(after([[r(0, 'hull')], [r(0, 'hull')], [r(0, 'hull')]], 50)).toEqual([]);
  });
  it('bridges frames where a reflection hides the slot', () => {
    expect(after([[r(0, 'hull')], [r(0, null, false)], [r(0, 'hull')], [r(0, 'ion_cannon', false)], [r(0, 'hull')]])).toEqual([[0, 'hull']]);
  });
  it('takes longer to believe a slot is empty', () => {
    const empty = (n: number) => Array.from({ length: n }, () => [r(0, null)]);
    expect(after(empty(5))).toEqual([]);
    expect(after(empty(6))).toEqual([[0, null]]);
  });
  it('waits while frames disagree, until the old ones are forgotten', () => {
    const hull = Array.from({ length: 3 }, () => [r(0, 'hull')]), ion = (n: number) => Array.from({ length: n }, () => [r(0, 'ion_cannon')]);
    expect(after([...hull, ...ion(3)])).toEqual([]);
    expect(after([...hull, ...ion(12)])).toEqual([[0, 'ion_cannon']]);
  });
});

it('sees when a reflection could be hiding a part', () => {
  const slot = (white: number) => ({ width: 136, height: 136, data: Uint8ClampedArray.from({ length: 136 * 136 * 4 }, (_, i) => (i % 4 === 3 || Math.floor(i / 4 / 136) < white ? 255 : 50)) });
  expect(washedOut(slot(0))).toBe(false);
  expect(washedOut(slot(70))).toBe(true);
});

describe('helping the photo', () => {
  it('fills in slots the photo is unsure of', () => {
    expect(withSettled([r(0, 'hull', false)], [r(0, 'gauss_shield')])).toEqual([{ ...r(0, 'gauss_shield'), runnerUp: 'hull' }]);
    expect(withSettled([r(0, 'hull', false)], [r(0, 'hull')])[0]).toMatchObject({ part: 'hull', sure: true });
  });
  it('asks to check a slot when both are sure and disagree', () => {
    expect(withSettled([r(0, 'hull')], [r(0, 'gauss_shield')])[0]).toMatchObject({ part: 'hull', sure: false, runnerUp: 'gauss_shield' });
  });
  it('leaves slots that never settled alone', () => {
    expect(withSettled([r(0, 'hull'), r(1, null, false)], [])).toEqual([r(0, 'hull'), r(1, null, false)]);
  });
});

it('takes a hidden slot for no sign of another species', () => {
  const seen = (hidden: boolean) => [r(0, 'ion_cannon'), { ...r(1, null, false), runnerUp: 'gauss_shield', hidden }, r(2, 'nuclear_source'), r(3, 'nuclear_drive')];
  const check = (hidden: boolean) => checkSpecies(seen(hidden), { energy: null, initiative: null }, 'orion', 'interceptor', ['orion', 'terran']);
  expect(check(false).others).toEqual(['terran']);
  expect(check(true)).toMatchObject({ others: [], readings: [{}, { part: 'gauss_shield', sure: false }, {}, {}] });
});
