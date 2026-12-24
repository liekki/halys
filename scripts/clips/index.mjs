// npm run clips: records the README's clips into images/. See README.md beside this file.
//   npm run clips                              all of them
//   npm run clips -- blueprint-scan            only this one
//   npm run clips -- blueprint-scan --gif      as a GIF
//   npm run clips -- blueprint-scan --sheet    and a sheet of its key frames, to look over
import { mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { createServer } from 'vite';
import { encode, sheet } from './encode.mjs';
import { record } from './recorder.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url)), PORT = 5288;
/** Clips recorded at the same time. */
const AT_ONCE = 2;
/** MB above which a clip is slow to load on GitHub. */
const HEAVY = 5;

const all = readdirSync(new URL('.', import.meta.url)).filter((f) => f.endsWith('.mjs')).map((f) => f.slice(0, -4)).filter((n) => !['index', 'recorder', 'encode'].includes(n));
const args = process.argv.slice(2), options = args.filter((a) => a.startsWith('--')), names = args.filter((a) => !a.startsWith('--'));
const wrong = [...options.filter((o) => !['--gif', '--sheet'].includes(o)), ...names.filter((n) => !all.includes(n))];
if (wrong.length) {
  console.error(`Unknown: ${wrong.join(', ')}. Clips: ${all.join(', ')}. Options: --gif, --sheet.`);
  process.exit(1);
}
const gif = options.includes('--gif');
let temporary = null;
/** Saves something to look at outside the repo, and gives its path. */
const aside = (name, data) => {
  const file = join((temporary ??= mkdtempSync(join(tmpdir(), 'clips-'))), name);
  writeFileSync(file, data);
  return file;
};

const vite = await createServer({ root, server: { host: '127.0.0.1', port: PORT, strictPort: true, watch: null, hmr: false }, logLevel: 'warn' });
let browser = null;
try {
  await vite.listen();
  // The graphics card draws the scene; in software it takes many seconds a frame.
  browser = await chromium.launch({ args: ['--enable-gpu', '--ignore-gpu-blocklist', ...(process.platform === 'darwin' ? ['--use-angle=metal'] : [])] });
  const queue = names.length ? [...new Set(names)] : all;
  const run = async (name) => {
    try {
      const { default: clip } = await import(`./${name}.mjs`);
      const { frames, keys } = await record(browser, `http://127.0.0.1:${PORT}/`, clip);
      const file = join(root, 'images', `${name}.${gif ? 'gif' : 'webp'}`), data = await encode(frames, gif), mb = data.length / 1e6;
      writeFileSync(file, data);
      console.log(`${relative(root, file)}: ${(frames.reduce((t, f) => t + f.ms, 0) / 1000).toFixed(1)} s, ${mb.toFixed(1)} MB${mb > HEAVY ? `. Over ${HEAVY} MB: make it shorter or smaller` : ''}`);
      if (options.includes('--sheet')) console.log(`  key frames: ${aside(`${name}.png`, await sheet(frames, keys))}`);
    } catch (e) {
      process.exitCode = 1;
      console.error(`${name} failed, its picture is unchanged. ${e.message}`);
      if (e.picture) console.error(`  the app then: ${aside(`${name}-failed.png`, e.picture)}`);
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, async () => {
    for (let name; (name = queue.shift()); ) await run(name);
  }));
} finally {
  await browser?.close();
  await vite.close();
}
