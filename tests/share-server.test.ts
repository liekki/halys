import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { loadImage } from '@napi-rs/canvas';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
// @ts-expect-error: a plain script
import { artSource } from '../scripts/share-art.mjs';
import { allArt, type Art } from '../server/art';
import { artist } from '../server/artist';
import { placeShips } from '../server/layout';
import { pageFor } from '../server/page';
import { drawPicture, FONT_FILES } from '../server/picture';
import { site } from '../server/site';
import { MAX_SCALE, VIEW } from '../server/view';
import { solveBattle } from '../src/combat/solver';
import { SPECIES } from '../src/data/blueprints';
import { NEUTRALS } from '../src/data/neutrals';
import { defaultBattle, MAX_COUNT, playerSide, SHIP_ORDER, type BattleState } from '../src/state/battle';
import { encodeBattle } from '../src/state/battleCode';
import { groupInfos, toBattle } from '../src/state/toBattle';

const root = join(import.meta.dirname, '..'), folder = join(root, 'server/art');
const app = readFileSync(join(root, 'index.html'), 'utf8');
const art = JSON.parse(readFileSync(join(folder, 'art.json'), 'utf8')) as Art;
const battle = defaultBattle(), code = encodeBattle(battle);

const full = (species: string) => playerSide(species, Object.fromEntries(SHIP_ORDER.map((t) => [t, MAX_COUNT[t]])));
const neutrals: BattleState['defender'] = { kind: 'neutral', groups: NEUTRALS.map((n) => ({ neutralId: n.id, count: MAX_COUNT[n.id] })) };
const place = (s: BattleState) => placeShips({ attacker: groupInfos(s, 'attacker'), defender: groupInfos(s, 'defender') }, art.shapes);

describe('the page for a shared battle', () => {
  const page = pageFor(app, battle, code);
  const value = (name: string) => new RegExp(`<meta property="${name}" content="([^"]*)"`).exec(page)?.[1];
  it('has the battle in its link preview', () => {
    expect(value('og:title')).toBe('Orion Hegemony vs Neutrals');
    expect(value('og:description')).toContain('2× Interceptors, 1× Cruiser vs 2× Ancients');
    expect(value('og:url')).toBe(`https://halys.app/b/${code}`);
    expect(value('og:image')).toBe(`https://halys.app/b/${code}.jpg`);
    expect(value('og:image:type')).toBe('image/jpeg');
    expect([value('og:image:width'), value('og:image:height')]).toEqual([`${VIEW.W}`, `${VIEW.H}`]);
  });
  it('is otherwise the app', () => {
    const rest = (x: string) => x.replace(/<title>.*<\/title>|<meta property="og:.*>/g, '');
    expect(rest(page)).toBe(rest(app));
  });
  it('is only made from a page with all the tags', () => expect(() => pageFor('<title>x</title>', battle, code)).toThrow('og:url'));
});

describe('the service', () => {
  const picture = vi.fn(async (c: string): Promise<Buffer | null> => (c === code ? Buffer.from('jpeg') : null));
  let server: Server, home = '';
  beforeAll(async () => {
    server = createServer(site(app, picture));
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    home = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => void server.close());
  const get = (path: string, method = 'GET') => fetch(home + path, { method, redirect: 'manual' });

  it('gives the page and the picture', async () => {
    expect(await (await get(`/b/${code}`)).text()).toContain('content="Orion Hegemony vs Neutrals"');
    expect(await (await get(`/b/${code}?utm=x`)).text()).toContain('content="Orion Hegemony vs Neutrals"');
    const jpg = await get(`/b/${code}.jpg`);
    expect(jpg.headers.get('content-type')).toBe('image/jpeg');
    expect(jpg.headers.get('cache-control')).toContain('max-age');
    expect(await jpg.text()).toBe('jpeg');
  });
  it('gives the app and its own picture for a damaged link, and draws nothing', async () => {
    picture.mockClear();
    for (const bad of [code.slice(0, -1), '', 'x', '%00', '../etc', 'a'.repeat(5000)]) {
      const page = await get(`/b/${encodeURIComponent(bad)}`);
      expect(await page.text()).toBe(app);
      const jpg = await get(`/b/${bad.replace('%', '')}x.jpg`);
      if (jpg.status !== 200) expect([jpg.headers.get('location'), jpg.headers.get('cache-control')]).toEqual(['/og.png', 'no-store']);
    }
    expect(picture).not.toHaveBeenCalled();
  });
  it('gives the general picture when one cannot be drawn', async () => {
    const other = encodeBattle({ ...battle, attacker: playerSide('terran', { interceptor: 1 }) });
    expect((await get(`/b/${other}.jpg`)).headers.get('location')).toBe('/og.png');
  });
  it('answers HEAD without a body, and refuses the rest', async () => {
    const head = await get(`/b/${code}`, 'HEAD');
    expect([head.status, await head.text()]).toEqual([200, '']);
    expect((await get(`/b/${code}`, 'POST')).status).toBe(405);
  });
});

describe('having pictures drawn', () => {
  it('draws one at a time, and the same one once', async () => {
    let now = 0, most = 0;
    const draw = vi.fn(async (c: string) => {
      most = Math.max(most, ++now);
      await new Promise((r) => setTimeout(r, 5));
      now--;
      return Buffer.from(c);
    });
    const ask = artist(draw), got = await Promise.all(['a', 'b', 'a', 'c'].map(ask));
    expect(got.map(String)).toEqual(['a', 'b', 'a', 'c']);
    expect([most, draw.mock.calls.length]).toEqual([1, 3]);
  });
  it('leaves the odds out when they take too long, and gives up after that', async () => {
    const said = vi.spyOn(console, 'error').mockImplementation(() => {});
    const ask = artist(async (c, plain) => {
      if (!plain || c === 'bad') throw new Error('took too long');
      return Buffer.from('plain');
    });
    expect(String(await ask('slow'))).toBe('plain');
    expect(await ask('bad')).toBeNull();
    expect(said).toHaveBeenCalledOnce();
    said.mockRestore();
  });
  it('turns battles away when too many wait, until there is room', async () => {
    let go = () => {};
    const open = new Promise<void>((r) => (go = r));
    const ask = artist(async () => (await open, Buffer.from('x')));
    const asked = Array.from({ length: 11 }, (_, i) => ask(`${i}`));
    expect(await ask('late')).toBeNull();
    go();
    expect(await Promise.all(asked)).not.toContain(null);
    expect(await ask('late')).not.toBeNull();
  });
});

describe('the art', () => {
  it('is up to date (if not, run `npm run share-art`)', () => expect(art.source).toBe(artSource()));
  it('is there for every ship and pair of species', () => {
    const { ships, skies } = allArt();
    expect(readdirSync(join(folder, 'skies')).sort()).toEqual(skies.map((s) => `${s.name}.webp`).sort());
    expect(readdirSync(join(folder, 'ships')).sort()).toEqual(ships.flatMap((s) => [`${s.name}.webp`, `${s.name}-shadow.webp`]).sort());
    for (const s of ships) {
      expect(art.ships[s.name], s.name).toBeDefined();
      expect(art.shapes[s.model], s.model).toBeDefined();
    }
  });
});

describe('the picture', () => {
  it('has every ship in it, whole, whatever the fleets', () => {
    for (const { id } of SPECIES)
      for (const defender of [neutrals, full('terran'), playerSide(id, { interceptor: 1 })]) {
        const s = { ...battle, attacker: full(id), defender }, ships = place(s);
        expect(ships.length).toBe([...groupInfos(s, 'attacker'), ...groupInfos(s, 'defender')].reduce((n, g) => n + g.count, 0));
        for (const { model, side, x, y, scale } of ships) {
          const { min, max } = art.shapes[model], half = (Math.max(max[0] - min[0], max[2] - min[2]) / 2) * scale * MAX_SCALE;
          expect(x - half, `${id} ${model} ${side}`).toBeGreaterThan(0);
          expect(x + half).toBeLessThan(VIEW.W);
          expect(y - half).toBeGreaterThan(0);
          expect(y + half).toBeLessThan(VIEW.H);
        }
      }
  });
  it('is closer the smaller the battle, but never larger than the art', () => {
    const scale = (n: number) => place({ ...battle, attacker: playerSide('terran', { interceptor: 1 }), defender: { kind: 'neutral', groups: [{ neutralId: 'ancient', count: n }] } })[0].scale;
    expect(scale(1)).toBeGreaterThan(scale(3));
    expect(scale(1)).toBeLessThanOrEqual(1.05);
  });
  it('is drawn, with odds and without', async () => {
    const font = (f: string) => join(root, 'node_modules/@fontsource', f.replace(/-latin.*/, ''), 'files', f), icon = join(root, 'public/icons/icon.svg');
    for (const f of FONT_FILES) expect(existsSync(font(f)), f).toBe(true);
    const built = toBattle(battle);
    if (typeof built === 'string') throw new Error(built);
    const pictures = await Promise.all([solveBattle(built.battle), null].map((r) => drawPicture(battle, r, { art: folder, font, icon })));
    for (const p of pictures) {
      const { width, height } = await loadImage(p);
      expect([width, height]).toEqual([VIEW.W, VIEW.H]);
      expect(p.length).toBeLessThan(300_000); // chat apps skip large ones
    }
    expect(pictures[0].equals(pictures[1])).toBe(false);
  });
  it('needs no other fonts: the server has none', () => {
    // The Latin fonts reach this far, and have × besides.
    const texts = [...SPECIES.map((s) => s.name.toUpperCase()), ...[full('terran'), neutrals].flatMap((d) => groupInfos({ ...battle, defender: d }, 'defender').map((g) => g.label))];
    for (const t of texts) expect(t).toMatch(/^[ -~×]+$/);
    expect(readFileSync(join(root, 'server/picture.ts'), 'utf8')).not.toMatch(/'[^'\n]*≈[^'\n]*'/);
  });
});
