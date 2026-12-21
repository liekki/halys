// Ship models per species, from the Tabletop Simulator community mod (personal use only, never committed
// or published). Downloads each once into resources/reference/, then writes a slimmed copy (positions
// and faces only, simplified) for the app.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { MeshoptSimplifier } from 'three/addons/libs/meshopt_simplifier.module.js';

/** Species id -> the mod's folder. Terrans use the main models; species built in code (src/scene/ships) aren't listed. */
const FACTIONS = {
  eridani: 'Eridani Empire Faction',
  hydran: 'Hydran Progress Faction',
  planta: 'Planta Faction',
  draco: 'Descendants of Draco Faction',
  mechanema: 'Mechanema Faction',
  exiles: 'The Exiles Faction',
  rho_indi: 'Rho Indi Syndicate',
  magellan: 'Wardens of Magellan Faction',
  lyra: 'The Enlightened of Lyra Faction',
};
const SHIPS = ['Interceptor', 'Cruiser', 'Dreadnought', 'Starbase'];
/** Plenty for a ship at most ~100 px across; the originals go up to 37 000. */
const MAX_TRIANGLES = 4000;

/** TTS's own binary mesh: "rawm", then arrays each led by their length: positions first, triangle indices last. */
function parseRawm(buf) {
  const n = buf.readUInt32LE(4);
  const positions = Array.from({ length: n * 3 }, (_, i) => buf.readFloatLE(8 + i * 4));
  for (let at = 8 + n * 12; at + 4 < buf.length; at += 4) {
    const count = buf.readUInt32LE(at);
    if (count % 3 || at + 4 + count * 4 !== buf.length) continue;
    const indices = Array.from({ length: count }, (_, i) => buf.readUInt32LE(at + 4 + i * 4));
    if (indices.every((i) => i < n)) return { positions, indices };
  }
  throw new Error('no triangles found');
}

function parseObj(text) {
  const positions = [], indices = [];
  for (const line of text.split(/\r?\n/)) {
    const p = line.trim().split(/\s+/);
    if (p[0] === 'v') positions.push(+p[1], +p[2], +p[3]);
    else if (p[0] === 'f') {
      const total = positions.length / 3;
      const c = p.slice(1).map((s) => parseInt(s, 10)).map((i) => (i < 0 ? total + i : i - 1));
      for (let i = 2; i < c.length; i++) indices.push(c[0], c[i - 1], c[i]);
    }
  }
  if (!indices.length) throw new Error('no faces found');
  return { positions, indices };
}

/** Merges equal points, simplifies, and drops what is left unused. */
function slim({ positions, indices }) {
  let lo = Infinity, hi = -Infinity;
  for (const v of positions) {
    lo = Math.min(lo, v);
    hi = Math.max(hi, v);
  }
  const q = 20000 / (hi - lo);
  const ids = new Map(), pts = [];
  const weld = indices.map((i) => {
    const p = [0, 1, 2].map((k) => Math.round(positions[i * 3 + k] * q));
    const key = p.join();
    if (!ids.has(key)) {
      ids.set(key, ids.size);
      pts.push(...p.map((v) => v / 10000));
    }
    return ids.get(key);
  });
  const tris = [];
  for (let i = 0; i < weld.length; i += 3) {
    const [a, b, c] = weld.slice(i, i + 3);
    if (a !== b && b !== c && a !== c) tris.push(a, b, c);
  }
  let out = new Uint32Array(tris);
  if (out.length > MAX_TRIANGLES * 3) [out] = MeshoptSimplifier.simplify(out, new Float32Array(pts), 3, MAX_TRIANGLES * 3, 0.01);
  const used = new Map(), v = [], f = [];
  for (const i of out) {
    if (used.has(i)) continue;
    used.set(i, used.size + 1);
    v.push(`v ${pts[i * 3]} ${pts[i * 3 + 1]} ${pts[i * 3 + 2]}`);
  }
  for (let i = 0; i < out.length; i += 3) f.push(`f ${used.get(out[i])} ${used.get(out[i + 1])} ${used.get(out[i + 2])}`);
  return { text: [...v, ...f, ''].join('\n'), triangles: f.length };
}

/** `ref`: resources/reference; `out`: public/models. Returns how many models are missing. */
export async function speciesModels(ref, out) {
  const list = join(ref, 'tts-community/meshes.json');
  if (!existsSync(list)) {
    console.log('missing  tts-community/meshes.json: every species uses the Terran ships.');
    return 0;
  }
  await MeshoptSimplifier.ready;
  const meshes = JSON.parse(readFileSync(list, 'utf8'));
  const cache = join(ref, 'tts-community/models/species');
  mkdirSync(cache, { recursive: true });
  const jobs = Object.entries(FACTIONS).flatMap(([species, folder]) =>
    SHIPS.map((ship) => ({ species, ship: ship.toLowerCase(), url: meshes.find((m) => m.path === '/' + folder && m.nickname === ship)?.mesh })).filter((j) => j.url),
  );
  let missing = 0;
  const one = async ({ species, ship, url }) => {
    const name = `${species}-${ship}`, src = join(cache, name + '.mesh');
    try {
      if (!existsSync(src)) {
        const res = await fetch(url, { signal: AbortSignal.timeout(30000) });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        writeFileSync(src, Buffer.from(await res.arrayBuffer()));
      }
      const buf = readFileSync(src);
      const { text, triangles } = slim(buf.toString('latin1', 0, 4) === 'rawm' ? parseRawm(buf) : parseObj(buf.toString('utf8')));
      writeFileSync(join(out, name + '.obj'), text);
      console.log(`slimmed  ${name}: ${triangles} triangles, ${Math.round(buf.length / 1024)} -> ${Math.round(text.length / 1024)} KB`);
    } catch (e) {
      console.log(`missing  ${name}: ${e.message}`);
      missing++;
    }
  };
  // A few at a time.
  await Promise.all(Array.from({ length: 6 }, async () => {
    for (let j; (j = jobs.shift()); ) await one(j);
  }));
  return missing;
}
