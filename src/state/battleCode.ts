// A battle as a short text, for links and saved battles. The format is described in
// docs/specs/2026-12-24-share-saved-battles-design.md.
//
// Codes are out in people's links, so NEVER change or reuse one. New parts, species, neutrals and ship types
// get a new code here (the tests fail without it).
import { NEUTRALS } from '../data/neutrals';
import type { ShipType } from '../data/types';
import { checkBattle, isDefaultBlueprint, playerSide, SHIP_ORDER, type BattleState, type Expansions, type NeutralSide, type PlayerSide } from './battle';

export const SHIP_CODES: Record<ShipType, string> = { interceptor: 'i', cruiser: 'c', dreadnought: 'd', starbase: 's', orbital: 'o' };

export const SPECIES_CODES: Record<string, string> = {
  terran: 'te',
  eridani: 'er',
  hydran: 'hy',
  planta: 'pl',
  draco: 'dr',
  mechanema: 'me',
  orion: 'or',
  exiles: 'ex',
  rho_indi: 'rh',
  magellan: 'ma',
  lyra: 'ly',
};

export const NEUTRAL_CODES: Record<string, string> = { ancient: 'an', ancient_adv: 'aa', guardian: 'gu', guardian_adv: 'ga', gcds: 'gc', gcds_adv: 'gd' };

/** An empty slot. No part may have this code. */
export const EMPTY = 'xx';
export const PART_CODES: Record<string, string> = {
  ion_cannon: 'ic',
  plasma_cannon: 'pc',
  soliton_cannon: 'sc',
  antimatter_cannon: 'ac',
  plasma_missile: 'pm',
  rift_cannon: 'rc',
  flux_missile: 'fm',
  electron_computer: 'ec',
  positron_computer: 'po',
  gluon_computer: 'gl',
  gauss_shield: 'gs',
  phase_shield: 'ps',
  absorption_shield: 'as',
  hull: 'hu',
  improved_hull: 'ih',
  conifold_field: 'cf',
  sentient_hull: 'sh',
  nuclear_drive: 'nd',
  fusion_drive: 'fd',
  tachyon_drive: 'td',
  transition_drive: 'tr',
  nuclear_source: 'ns',
  fusion_source: 'fs',
  tachyon_source: 'ts',
  zero_point_source: 'zp',
  ion_disruptor: 'id',
  ion_turret: 'it',
  plasma_turret: 'pt',
  soliton_charger: 'sg',
  ion_missile: 'im',
  antimatter_missile: 'am',
  soliton_missile: 'sm',
  axion_computer: 'ax',
  flux_shield: 'fl',
  inversion_shield: 'is',
  morph_shield: 'mo',
  shard_hull: 'sd',
  conformal_drive: 'co',
  nonlinear_drive: 'nl',
  jump_drive: 'jd',
  hypergrid_source: 'hs',
  ion_turret_exile: 'ie',
  muon_source: 'mu',
  rift_conductor: 'rd',
};

export const EXPANSION_BITS: Record<keyof Expansions, number> = { outcasts: 1, seekers: 2, rift: 4 };
const ALL_BITS = Object.values(EXPANSION_BITS).reduce((a, b) => a | b, 0);

const VERSION = 1;
/** Far longer than any battle's code. */
const MAX_LENGTH = 1000;

const flipped = (codes: Record<string, string>) => new Map(Object.entries(codes).map(([id, code]) => [code, id]));
const SHIPS = flipped(SHIP_CODES) as Map<string, ShipType>;
const SPECIES = flipped(SPECIES_CODES), NEUTRAL_IDS = flipped(NEUTRAL_CODES), PARTS = flipped(PART_CODES);

/** Two characters that change with any single character. 1291 is the largest prime they have room for. */
export function checksum(text: string): string {
  let h = 0;
  for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) % 1291;
  return h.toString(36).padStart(2, '0');
}

/** The battle as text: the same for the same battle. Groups without ships and the benched fleet are left out. */
export function encodeBattle(s: BattleState): string {
  const bits = (Object.keys(EXPANSION_BITS) as (keyof Expansions)[]).reduce((n, x) => n | (s.expansions[x] ? EXPANSION_BITS[x] : 0), 0);
  const body = [VERSION, bits.toString(36), encodeSide(s.attacker), encodeSide(s.defender)].join('-');
  return `${body}-${checksum(body)}`;
}

function encodeSide(sd: PlayerSide | NeutralSide): string {
  if (sd.kind === 'neutral') {
    const counts = new Map(sd.groups.map((g) => [g.neutralId, g.count]));
    return ['n', ...NEUTRALS.filter((n) => counts.get(n.id)).map((n) => NEUTRAL_CODES[n.id] + counts.get(n.id)!.toString(36))].join('.');
  }
  const out = [`p${SPECIES_CODES[sd.species]}${sd.antimatterSplitter ? 1 : 0}${sd.species === 'lyra' ? sd.rerolls : 0}`];
  for (const t of SHIP_ORDER) {
    const bp = sd.blueprints[t], count = sd.counts[t] ?? 0;
    // A changed blueprint is kept even without ships: it is the player's work.
    const changed = !!bp && !isDefaultBlueprint(bp);
    if (!count && !changed) continue;
    const parts = changed ? bp.slots.map((p) => (p ? PART_CODES[p] : EMPTY)).join('') + (bp.outside.length ? 'O' + bp.outside.map((p) => PART_CODES[p]).join('') : '') : '';
    out.push(SHIP_CODES[t] + count.toString(36) + parts);
  }
  return out.join('.');
}

/** Why a code can't be read: cut off or altered, or made by a version of Halys with things this one doesn't know. */
export type Problem = 'damaged' | 'newer';

class Unreadable extends Error {
  problem: Problem;
  constructor(problem: Problem) {
    super(problem);
    this.problem = problem;
  }
}

/** Reads a code from anywhere, such as a stranger's link. Never throws. */
export function decodeBattle(code: string): { battle: BattleState } | { problem: Problem } {
  try {
    return { battle: decode(code) };
  } catch (e) {
    if (e instanceof Unreadable) return { problem: e.problem };
    throw e;
  }
}

function match(text: string, pattern: RegExp): RegExpExecArray {
  const m = pattern.exec(text);
  if (!m) throw new Unreadable('damaged');
  return m;
}

function known<T>(map: Map<string, T>, code: string): T {
  const x = map.get(code);
  if (x === undefined) throw new Unreadable('newer');
  return x;
}

function decode(code: string): BattleState {
  if (code.length > MAX_LENGTH) throw new Unreadable('damaged');
  const [, body, sum] = match(code, /^([0-9A-Za-z.-]+)-([0-9a-z]{2})$/);
  if (checksum(body) !== sum) throw new Unreadable('damaged');
  // The checksum is right, so this is what some version of Halys wrote.
  const version = Number(match(body, /^([1-9]\d*)-/)[1]);
  if (version > VERSION) throw new Unreadable('newer');
  const [, exp, attacker, defender] = match(body, /^\d+-([0-9a-z]+)-([^-]+)-([^-]+)$/);
  const bits = parseInt(exp, 36);
  if (bits > ALL_BITS) throw new Unreadable('newer');
  const battle = checkBattle({
    version: 2,
    expansions: Object.fromEntries(Object.entries(EXPANSION_BITS).map(([x, bit]) => [x, (bits & bit) !== 0])),
    attacker: decodeSide(attacker),
    defender: decodeSide(defender),
  });
  if (!battle) throw new Unreadable('damaged');
  return battle;
}

function decodeSide(text: string): PlayerSide | NeutralSide {
  const [head, ...entries] = text.split('.');
  if (head === 'n') {
    const groups = entries.map((e) => {
      const [, id, count] = match(e, /^([a-z]{2})([0-9a-z])$/);
      return { neutralId: known(NEUTRAL_IDS, id), count: parseInt(count, 36) };
    });
    return { kind: 'neutral', groups };
  }
  const [, species, splitter, rerolls] = match(head, /^p([a-z]{2})([01])(\d)$/);
  const side = { ...playerSide(known(SPECIES, species)), antimatterSplitter: splitter === '1', rerolls: Number(rerolls) };
  const seen = new Set<string>();
  for (const e of entries) {
    const [, ship, count, slots, outside] = match(e, /^([a-z])([0-9a-z])((?:[a-z]{2})*)(?:O((?:[a-z]{2})+))?$/);
    const type = known(SHIPS, ship), bp = side.blueprints[type];
    if (!bp || seen.has(type) || (outside && !slots)) throw new Unreadable('damaged');
    seen.add(type);
    if (count !== '0') side.counts[type] = parseInt(count, 36);
    const parts = (codes: string) => (codes.match(/../g) ?? []).map((c) => (c === EMPTY ? null : known(PARTS, c)));
    if (slots) side.blueprints[type] = { ...bp, slots: parts(slots), outside: parts(outside ?? '') as string[] };
  }
  return side;
}
