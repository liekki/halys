// The species told by the marks on real photos of blueprints, most with tiles on. The photos aren't in git.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { SPECIES, templateFor } from '../src/data/blueprints';
import { layoutFor } from '../src/data/boardLayout';
import type { ShipType } from '../src/data/types';
import { align } from '../src/scan/align';
import { boardOf, cornersOf, homography, type Point } from '../src/scan/geometry';
import { onLarger } from '../src/scan/larger';
import { readModel, readWithModel } from '../src/scan/model';
import { readStrip } from '../src/scan/strip';
import { readMarks } from '../src/scan/marks';
import { checkSpecies } from '../src/scan/species';
import { RESOURCES } from './scanPhotos';

const SCANS = join(RESOURCES, 'scans');
/** What the photographed boards are, by the photo's time; the app may have been set to another species. */
const BOARDS: Record<string, string> = {
  '12-11-56': 'terran', '12-28-27': 'orion', '12-30-14': 'terran', '12-31-22': 'terran', '12-32-28': 'terran', '12-33-18': 'terran', '13-14-45': 'orion',
  '13-15-26': 'orion', '13-49-57': 'orion', '13-50-32': 'terran', '13-51-31': 'orion', '14-05-13': 'orion', '14-07-21': 'orion',
  '14-35-39': 'orion', '14-36-40': 'orion', '18-08-22': 'rho_indi',
};
const files = existsSync(SCANS) ? readdirSync(SCANS).filter((f) => f.startsWith('2026-12-23') && f.endsWith('.json') && BOARDS[f.slice(11, 19)]) : [];

describe.skipIf(!files.length)('real photos of blueprints', () => {
  it.each(files)('%s', async (file) => {
    const d = JSON.parse(readFileSync(join(SCANS, file), 'utf8')) as { shipType: ShipType; width: number; corners: Point[]; read: { placed?: Point[] }; accepted: (string | null)[] };
    const { data, info } = await sharp(join(SCANS, file.replace('.json', '.jpg'))).resize({ width: 1280, height: 1280, fit: 'inside' }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const photo = { data: new Uint8ClampedArray(data), width: info.width, height: info.height }, truth = BOARDS[file.slice(11, 19)], board = boardOf(layoutFor(templateFor(truth, d.shipType)!));
    const held = (d.read.placed ?? d.corners).map(([x, y]): Point => [(x * info.width) / d.width, (y * info.width) / d.width]);
    const marks = readMarks(photo, [align(photo, board, held), held].map((c) => homography(cornersOf(board), c)!), board, d.shipType);
    const readings = d.accepted.map((part, slot) => ({ slot, part, sure: true, runnerUp: null, fit: 1 })), others = (chosen: string) => checkSpecies(readings, marks, chosen, d.shipType, SPECIES.map((s) => s.id)).others;
    expect(others(truth)).toEqual([]);
    if (truth !== 'terran') expect(others('terran')).toEqual([truth]);
    if (truth === 'rho_indi') expect(others('orion')).toEqual([truth]);
    expect(marks.shield).toBe(truth === 'rho_indi');
  });
});

/** Accepted as Interceptors before the scanner looked around the outline. */
const SIDEWAYS = ['2026-12-23T14-33-28-596Z-terran-interceptor', '2026-12-23T14-56-02-841Z-orion-interceptor'].map((f) => join(SCANS, f)), REAL = files.filter((f) => f.endsWith('interceptor.json')).map((f) => join(SCANS, f.replace('.json', ''))), MODEL = 'public/scan/parts.model';
const onCruiser = async (path: string) => {
  const d = JSON.parse(readFileSync(path + '.json', 'utf8')) as { width: number; corners: Point[]; read: { placed?: Point[] } }, file = readFileSync(MODEL);
  const { data, info } = await sharp(path + '.jpg').resize({ width: 1280, height: 1280, fit: 'inside' }).ensureAlpha().raw().toBuffer({ resolveWithObject: true }), photo = { data: new Uint8ClampedArray(data), width: info.width, height: info.height };
  const model = readModel(file.buffer.slice(file.byteOffset, file.byteOffset + file.length) as ArrayBuffer), board = (t: ShipType) => boardOf(layoutFor(templateFor('terran', t)!));
  const small = board('interceptor'), held = (d.read.placed ?? d.corners).map(([x, y]): Point => [(x * info.width) / d.width, (y * info.width) / d.width]);
  return onLarger(photo, small, align(photo, small, held), [board('cruiser'), board('dreadnought')], model.names.map((n) => (n === 'empty' ? null : n)), (crops) => readWithModel(crops, model));
};
describe.skipIf(!SIDEWAYS.every((f) => existsSync(f + '.json')) || !existsSync(MODEL))('an outline for an Interceptor', () => {
  it.each(SIDEWAYS)('is not filled by a Cruiser held sideways: %s', async (f) => expect(await onCruiser(f)).toBe(true));
  it.each(REAL)('is filled by an Interceptor: %s', async (f) => expect(await onCruiser(f)).toBe(false));
});

const SPECIES_MODEL = 'public/scan/species.model';
describe.skipIf(!files.length || !existsSync(SPECIES_MODEL))('the strip above a blueprint', () => {
  // Two photos show a Cruiser though an Interceptor was asked for.
  const CRUISERS = ['14-33-28', '14-56-02'], told = { species: 0, ship: 0 };
  const all = { ...BOARDS, '14-33-28': 'orion', '14-56-02': 'orion' } as Record<string, string>, scans = files.length ? readdirSync(SCANS).filter((f) => f.endsWith('.json') && f.startsWith('2026-12-23') && all[f.slice(11, 19)]) : []; // skipped suites still run this far
  it.each(scans)('never tells wrong: %s', async (file) => {
    const d = JSON.parse(readFileSync(join(SCANS, file), 'utf8')) as { shipType: ShipType; width: number; corners: Point[]; read: { placed?: Point[] } }, raw = readFileSync(SPECIES_MODEL), at = file.slice(11, 19);
    const { data, info } = await sharp(join(SCANS, file.replace('.json', '.jpg'))).resize({ width: 1280, height: 1280, fit: 'inside' }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const photo = { data: new Uint8ClampedArray(data), width: info.width, height: info.height }, board = boardOf(layoutFor(templateFor('terran', d.shipType)!)), held = (d.read.placed ?? d.corners).map(([x, y]): Point => [(x * info.width) / d.width, (y * info.width) / d.width]);
    const got = readStrip(photo, [align(photo, board, held), held].map((c) => homography(cornersOf(board), c)!), readModel(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length) as ArrayBuffer));
    expect([all[at], null]).toContain(got.species);
    expect([CRUISERS.includes(at) ? 'cruiser' : d.shipType, null]).toContain(got.ship);
    told.species += +!!got.species;
    told.ship += +!!got.ship;
  });
  it('is told for most of them', () => {
    expect(told.species).toBeGreaterThan(scans.length * 0.9);
    expect(told.ship).toBeGreaterThan(scans.length * 0.9);
  });
});
