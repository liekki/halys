// npm run dev:phone: the dev server for trying the blueprint scanner on a real phone. It uses HTTPS, as
// phones refuse the camera without it, with a certificate made here (the phone warns about it once).
// Every accepted scan is saved to SCANS_DIR (default resources/scans/): NAME.jpg is the photo, NAME.json
// what was read and what the user accepted. /photos takes many photos (or screen recordings) at once from the phone's gallery,
// into SCANS_DIR/photos/. Cancelled scans go to SCANS_DIR/cancelled/. How fast live scans went is added to SCANS_DIR/timing.log. None of this is in the built site.
import { execFileSync } from 'node:child_process';
import { appendFileSync, createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream';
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

const PHOTOS_PAGE = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Send photos</title>
<style>body{margin:0;padding:32px 20px;background:#0b0f16;color:#fff;font:18px/1.45 system-ui}label{display:block;padding:22px;background:#e9f1fa;color:#0b0f16;font-weight:700;text-align:center}input{display:none}progress{width:100%;height:14px;margin-top:24px}#bad{color:#ffb020}</style>
<h1>Send photos to the Mac</h1><p>Select as many as you like. Keep this page open until it says it's done.</p>
<label>Choose photos or videos<input type="file" accept="image/*,video/*" multiple></label><progress value="0" max="1" hidden></progress><p id="now"></p><p id="bad"></p>
<script>
const $=q=>document.querySelector(q),pick=$('input');
pick.onchange=async()=>{const files=[...pick.files];if(!files.length)return;let done=0,had=0;const bad=[];$('progress').hidden=false;$('label').hidden=true;$('#bad').textContent='';
let lock;try{lock=await navigator.wakeLock.request('screen')}catch{}
const show=()=>{$('progress').value=done/files.length;$('#now').textContent=done+' of '+files.length+' sent'};show();
const queue=files.slice(),work=async()=>{for(let f;f=queue.shift();){let ok=false;for(let t=0;t<3&&!ok;t++)try{const r=await fetch('/__photo?name='+encodeURIComponent(f.name)+'&taken='+f.lastModified,{method:'POST',body:f});ok=r.ok;if(r.status===208)had++}catch{await new Promise(r=>setTimeout(r,800))}ok?done++:bad.push(f.name);show()}};
await Promise.all([work(),work(),work()]);lock?.release();
$('#now').textContent='Done: '+done+' of '+files.length+' sent'+(had?' ('+had+' were already there)':'')+'.';if(bad.length)$('#bad').textContent='Not sent: '+bad.join(', ');$('label').hidden=false;pick.value=''};
</script>`;
const MAX_PHOTO = 400e6; // room for a screen recording

const takePhotos: Plugin = {
  name: 'take-photos',
  configureServer(server) {
    server.middlewares.use('/photos', (_, res) => {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end(PHOTOS_PAGE);
    });
    let count = 0;
    server.middlewares.use('/__photo', (req, res) => {
      const end = (code: number) => {
        res.statusCode = code;
        res.end();
      };
      const q = new URL(req.url ?? '', 'https://phone').searchParams, size = Number(req.headers['content-length']);
      const given = /^(.*?)\.(jpe?g|png|heic|heif|webp|dng|mp4|webm|mov)$/i.exec(q.get('name') ?? '');
      if (req.method !== 'POST' || !given || !(size > 0 && size <= MAX_PHOTO)) return end(400);
      const dir = join(scans, 'photos'), stem = given[1].replace(/[^\w-]/g, '_').slice(0, 60), taken = (q.get('taken') ?? '').replace(/\D/g, '').slice(0, 15);
      const file = join(dir, `${stem}-${taken}.${given[2].toLowerCase()}`), part = `${file}.${++count}.part`;
      mkdirSync(dir, { recursive: true });
      if (existsSync(file) && statSync(file).size === size) {
        req.resume();
        req.on('end', () => end(208));
        return;
      }
      pipeline(req, createWriteStream(part), (e) => {
        if (e || statSync(part).size !== size) {
          rmSync(part, { force: true });
          return end(500);
        }
        renameSync(part, file);
        end(200);
      });
    });
  },
};

const saveTimings: Plugin = {
  name: 'save-timings',
  configureServer(server) {
    server.middlewares.use('/__timing', (req, res) => {
      let text = '';
      req.on('data', (c: Buffer) => (text = (text + c.toString('utf8')).slice(0, 1e5)));
      req.on('end', () => {
        mkdirSync(scans, { recursive: true });
        appendFileSync(join(scans, 'timing.log'), `${new Date().toISOString()} ${text.replace(/\s+/g, ' ')}\n`);
        res.end();
      });
    });
  },
};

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
          const { photo, ...rest } = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { photo: string; species: string; shipType: string; accepted: unknown };
          const word = (s: unknown) => String(s).replace(/[^a-z_]/g, '').slice(0, 20);
          const name = `${new Date().toISOString().replace(/[:.]/g, '-')}-${word(rest.species)}-${word(rest.shipType)}`;
          const dir = rest.accepted ? scans : join(scans, 'cancelled');
          mkdirSync(dir, { recursive: true });
          writeFileSync(join(dir, `${name}.jpg`), Buffer.from(photo.slice(photo.indexOf(',') + 1), 'base64'));
          writeFileSync(join(dir, `${name}.json`), JSON.stringify(rest, null, 1));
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

export default mergeConfig(base, { root, plugins: [saveScans, saveTimings, takePhotos], server: { host: true, port: 5443, strictPort: true, https: certificate() } });
