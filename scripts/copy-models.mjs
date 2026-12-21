// Copies the TTS ship models and neutral tile images (personal use only, never committed or
// published) from resources/reference/ into public/models/, which is gitignored,
// and fetches the per-species ships. Another reference folder can be given as an argument (a git
// worktree has none of its own).
import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { speciesModels } from './species-models.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const ref = process.argv[2] ?? join(root, 'resources/reference');
const out = join(root, 'public/models');

// [source under resources/reference, file name in public/models]
const FILES = [
  ['tts-eclipse/models/Interceptor.obj', 'Interceptor.obj'],
  ['tts-eclipse/models/Cruiser.obj', 'Cruiser.obj'],
  ['tts-eclipse/models/Dreadnought.obj', 'Dreadnought.obj'],
  ['tts-eclipse/models/Starbase.obj', 'Starbase.obj'],
  ['tts-community/models/Ancient.obj', 'Ancient.obj'],
  ['tts-community/models/Guardian.obj', 'Guardian.obj'],
  ['tts-eclipse/models/Ancient.jpg', 'tiles/ancient.jpg'],
  ['tts-eclipse/models/Guardian.jpg', 'tiles/guardian.jpg'],
  ['tts-eclipse/models/GCDS.jpg', 'tiles/gcds.jpg'],
];

mkdirSync(join(out, 'tiles'), { recursive: true });
let missing = 0;
for (const [from, to] of FILES) {
  const src = join(ref, from);
  if (!existsSync(src)) {
    console.log(`missing  ${from}`);
    missing++;
    continue;
  }
  copyFileSync(src, join(out, to));
  console.log(`copied   ${from} -> public/models/${to}`);
}
if (missing) console.log(`${missing} file(s) missing: those ships use stand-in shapes.`);
const lacking = await speciesModels(ref, out);
if (lacking) console.log(`${lacking} species model(s) missing: those ships use the Terran ones.`);
