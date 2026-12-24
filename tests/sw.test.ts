import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
// @ts-expect-error: a plain script
import { describeBuild } from '../scripts/service-worker.mjs';

const HOME = 'https://halys.app';
const source: string = readFileSync(new URL('../src/sw.js', import.meta.url), 'utf8');
const address = (r: string | { url: string }) => new URL(typeof r === 'string' ? r : r.url, HOME).href;

/** What a server has, by path. */
type Site = Record<string, string>;

/** A browser's caches, kept between the workers of one test. */
class Caches {
  all = new Map<string, Map<string, string>>();
  site: Site = {};
  has = async (n: string) => this.all.has(n);
  keys = async () => [...this.all.keys()];
  delete = async (n: string) => this.all.delete(n);
  open = async (n: string) => {
    const files = this.all.get(n) ?? new Map<string, string>();
    this.all.set(n, files);
    return {
      addAll: async (list: (string | { url: string })[]) => {
        const got = list.map((r) => [address(r), this.site[new URL(address(r)).pathname]] as const);
        if (got.some(([, body]) => body === undefined)) throw new TypeError('not found');
        for (const [url, body] of got) files.set(url, body);
      },
    };
  };
  match = async (r: string, { cacheName }: { cacheName?: string }) =>
    [...this.all].filter(([n]) => !cacheName || n === cacheName).map(([, files]) => files.get(address(r))).find((b) => b !== undefined);
}

function start(caches: Caches, version: string, files: string[], windows = 1) {
  const on: Record<string, (e: object) => void> = {};
  const self = {
    BUILD: { version, files },
    location: { origin: HOME },
    addEventListener: (type: string, f: (e: object) => void) => (on[type] = f),
    clients: { claim: vi.fn(async () => {}), matchAll: async () => Array(windows).fill({}) },
    skipWaiting: vi.fn(async () => {}),
  };
  const fetch = vi.fn(async () => {
    throw new TypeError('offline');
  });
  class Request {
    url: string;
    constructor(path: string) {
      this.url = address(path);
    }
  }
  new Function('self', 'caches', 'fetch', 'Request', source)(self, caches, fetch, Request);
  const wait = async (type: string) => {
    let done: Promise<unknown> | undefined;
    on[type]({ waitUntil: (p: Promise<unknown>) => (done = p) });
    await done;
  };
  return {
    self,
    install: () => wait('install'),
    activate: () => wait('activate'),
    send: (data: unknown) => on.message({ data }),
    /** The worker's answer, or undefined when it leaves the request alone. */
    get: (url: string, method = 'GET') => {
      let answer: Promise<unknown> | undefined;
      on.fetch({ request: { url: address(url), method }, respondWith: (p: Promise<unknown>) => (answer = p) });
      return answer;
    },
  };
}

const ONE = { '/': 'page 1', '/assets/a1.js': 'code 1', '/scan/parts.model': 'model 1' };
const TWO = { '/': 'page 2', '/assets/a2.js': 'code 2', '/scan/parts.model': 'model 2' };

async function installed(caches: Caches, version: string, site: Site, windows = 1) {
  caches.site = site;
  const sw = start(caches, version, Object.keys(site), windows);
  await sw.install();
  return sw;
}

describe('the service worker', () => {
  it('answers without a connection', async () => {
    const sw = await installed(new Caches(), '1', ONE);
    expect(await sw.get('/')).toBe('page 1');
    expect(await sw.get('/?from=home')).toBe('page 1');
    expect(await sw.get('/assets/a1.js')).toBe('code 1');
    expect(await sw.get('/b/1-7-por00.i2-n.an2-k3')).toBe('page 1');
    await expect(sw.get('/b/1-7-por00.i2-n.an2-k3.jpg')).rejects.toThrow('offline');
    await expect(sw.get('/scan/tiles.json')).rejects.toThrow('offline');
  });
  it('leaves other sites and other methods alone', async () => {
    const sw = await installed(new Caches(), '1', ONE);
    expect(sw.get('https://umami.theorycraft.org/script.js')).toBeUndefined();
    expect(sw.get('/', 'POST')).toBeUndefined();
  });
  it('stores nothing when a file is missing, and keeps what was there', async () => {
    const caches = new Caches();
    await installed(caches, '1', ONE);
    caches.site = { '/': 'page 3' }; // a deploy came in between
    await expect(start(caches, '2', Object.keys(TWO)).install()).rejects.toThrow();
    expect(await caches.keys()).toEqual(['halys-1']);
    // Back to the running version, and that download fails too.
    await expect(start(caches, '1', Object.keys(ONE)).install()).rejects.toThrow();
    expect(await caches.keys()).toEqual(['halys-1']);
  });
  it('waits to be told before it takes over', async () => {
    const sw = await installed(new Caches(), '1', ONE);
    expect(sw.self.skipWaiting).not.toHaveBeenCalled();
    sw.send('update');
    expect(sw.self.skipWaiting).toHaveBeenCalledOnce();
  });
  it('gives its own files and deletes the old ones', async () => {
    const caches = new Caches();
    await installed(caches, '1', ONE);
    caches.all.set('someone-else', new Map());
    const sw = await installed(caches, '2', TWO);
    expect(await sw.get('/')).toBe('page 2');
    expect(await sw.get('/scan/parts.model')).toBe('model 2');
    await sw.activate();
    expect(sw.self.clients.claim).toHaveBeenCalled();
    expect(await caches.keys()).toEqual(['someone-else', 'halys-2']);
  });
  it('keeps the old files while another tab may need them', async () => {
    const caches = new Caches();
    await installed(caches, '1', ONE);
    const sw = await installed(caches, '2', TWO, 2);
    await sw.activate();
    expect(await sw.get('/assets/a1.js')).toBe('code 1');
    expect(await sw.get('/')).toBe('page 2');
  });
});

describe('the list of files', () => {
  const build = (files: Site) => {
    const dir: string = mkdtempSync(join(tmpdir(), 'halys-dist-'));
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(join(dir, name, '..'), { recursive: true });
      writeFileSync(join(dir, name), text);
    }
    return describeBuild(dir, 'worker') as { version: string; files: string[] };
  };
  const site = { 'index.html': 'page', 'assets/a.js': 'code', 'scan/parts.model': 'model' };

  it('has everything but the link preview picture and the worker', () => {
    expect(build({ ...site, 'og.png': 'x', 'sw.js': 'x', '.DS_Store': 'x' }).files).toEqual(['/assets/a.js', '/', '/scan/parts.model']);
    expect(build({ ...site, 'scan/tiles.json': '{}' }).files).toContain('/scan/tiles.json');
  });
  it('changes version with any stored file, and only then', () => {
    const { version } = build(site);
    expect(build({ ...site, 'og.png': 'x' }).version).toBe(version);
    expect(build({ ...site, 'scan/parts.model': 'better' }).version).not.toBe(version);
    expect(build({ ...site, 'extra.txt': '' }).version).not.toBe(version);
  });
});
