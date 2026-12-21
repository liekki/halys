// npm run tiles: measures the part tile scans in resources/reference/ and writes the measurements (not
// the pictures) to public/scan/tiles.json, for the blueprint scanner. Gitignored, like the models.
// Another reference folder can be given as an argument (a git worktree has none of its own).
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { features } from '../src/scan/features.ts';
import { pack, TILES_VERSION } from '../src/scan/references.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const art = join(process.argv[2] ?? join(root, 'resources/reference'), 'luminary/src/assets/ship-parts');
const out = join(root, 'public/scan/tiles.json');
const ids = [...readFileSync(join(root, 'src/data/parts.ts'), 'utf8').matchAll(/part\(\{ id: '(\w+)'/g)].map((m) => m[1]);

const parts = {};
const missing = [];
for (const id of ids) {
  const file = join(art, `${id}.webp`);
  if (!existsSync(file)) {
    missing.push(id);
    continue;
  }
  parts[id] = [];
  // As scanned, and softened as a phone photo would be.
  for (const blur of [0, 2]) {
    const s = sharp(file).removeAlpha();
    if (blur) s.blur(blur);
    const { data, info } = await s.ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const pic = { data: new Uint8ClampedArray(data), width: info.width, height: info.height };
    parts[id].push(pack(features(pic, { x: info.width / 2, y: info.height / 2, side: info.width, turn: 0 })));
  }
}
if (!Object.keys(parts).length) {
  console.error(`No tile scans in ${art}`);
  process.exit(1);
}
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, JSON.stringify({ version: TILES_VERSION, parts }));
console.log(`${Object.keys(parts).length} parts -> public/scan/tiles.json (${Math.round(statSync(out).size / 1024)} KB)`);
if (missing.length) console.log(`No scan of: ${missing.join(', ')}. The scanner never suggests these.`);
