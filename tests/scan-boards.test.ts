// Lining up and reading the marks on scans of real species boards (Tabletop Simulator art).
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { templateFor } from '../src/data/blueprints';
import { layoutFor } from '../src/data/boardLayout';
import { align } from '../src/scan/align';
import { boardOf, cornersOf, homography, type Point } from '../src/scan/geometry';
import { readMarks } from '../src/scan/marks';
import { random, RESOURCES } from './scanPhotos';

const ART = join(RESOURCES, 'reference/tts-eclipse/art');
const SLOT = 260; // pixels
/** Top left of each blueprint's slots in the 4096-pixel scans. */
const AT = { interceptor: [82, 192], cruiser: [1020, 192], dreadnought: [1991, 192], starbase: [3191, 192] } as const;

describe.skipIf(!existsSync(ART))('scans of species boards', () => {
  it.each([[0, 'eridani'], [1, 'terran']] as const)('reads the marks on board %i (%s) from a roughly placed outline', async (n, species) => {
    const { data, info } = await sharp(join(ART, `player_board_${n}.jpg`)).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const photo = { data: new Uint8ClampedArray(data), width: info.width, height: info.height }, rnd = random(3);
    for (const type of ['interceptor', 'cruiser', 'dreadnought', 'starbase'] as const) {
      const t = templateFor(species, type)!, board = boardOf(layoutFor(t)), off = () => (rnd() - 0.5) * 0.25;
      const placed = cornersOf(board).map(([x, y]): Point => [AT[type][0] + (x + off()) * SLOT, AT[type][1] + (y + off()) * SLOT]);
      const m = readMarks(photo, [align(photo, board, placed), placed].map((c) => homography(cornersOf(board), c)!), board, type);
      if (type !== 'starbase') expect(m.energy, type).toBe(!!t.base.energy);
      expect([t.base.initiative, null], type).toContain(m.initiative);
      if (type !== 'starbase') expect(m.initiative, type).not.toBeNull();
    }
  });
});
