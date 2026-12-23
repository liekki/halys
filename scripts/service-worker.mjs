// Writes dist/sw.js: the service worker (src/sw.js) with the list of files it keeps for offline use.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

// The picture is only for link previews.
const LEFT_OUT = ['og.png', 'sw.js'];

/** The files to store, as addresses, and a version that changes with any of them or with the worker itself. */
export function describeBuild(dist, worker) {
  const names = readdirSync(dist, { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile())
    .map((f) => join(f.parentPath, f.name).slice(join(dist, sep).length).replaceAll(sep, '/'))
    .filter((f) => !LEFT_OUT.includes(f) && !f.split('/').some((part) => part.startsWith('.')))
    .sort();
  const hash = createHash('sha256').update(worker);
  for (const f of names) hash.update(`\0${f}\0`).update(readFileSync(join(dist, f)));
  return { version: hash.digest('hex').slice(0, 12), files: names.map((f) => (f === 'index.html' ? '/' : `/${f}`)) };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const dist = fileURLToPath(new URL('../dist', import.meta.url));
  const worker = readFileSync(new URL('../src/sw.js', import.meta.url), 'utf8');
  const build = describeBuild(dist, worker);
  writeFileSync(join(dist, 'sw.js'), `self.BUILD = ${JSON.stringify(build)};\n${worker}`);
  console.log(`dist/sw.js: version ${build.version}, ${build.files.length} files kept for offline use`);
}
