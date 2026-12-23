// The tile measurements made by `npm run tiles` (gitignored). Without them there is nothing to scan
// against, and the app hides the camera button.
import { COLOUR_LEN, distinct, EDGE_LEN, type Features } from './features.ts';
import type { References } from './recognise.ts';

/** Bumped whenever features.ts changes what it measures: old files are then ignored. */
export const TILES_VERSION = 1;
/** Stored as bytes: edges 0…255 for 0…EDGE_MAX, colour 0…255 for −COLOUR_MAX…COLOUR_MAX. */
const EDGE_MAX = 0.2, COLOUR_MAX = 0.6;

export interface TilesFile {
  version: number;
  parts: Record<string, string[]>;
}

const byte = (v: number) => Math.max(0, Math.min(255, Math.round(v)));

export function pack(f: Features): string {
  let s = '';
  for (const v of f.edges) s += String.fromCharCode(byte((v / EDGE_MAX) * 255));
  for (const v of f.colour) s += String.fromCharCode(byte((v / COLOUR_MAX + 1) * 127.5));
  return btoa(s);
}

export function unpack(text: string): Features {
  const s = atob(text), edges = new Float32Array(EDGE_LEN), colour = new Float32Array(COLOUR_LEN);
  if (s.length !== EDGE_LEN + COLOUR_LEN) throw new Error('tile measurements have the wrong size');
  for (let i = 0; i < EDGE_LEN; i++) edges[i] = (s.charCodeAt(i) / 255) * EDGE_MAX;
  for (let i = 0; i < COLOUR_LEN; i++) colour[i] = (s.charCodeAt(EDGE_LEN + i) / 127.5 - 1) * COLOUR_MAX;
  return { edges, colour };
}

export function readTiles(file: unknown): References | null {
  const f = file as TilesFile | null;
  if (f?.version !== TILES_VERSION || !f.parts) return null;
  try {
    const parts = Object.entries(f.parts).map(([id, list]) => [id, list.map(unpack)] as const), all = parts.flatMap(([, l]) => l);
    const mean = new Float32Array(EDGE_LEN);
    for (const t of all) for (let i = 0; i < EDGE_LEN; i++) mean[i] += t.edges[i] / all.length;
    return { mean, parts: Object.fromEntries(parts.map(([id, list]) => [id, list.map((t) => distinct(t, mean))])) };
  } catch {
    return null;
  }
}

let tiles: Promise<TilesFile | null> | undefined;

/** The measurements file, fetched once; null when it wasn't made for this build. */
export function loadTiles(): Promise<TilesFile | null> {
  tiles ??= fetch(`${import.meta.env.BASE_URL}scan/tiles.json`)
    .then(async (r) => {
      const file = r.ok ? ((await r.json()) as TilesFile) : null;
      return file?.version === TILES_VERSION ? file : null;
    })
    .catch(() => null);
  return tiles;
}

const models = new Map<string, Promise<ArrayBuffer | null>>();

/** A trained model's file (ml/export.py), fetched once; null when this build has none. */
export function loadModel(name: 'parts' | 'species'): Promise<ArrayBuffer | null> {
  const had = models.get(name);
  if (had) return had;
  const model = fetch(`${import.meta.env.BASE_URL}scan/${name}.model`)
    // A development server answers a missing file with the app's page.
    .then((r) => (r.ok && !r.headers.get('content-type')?.includes('html') ? r.arrayBuffer() : null))
    .catch(() => null);
  models.set(name, model);
  return model;
}
