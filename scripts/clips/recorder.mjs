// Records a clip: opens the app in its battle and gives the clip its steps. Time is stepped, one frame after
// another, and the frame after a tap waits until the app has finished reacting, so nothing is caught halfway.
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

/** Milliseconds a frame shows. */
export const FRAME = 80;
/** Pixels per CSS pixel. */
const SCALE = 2;
/** ms the page must have stayed the same to count as finished, and the longest to wait for that. */
const QUIET = 300, PATIENCE = 15_000;

/** Runs in the page before the app: the animation clock, a camera for the scanner, and the time of the last change. */
function prepare() {
  const raf = requestAnimationFrame.bind(window);
  window.__clock = 20_000;
  window.requestAnimationFrame = (draw) => raf(() => draw(window.__clock));
  const canvas = document.createElement('canvas');
  [canvas.width, canvas.height] = [720, 1280];
  const ctx = canvas.getContext('2d');
  setInterval(() => ctx.fillRect(0, 0, 1, 1), 50);
  if (navigator.mediaDevices) navigator.mediaDevices.getUserMedia = () => Promise.resolve(canvas.captureStream(20));
  window.__changed = performance.now();
  new MutationObserver((list) => {
    if (list.some((m) => m.target.id !== 'tap-dot')) window.__changed = performance.now();
  }).observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
}

/** Runs in the page: what the app is still busy with, or null. */
function busyWith(quiet) {
  const field = window.__field, bar = document.querySelector('.odds-bar');
  if (!field?.drawn || field.drawn !== field.wanted) return 'drawing the fleets';
  if (!bar || bar.matches('.solving') || bar.querySelector('.odds-progress')) return 'working out the odds';
  if (document.getAnimations().some((a) => a.playState === 'running' && a.effect?.getComputedTiming().endTime !== Infinity)) return 'an animation';
  return performance.now() - window.__changed < quiet ? 'changing the page' : null;
}

/** Runs in the page: stores the clip's battle for the app to open. */
async function storeBattle({ attacker, defender }) {
  const { defaultBattle, playerSide, STORAGE_KEY } = await import('/src/state/battle.ts');
  const side = (s) => (Array.isArray(s) ? playerSide(...s) : { kind: 'neutral', groups: Object.entries(s).map(([neutralId, count]) => ({ neutralId, count })) });
  localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...defaultBattle(), attacker: side(attacker), defender: side(defender) }));
  localStorage.setItem('eclipse-calc/install-declined', String(Date.now()));
}

/** A stand-in for src/ui/scan/liveScan.ts that has read these parts at the first look. */
const scanned = ({ species, parts }) => `export function liveScan(crew) {
  crew.ask = () => new Promise(() => {});
  const corners = [[1, 1], [9, 1], [9, 9], [1, 9]], settled = ${JSON.stringify(parts)}.map((part, slot) => ({ slot, part, sure: true, runnerUp: null, fit: 0.95 }));
  const photo = { data: new Uint8ClampedArray(400), width: 10, height: 10 }, named = ${JSON.stringify(species)};
  return { timing: [], named: () => named, settled: () => [], frames: () => 1, ms: () => 0, look: async () => ({ photo, corners, placed: corners, settled, named }) };
}`;

/** Sends the app's requests on, with the clip's planet and scan in place of its own. Nothing is saved or sent out. */
async function reroute(context, url, clip) {
  await context.route('**/*', async (route) => {
    const request = route.request(), { origin, pathname } = new URL(request.url());
    if (request.method() !== 'GET') return route.fulfill({ body: '' });
    if (origin !== new URL(url).origin) return route.abort();
    if (clip.scan && pathname === '/src/ui/scan/liveScan.ts') return route.fulfill({ contentType: 'text/javascript', body: scanned(clip.scan) });
    if (clip.planet && pathname === '/src/scene/planet.ts') {
      const response = await route.fetch(), code = await response.text(), drawn = 'spec = drawPlanet()';
      if (!code.includes(drawn)) throw new Error(`the planet can't be set: planet.ts no longer has "${drawn}"`);
      return route.fulfill({ response, body: code.replace(drawn, `spec = ${JSON.stringify(clip.planet)}`) });
    }
    return route.continue();
  });
}

/** What went wrong in a clip, where, and how the app looked then. */
export class ClipError extends Error {
  constructor(step, cause, picture) {
    super(`${step}: ${cause.message}`, { cause });
    this.picture = picture;
  }
}

/**
 * Plays a clip. Gives its frames as `{ png, ms }`, and the numbers of those just before each tap and at the end.
 */
export async function record(browser, url, clip) {
  const [width, height] = clip.size;
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: SCALE, hasTouch: true, isMobile: true, serviceWorkers: 'block' });
  const page = await context.newPage(), frames = [], keys = [];
  page.setDefaultTimeout(5000);
  let step = 'opening the app', broken = null;
  page.on('pageerror', (e) => (broken ??= e));

  const add = (png, ms = FRAME) => {
    const last = frames.at(-1);
    if (last?.png.equals(png)) last.ms += ms;
    else frames.push({ png, ms });
  };
  const frame = async () => {
    if (broken) throw new Error(`the app failed: ${broken.message}`);
    await page.evaluate((ms) => new Promise((done) => {
      window.__clock += ms;
      requestAnimationFrame(() => requestAnimationFrame(done));
    }), FRAME);
    add(await page.screenshot({ scale: 'device' }));
  };
  const ready = async () => {
    const until = Date.now() + PATIENCE;
    for (let busy; (busy = await page.evaluate(busyWith, QUIET)); await page.waitForTimeout(50)) {
      if (broken) throw new Error(`the app failed: ${broken.message}`);
      if (Date.now() > until) throw new Error(`still busy after ${PATIENCE / 1000} s: ${busy}`);
    }
  };

  // The fingertip. It fades in from where it last was; at first, and after footage, from the lower right.
  const START = [width * 0.75, height * 0.67];
  let at = START;
  const dot = ([x, y], scale, opacity) =>
    page.evaluate(([x, y, scale, opacity]) => {
      let d = document.getElementById('tap-dot');
      if (!d) {
        d = document.createElement('div');
        d.id = 'tap-dot';
        d.style.cssText = 'position:fixed;z-index:9999;width:38px;height:38px;margin:-19px;box-sizing:border-box;border-radius:50%;background:#ffffff59;border:2px solid #ffffffd9;box-shadow:0 2px 10px #0009;pointer-events:none';
        document.body.append(d);
      }
      Object.assign(d.style, { left: `${x}px`, top: `${y}px`, transform: `scale(${scale})`, opacity });
    }, [x, y, scale, opacity]);

  /** The middle of a target, once it stands still. */
  const placeOf = async (target) => {
    if (target.group) {
      const { group, side } = target, groups = await page.evaluate(() => window.__field?.groups ?? []);
      const found = groups.filter((g) => g.key === `${side ?? g.key.split(':')[0]}:${group}`);
      if (found.length !== 1) throw new Error(`${found.length || 'no'} such groups; there are ${groups.map((g) => g.key).join(', ')}`);
      const { x0, x1, y0, y1 } = found[0].box, canvas = await page.locator('.field canvas').boundingBox();
      return [canvas.x + (x0 + x1) / 2, canvas.y + (y0 + y1) / 2];
    }
    const box = await (typeof target === 'string' ? page.getByRole('button', { name: target }) : target).boundingBox();
    if (!box) throw new Error('it is not on the screen');
    return [box.x + box.width / 2, box.y + box.height / 2];
  };
  const nameOf = (target) => (typeof target === 'string' ? `"${target}"` : target.group ? `the ${target.group} group` : String(target));

  const actions = {
    /** Shows the app as it is. */
    async hold(seconds) {
      for (let i = Math.round((seconds * 1000) / FRAME); i > 0; i--) await frame();
    },
    /** `ripple: false` ends at the press, for when footage follows. */
    async tap(target, { ripple = true } = {}) {
      const from = at, to = await placeOf(target);
      if (frames.length) keys.push(frames.length - 1);
      for (let i = 1; i <= 8; i++) {
        const t = i / 8, eased = t * t * (3 - 2 * t);
        await dot(from.map((v, k) => v + (to[k] - v) * eased), 1, Math.min(1, 2 * t));
        await frame();
      }
      await actions.hold(0.16);
      await dot(to, 0.72, 1);
      await actions.hold(0.16);
      at = to;
      await page.touchscreen.tap(...to);
      if (!ripple) return dot(to, 1, 0);
      await ready();
      await dot(to, 1.15, 0.6);
      await frame();
      await dot(to, 1.4, 0.25);
      await frame();
      await dot(to, 1.4, 0);
      await frame();
    },
    /** Stops the clip unless the lower fleet's chance to win is this. */
    async odds(expected) {
      const shown = (await page.locator('.odds-side.a b').innerText()).trim();
      if (shown !== expected) throw new Error(`the app shows ${shown}`);
    },
    /** Plays a film from footage/, then waits for the scan it stands for. */
    async footage(name) {
      const file = fileURLToPath(new URL(`footage/${name}.webp`, import.meta.url));
      if (!existsSync(file)) throw new Error(`there is no ${file}`);
      const { pages = 1, delay = [FRAME] } = await sharp(file, { pages: -1 }).metadata();
      for (let i = 0; i < pages; i++) add(await sharp(file, { page: i }).resize(width * SCALE, height * SCALE, { fit: 'fill' }).png({ compressionLevel: 1 }).toBuffer(), delay[i]);
      keys.push(frames.length - 1);
      if (clip.scan) await page.locator('.scan-review').waitFor();
      await ready();
      at = START;
    },
  };
  // Each step is named in the error if it fails.
  const say = { hold: (s) => `hold ${s} s`, tap: (t) => `tap ${nameOf(t)}`, odds: (o) => `odds ${o}`, footage: (f) => `footage ${f}` };
  const steps = Object.fromEntries(
    Object.entries(actions).map(([name, act]) => [name, async (...args) => {
      step = say[name](args[0]);
      return act(...args);
    }]),
  );

  try {
    await context.addInitScript(prepare);
    await reroute(context, url, clip);
    await page.goto(url);
    await page.evaluate(storeBattle, clip.battle);
    await page.reload();
    await page.evaluate(() => document.fonts.ready);
    await ready();
    if (clip.open) {
      step = `opening the ${clip.open} group`;
      await page.touchscreen.tap(...(await placeOf({ group: clip.open, side: 'attacker' })));
      await ready();
    }
    await clip.play({ ...steps, group: (group, side) => ({ group, side }), page });
    if (!frames.length) throw new Error('the clip has no frames');
    return { frames, keys: [...keys, frames.length - 1] };
  } catch (e) {
    throw new ClipError(step, e, await page.screenshot().catch(() => null));
  } finally {
    await context.close();
  }
}
