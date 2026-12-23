// Accuracy of the scanner on artificial photos. One test file per set of tile pictures, so they run side by side.
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { templateFor } from '../src/data/blueprints';
import { layoutFor } from '../src/data/boardLayout';
import { boardOf, cornersOf, cutSlot, homography } from '../src/scan/geometry';
import { readSlots } from '../src/scan/read';
import { recognise, scores, type References } from '../src/scan/recognise';
import { readTiles } from '../src/scan/references';
import { pickerOrder } from '../src/ui/board/parts';
import { random, takePhoto, type Tiles } from './scanPhotos';

const ALL_ON = { outcasts: true, seekers: true, rift: true };

const refs: References | null = existsSync('public/scan/tiles.json') ? readTiles(JSON.parse(readFileSync('public/scan/tiles.json', 'utf8'))) : null;

/** Photographs random blueprints and reads them back. */
export function measure(tiles: Tiles, photos: number, seed: number) {
  const rnd = random(seed), wrong: string[] = [];
  let slots = 0, right = 0, sure = 0, falselySure = 0, ms = 0;
  const templates = (['interceptor', 'cruiser', 'dreadnought', 'starbase'] as const).map((s) => templateFor('terran', s)!);
  for (let n = 0; n < photos; n++) {
    const t = templates[n % templates.length], board = boardOf(layoutFor(t));
    const candidates = [...new Set([...pickerOrder(t, null, ALL_ON), ...t.slots, null])];
    const have = candidates.filter((c) => c !== null && tiles[c]);
    const parts = t.slots.map(() => (rnd() < 0.15 ? null : have[Math.floor(rnd() * have.length)]));
    const shot = takePhoto(board, parts, tiles, rnd);
    const t0 = performance.now();
    const { readings: read, corners } = readSlots(shot.photo, board, shot.corners, t.slots.map(() => candidates), (crops) => recognise(crops, refs!), true), h = homography(cornersOf(board), corners)!;
    ms += performance.now() - t0;
    if (process.env.SCAN_DUMP)
      for (const s of board.slots) {
        const im = cutSlot(shot.photo, h, s.x, s.y), [a, b] = scores(im, candidates.filter((c) => c !== null), refs!);
        appendFileSync(process.env.SCAN_DUMP, `${seed} ${parts[s.slot]} ${a.id} ${a.score.toFixed(3)} ${b.score.toFixed(3)}\n`);
      }
    for (const r of read) {
      const ok = r.part === parts[r.slot];
      slots++;
      right += +ok;
      sure += +r.sure;
      falselySure += +(r.sure && !ok);
      if (!ok) wrong.push(`#${n} ${parts[r.slot]} read as ${r.part}${r.sure ? ' (SURE)' : ''}, tilt ${Math.round(shot.tilt)}`);
    }
    if (process.env.SCAN_PICTURES && n < 4) {
      const { data, width, height } = shot.photo;
      void sharp(data, { raw: { width, height, channels: 4 } }).png().toFile(`${process.env.SCAN_PICTURES}/${seed}-${n}.png`);
    }
  }
  const pct = (x: number) => ((100 * x) / slots).toFixed(1) + '%';
  console.log(`${slots} slots: right ${pct(right)}, sure ${pct(sure)}, sure but wrong ${pct(falselySure)}, ${Math.round(ms / photos)} ms per photo\n  ${wrong.slice(0, 25).join('\n  ')}`);
  return { right: right / slots, sure: sure / slots, falselySure: falselySure / slots };
}

/** Needs `npm run tiles` and the pictures; skipped without them. SCAN_SEED tries other photos. */
export function accuracyTest(name: string, load: () => Promise<Tiles | null>, seed: number) {
  describe.skipIf(!refs)('reading artificial photos', () => {
    it(`reads ${name}`, { timeout: 120_000 }, async ({ skip }) => {
      const tiles = await load();
      if (!tiles) return skip();
      const m = measure(tiles, 40, seed + Number(process.env.SCAN_SEED ?? 0));
      expect(m.right).toBeGreaterThanOrEqual(0.95);
      expect(m.falselySure).toBeLessThanOrEqual(0.01);
      expect(m.sure).toBeGreaterThan(0.6); // otherwise every scan would need checking by hand
    });
  });
}
