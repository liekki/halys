// The service for shared battles' link previews. Runs beside nginx in the same container (see Dockerfile).
// Argument: the folder with the built app.
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { artist, drawInProcess } from './artist';
import { site } from './site';

const app = readFileSync(join(process.argv[2] ?? 'dist', 'index.html'), 'utf8');
const answer = site(app, artist(drawInProcess(join(import.meta.dirname, 'draw.js'))));
const port = Number(process.env.SHARE_PORT ?? 3100);
createServer((req, res) => {
  answer(req, res).catch((err: Error) => {
    console.error(`A share link failed: ${err.message}`);
    res.destroy();
  });
}).listen(port, '127.0.0.1', () => console.log(`Share previews on port ${port}`));
