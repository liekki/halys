// npm run share-art: draws the ships and skies that share pictures are put together from into server/art/, with
// the app's own 3D scene in a headless browser. Run it after changing how ships or the sector look (a test says when),
// and commit the result: the server has no browser. First `npx playwright install chromium`.
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const out = join(root, 'server/art');
/** Browser pages drawing at once. */
const PAGES = 4;
/** Different planets among the skies. */
const PLANETS = 8;

/** A digest of all that decides how the art looks. */
export function artSource() {
  const scene = ['fit', 'gcds', 'lighting', 'looks', 'models', 'planet', 'sector', 'tile'].map((f) => `src/scene/${f}.ts`);
  const ships = readdirSync(join(root, 'src/scene/ships')).sort().map((f) => `src/scene/ships/${f}`);
  const hash = createHash('sha256');
  for (const f of [...scene, ...ships, 'scripts/share-art.html', 'server/view.ts']) hash.update(readFileSync(join(root, f), 'utf8').replaceAll('\r\n', '\n'));
  return hash.digest('hex').slice(0, 16);
}

async function main() {
  const { chromium } = await import('@playwright/test');
  const { createServer } = await import('vite');
  const vite = await createServer({ root, server: { host: '127.0.0.1', port: 5287, watch: null }, logLevel: 'warn' });
  await vite.listen();
  const browser = await chromium.launch();
  try {
    const { allArt } = await vite.ssrLoadModule('/server/art.ts');
    const { ships, skies } = allArt();
    rmSync(out, { recursive: true, force: true });
    for (const d of ['ships', 'skies']) mkdirSync(join(out, d), { recursive: true });
    const save = (name, url) => writeFileSync(join(out, `${name}.webp`), Buffer.from(url.split(',')[1], 'base64'));
    const art = { source: artSource(), shapes: {}, ships: {} };
    const jobs = [
      ...ships.map((s) => async (page) => {
        const { shape, hull, shadow } = await page.evaluate((x) => window.drawShip(x), s);
        art.shapes[s.model] = shape;
        art.ships[s.name] = { hull: hull.cut, shadow: shadow.cut };
        save(`ships/${s.name}`, hull.url);
        save(`ships/${s.name}-shadow`, shadow.url);
      }),
      ...Array.from({ length: PLANETS }, (_, i) => async (page) => {
        const some = skies.filter((_, k) => k % PLANETS === i);
        const urls = await page.evaluate(([x, seed]) => window.drawSkies(x, seed), [some, i * 7919 + 1]);
        some.forEach((s, k) => save(`skies/${s.name}`, urls[k]));
      }),
    ];
    await Promise.all(
      Array.from({ length: PAGES }, async () => {
        const page = await browser.newPage({ reducedMotion: 'reduce' });
        await page.goto('http://127.0.0.1:5287/scripts/share-art.html');
        await page.waitForFunction(() => window.ready);
        for (let job; (job = jobs.shift()); ) await job(page);
      }),
    );
    const sorted = (o) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : 1)));
    // Thousandths are plenty, and keep small differences between computers out of the file.
    writeFileSync(join(out, 'art.json'), JSON.stringify({ ...art, shapes: sorted(art.shapes), ships: sorted(art.ships) }, (_, v) => (typeof v === 'number' ? Math.round(v * 1000) / 1000 : v), 1) + '\n');
    console.log(`server/art: ${ships.length} ships, ${skies.length} skies`);
  } finally {
    await browser.close();
    await vite.close();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
