// Draws a shared battle's picture: the sector and ships from art/, with each side's odds over them.
import { createCanvas, GlobalFonts, loadImage, type Image, type SKRSContext2D } from '@napi-rs/canvas';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { BattleResult } from '../src/combat/types';
import { fleetLooks } from '../src/scene/looks';
import type { BattleState, SideId } from '../src/state/battle';
import { fleetName, groupInfos } from '../src/state/toBattle';
import { pct } from '../src/ui/pct';
import { shipArt, skyArt, type Art, type Cut } from './art';
import { placeShips } from './layout';
import { VIEW } from './view';

const FONTS = { Oxanium: ['oxanium-latin-600-normal', 'oxanium-latin-700-normal'], Rajdhani: ['rajdhani-latin-700-normal'], 'Saira Extra Condensed': ['saira-extra-condensed-latin-700-normal'] };
export const FONT_FILES = Object.values(FONTS).flat().map((f) => `${f}.woff2`);

export interface Files {
  /** The folder made by `npm run share-art`. */
  art: string;
  /** Holds FONT_FILES. */
  font: (file: string) => string;
  /** The app's icon.svg. */
  icon: string;
}

/** Space between the text and the picture's edges. */
const EDGE = 44;
const BAR = 20;

/** `result`: null leaves the odds out. */
export async function drawPicture(battle: BattleState, result: BattleResult | null, files: Files): Promise<Buffer> {
  for (const [family, names] of Object.entries(FONTS)) for (const n of names) GlobalFonts.registerFromPath(files.font(`${n}.woff2`), family);
  const art = JSON.parse(readFileSync(join(files.art, 'art.json'), 'utf8')) as Art;
  const { W, H } = VIEW;
  const canvas = createCanvas(W, H), g = canvas.getContext('2d');
  const species = (side: SideId) => (battle[side].kind === 'player' ? battle[side].species : null);
  const looks = fleetLooks(species('attacker')!, species('defender'));
  const fleets = { attacker: groupInfos(battle, 'attacker'), defender: groupInfos(battle, 'defender') };

  g.drawImage(await loadImage(join(files.art, 'skies', `${skyArt(species('attacker')!, species('defender'))}.webp`)), 0, 0);
  const ships = placeShips(fleets, art.shapes).map((s) => ({ ...s, name: shipArt(s.model, s.side, looks[s.side].color, s.adrift) }));
  const images = new Map<string, Image>();
  for (const { name } of ships)
    for (const n of [name, `${name}-shadow`]) if (!images.has(n)) images.set(n, await loadImage(join(files.art, 'ships', `${n}.webp`)));
  const put = (n: string, { x, y, w, h }: Cut, s: (typeof ships)[number]) => g.drawImage(images.get(n)!, s.x + x * s.scale, s.y + y * s.scale, w * s.scale, h * s.scale);
  // All shadows lie on the sector, under every ship.
  for (const s of ships) put(`${s.name}-shadow`, art.ships[s.name].shadow, s);
  for (const s of ships) put(s.name, art.ships[s.name].hull, s);

  // Darker towards the sides, behind the text.
  const shade = g.createLinearGradient(0, 0, W, 0);
  for (const [at, alpha] of [[0, 0.8], [0.34, 0], [0.66, 0], [1, 0.8]]) shade.addColorStop(at, `rgba(7,9,15,${alpha})`);
  g.fillStyle = shade;
  g.fillRect(0, 0, W, H);

  // The split, as over the app's battlefield: what neither side wins is left dark.
  g.fillStyle = '#0b0f16';
  g.fillRect(0, 0, W, BAR);
  if (result) {
    g.fillStyle = looks.attacker.glow;
    g.fillRect(0, 0, W * result.attackerWin, BAR);
    g.fillStyle = looks.defender.glow;
    g.fillRect(W * (1 - result.defenderWin), 0, W * result.defenderWin, BAR);
  }

  for (const side of ['attacker', 'defender'] as const) {
    const win = side === 'attacker' ? result?.attackerWin : result?.defenderWin;
    const block = {
      odds: win === undefined ? null : pct(win),
      close: !!result?.approximate,
      name: fleetName(battle[side]).toUpperCase(),
      ships: fleets[side].filter((x) => x.count > 0).map((x) => x.label),
      color: looks[side].glow,
    };
    if (side === 'attacker') drawFleet(g, block, 'left', H - EDGE - heightOf(block));
    else drawFleet(g, block, 'right', BAR + EDGE);
  }

  g.drawImage(await loadImage(readFileSync(files.icon)), EDGE, BAR + 30, 52, 52);
  g.fillStyle = '#fff';
  g.textAlign = 'left';
  g.font = "700 30px 'Oxanium'";
  g.letterSpacing = '4.8px';
  g.fillText('HALYS', EDGE + 62, BAR + 67);
  return canvas.encode('jpeg', 86);
}

interface Block {
  odds: string | null;
  /** The odds aren't exact: marked ≈. */
  close: boolean;
  name: string;
  ships: string[];
  color: string;
}
/** Widest the odds may be, in px: "≈100.00%" would reach the ships. */
const WIDEST = 330;
const ODDS = 126, NAME = 48, SHIP = 36;
const heightOf = (b: Block) => (b.odds ? ODDS : 0) + NAME + SHIP * b.ships.length;

/** Room for the ≈ before the odds, in font sizes. */
const SIGN = 0.44;
/** ≈ as a shape: the app's fonts don't have it, and the server has no others. */
function drawSign(g: SKRSContext2D, x: number, baseline: number, px: number) {
  g.strokeStyle = '#fff';
  g.lineWidth = 0.075 * px;
  for (const up of [0.24, 0.43]) {
    const y = baseline - up * px, w = 0.36 * px, h = 0.13 * px;
    g.beginPath();
    g.moveTo(x + 0.02 * px, y + h / 3);
    g.bezierCurveTo(x + w * 0.35, y - h * 1.3, x + w * 0.65, y + h * 1.3, x + w, y - h / 3);
    g.stroke();
  }
}

/** A fleet's odds, name and ships, beside a strip of its colour. */
function drawFleet(g: SKRSContext2D, b: Block, align: 'left' | 'right', top: number) {
  const edge = (d: number) => (align === 'left' ? EDGE + d : VIEW.W - EDGE - d);
  g.fillStyle = b.color;
  g.fillRect(Math.min(edge(0), edge(10)), top, 10, heightOf(b));
  g.textAlign = align;
  let y = top;
  const line = (text: string, font: string, color: string, height: number, baseline: number, spacing = '0px', x = edge(34)) => {
    g.font = font;
    g.letterSpacing = spacing;
    g.fillStyle = color;
    g.fillText(text, x, y + baseline);
    y += height;
  };
  if (b.odds) {
    const font = (px: number) => `700 ${px}px 'Saira Extra Condensed'`;
    g.font = font(150);
    g.letterSpacing = '0px';
    const sign = b.close ? SIGN * 150 : 0, k = Math.min(1, WIDEST / (g.measureText(b.odds).width + sign)), px = Math.floor(150 * k);
    g.font = font(px);
    const width = g.measureText(b.odds).width, left = align === 'left' ? edge(34) : edge(34) - width;
    if (b.close) drawSign(g, align === 'left' ? left : left - SIGN * px, y + 110, px);
    g.textAlign = 'left';
    line(b.odds, font(px), '#fff', ODDS, 110, '0px', align === 'left' ? left + sign * k : left);
    g.textAlign = align;
  }
  line(b.name, "700 38px 'Rajdhani'", b.color, NAME, 36, '1px');
  for (const s of b.ships) line(s, "600 27px 'Oxanium'", '#c9d3e2', SHIP, 27);
}
