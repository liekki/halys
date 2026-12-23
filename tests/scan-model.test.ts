// The trained model on the same artificial photos as the matching (scanAccuracy.ts). Skipped where it isn't.
import { existsSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { readModel, readWithModel } from '../src/scan/model';
import { templateFor } from '../src/data/blueprints';
import { PART_BY_ID } from '../src/data/parts';
import { layoutFor } from '../src/data/boardLayout';
import { boardOf } from '../src/scan/geometry';
import { readSlots } from '../src/scan/read';
import { pickerOrder } from '../src/ui/board/parts';
import { random, rulebookTiles, simulatorTiles, takePhoto } from './scanPhotos';

const FILE = 'public/scan/parts.model';

it.skipIf(!existsSync(FILE)).each([['simulator art', simulatorTiles], ['rulebook pictures', rulebookTiles]] as const)('reads %s, which it was not trained on', async (_, load) => {
  const tiles = await load();
  if (!tiles) return;
  const b = readFileSync(FILE), model = readModel(b.buffer.slice(b.byteOffset, b.byteOffset + b.length) as ArrayBuffer), rnd = random(11);
  let slots = 0, right = 0, falselySure = 0, sure = 0;
  for (let n = 0; n < 40; n++) {
    const t = templateFor('terran', (['interceptor', 'cruiser', 'dreadnought', 'starbase'] as const)[n % 4])!, board = boardOf(layoutFor(t));
    const candidates = [...new Set([...pickerOrder(t, null, { outcasts: true, seekers: true, rift: true }), ...t.slots, null])], have = candidates.filter((c) => c !== null && tiles[c]);
    const parts = t.slots.map(() => (rnd() < 0.15 ? null : have[Math.floor(rnd() * have.length)])), shot = takePhoto(board, parts, tiles, rnd);
    for (const r of readSlots(shot.photo, board, shot.corners, t.slots.map(() => candidates), (c) => readWithModel(c, model), true).readings) {
      slots++;
      right += +(r.part === parts[r.slot]);
      sure += +r.sure;
      falselySure += +(r.sure && r.part !== parts[r.slot]);
    }
  }
  console.log(`model, ${slots} slots: right ${((100 * right) / slots).toFixed(1)}%, sure ${((100 * sure) / slots).toFixed(1)}%, sure but wrong ${((100 * falselySure) / slots).toFixed(1)}%`);
  expect(right / slots).toBeGreaterThanOrEqual(0.95);
  expect(falselySure / slots).toBeLessThanOrEqual(0.01);
}, 60_000);

it.skipIf(!existsSync(FILE))('knows no part that the app lacks, as the scanner could never name it', () => {
  const b = readFileSync(FILE), { names } = readModel(b.buffer.slice(b.byteOffset, b.byteOffset + b.length) as ArrayBuffer);
  // Morph Shield repairs damage in combat, which the solver can't do yet.
  expect(names.filter((n) => n !== 'empty' && !PART_BY_ID[n])).toEqual(['morph_shield']);
});
