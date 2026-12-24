// Answers /b/<code>, a shared battle's page, and /b/<code>.jpg, its picture. nginx serves everything else, keeps the pictures, and
// gives the app's own page and picture if this doesn't answer (see nginx.conf).
import type { IncomingMessage, ServerResponse } from 'node:http';
import { decodeBattle, encodeBattle } from '../src/state/battleCode';
import { pageFor } from './page';

/** `app`: the app's index.html. */
export function site(app: string, picture: (code: string) => Promise<Buffer | null>) {
  return async (req: IncomingMessage, res: ServerResponse) => {
    const send = (status: number, headers: Record<string, string | number>, body: string | Buffer = '') => {
      res.writeHead(status, { 'Content-Length': Buffer.byteLength(body), ...headers });
      res.end(req.method === 'HEAD' ? undefined : body);
    };
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(405, { Allow: 'GET, HEAD' });
    const [, asked, jpg] = /^\/b\/([0-9A-Za-z.-]*?)(\.jpg)?(?:\?.*)?$/.exec(req.url ?? '') ?? [];
    const read = decodeBattle(asked ?? '');
    // Written anew: one battle has one code, and so one picture.
    const code = 'battle' in read ? encodeBattle(read.battle) : null;
    if (jpg) {
      const image = code && (await picture(code));
      return image ? send(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'public, max-age=604800' }, image) : send(302, { Location: '/og.png', 'Cache-Control': 'no-store' });
    }
    // The app says what is wrong with a link that can't be read.
    send(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' }, 'battle' in read && code ? pageFor(app, read.battle, code) : app);
  };
}
