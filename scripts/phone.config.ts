// npm run dev:phone: the dev server for trying the blueprint scanner on a real phone. It uses HTTPS, as
// phones refuse the camera without it, with a certificate made here (the phone warns about it once).
// Every accepted scan is saved to SCANS_DIR (default resources/scans/): NAME.jpg is the photo, NAME.json
// what was read and what the user accepted. None of this is in the built site.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { mergeConfig, type Plugin } from 'vite';
import base from '../vite.config.ts';

const root = join(import.meta.dirname, '..');
const scans = process.env.SCANS_DIR ?? join(root, 'resources/scans');
const MAX_BYTES = 40e6;

function certificate() {
  const ips = Object.values(networkInterfaces()).flatMap((l) => l ?? []).filter((a) => a.family === 'IPv4').map((a) => a.address);
  const dir = join(root, 'node_modules/.phone-cert'), key = join(dir, 'key.pem'), cert = join(dir, `${ips.join('_')}.pem`);
  if (!existsSync(cert)) {
    mkdirSync(dir, { recursive: true });
    const names = ['DNS:localhost', ...ips.map((ip) => `IP:${ip}`)].join();
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '30', '-subj', '/CN=Halys dev', '-addext', `subjectAltName=${names}`, '-addext', 'extendedKeyUsage=serverAuth', '-keyout', key, '-out', cert], { stdio: 'pipe' });
  }
  return { key: readFileSync(key), cert: readFileSync(cert) };
}

const saveScans: Plugin = {
  name: 'save-scans',
  configureServer(server) {
    // Shows whether a phone gets through, and why not: an http:// address and a refused certificate look alike there.
    const seen = new Set<string>();
    const log = (what: string) => !seen.has(what) && seen.add(what) && server.config.logger.info(what);
    server.httpServer?.on('secureConnection', (s: { remoteAddress?: string }) => log(`connected: ${s.remoteAddress}`));
    server.httpServer?.on('tlsClientError', (e: NodeJS.ErrnoException, s: { remoteAddress?: string }) => log(`refused: ${s.remoteAddress} ${e.code ?? e.message}`));
    server.middlewares.use('/__scan', (req, res) => {
      const end = (code: number, text: string) => {
        res.statusCode = code;
        res.end(text);
      };
      if (req.method !== 'POST') return end(405, 'POST only');
      const chunks: Buffer[] = [];
      let size = 0;
      req.on('data', (c: Buffer) => {
        size += c.length;
        if (size <= MAX_BYTES) chunks.push(c);
      });
      req.on('end', () => {
        if (size > MAX_BYTES) return end(413, 'too big');
        try {
          const { photo, ...rest } = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { photo: string; species: string; shipType: string };
          const word = (s: unknown) => String(s).replace(/[^a-z_]/g, '').slice(0, 20);
          const name = `${new Date().toISOString().replace(/[:.]/g, '-')}-${word(rest.species)}-${word(rest.shipType)}`;
          mkdirSync(scans, { recursive: true });
          writeFileSync(join(scans, `${name}.jpg`), Buffer.from(photo.slice(photo.indexOf(',') + 1), 'base64'));
          writeFileSync(join(scans, `${name}.json`), JSON.stringify(rest, null, 1));
          server.config.logger.info(`scan saved: ${name}`);
          end(200, name);
        } catch (e) {
          server.config.logger.error(`scan not saved: ${String(e)}`);
          end(400, 'not saved');
        }
      });
    });
  },
};

export default mergeConfig(base, { root, plugins: [saveScans], server: { host: true, port: 5443, strictPort: true, https: certificate() } });
