// The service worker: keeps a build's files on the device, so Halys opens and works without a connection.
// scripts/service-worker.mjs writes it to dist/sw.js with a first line that sets self.BUILD, the build's
// version and files.
const { version, files } = self.BUILD;
const PREFIX = 'halys-', NAME = PREFIX + version;

async function store() {
  const had = await caches.has(NAME);
  try {
    const cache = await caches.open(NAME), hashed = (f) => f.startsWith('/assets/');
    // The page goes before the assets it names: if a deploy lands in between, those are gone and this fails,
    // rather than storing a mix of two builds.
    await cache.addAll(files.filter((f) => !hashed(f)).map((f) => new Request(f, { cache: 'no-cache' })));
    await cache.addAll(files.filter(hashed));
  } catch (e) {
    // After a rollback, the running version may be using this same cache.
    if (!had) await caches.delete(NAME);
    throw e;
  }
}

async function takeOver() {
  await self.clients.claim();
  // Another open tab may still load its solver or scanner from an older build.
  if ((await self.clients.matchAll({ type: 'window' })).length > 1) return;
  const old = (await caches.keys()).filter((k) => k.startsWith(PREFIX) && k !== NAME);
  await Promise.all(old.map((k) => caches.delete(k)));
}

async function answer(request, path) {
  // A shared battle's link opens the same page, which reads the battle from the address. Its picture is the server's.
  const page = path === '/' || (path.startsWith('/b/') && !path.endsWith('.jpg'));
  const file = page ? '/' : request.url, how = { ignoreVary: true };
  return (await caches.match(file, { ...how, cacheName: NAME })) ?? (await caches.match(file, how)) ?? fetch(request);
}

self.addEventListener('install', (e) => e.waitUntil(store()));
self.addEventListener('activate', (e) => e.waitUntil(takeOver()));
self.addEventListener('fetch', (e) => {
  const { origin, pathname } = new URL(e.request.url);
  if (e.request.method === 'GET' && origin === self.location.origin) e.respondWith(answer(e.request, pathname));
});
// Sent by the "Update" button (src/ui/update.ts). Until then a new version waits for Halys to be closed.
self.addEventListener('message', (e) => {
  if (e.data === 'update') void self.skipWaiting();
});
