// A battle as a short text, for links and saved battles.
//
// The battle is one large number, written in letters and digits. It is put together from small numbers, each below
// a fixed limit (see LIMIT), so that a code is short and has no punctuation.
//
// The numbers are out in people's links, so NEVER change or reuse one, nor a limit. New parts, species, neutrals and
// ship types get the next number here (the tests fail without it). 0 is never one: it means none, or the end of a list.
import { NEUTRALS } from '../data/neutrals';
import type { ShipType } from '../data/types';
import { checkBattle, isDefaultBlueprint, playerSide, SHIP_ORDER, type BattleState, type Expansions, type NeutralSide, type PlayerSide } from './battle';

export const SHIP_CODES: Record<ShipType, number> = { interceptor: 1, cruiser: 2, dreadnought: 3, starbase: 4, orbital: 5 };

export const SPECIES_CODES: Record<string, number> = {
  terran: 1,
  eridani: 2,
  hydran: 3,
  planta: 4,
  draco: 5,
  mechanema: 6,
  orion: 7,
  exiles: 8,
  rho_indi: 9,
  magellan: 10,
  lyra: 11,
};

export const NEUTRAL_CODES: Record<string, number> = { ancient: 1, ancient_adv: 2, guardian: 3, guardian_adv: 4, gcds: 5, gcds_adv: 6 };

export const PART_CODES: Record<string, number> = {
  ion_cannon: 1,
  plasma_cannon: 2,
  soliton_cannon: 3,
  antimatter_cannon: 4,
  plasma_missile: 5,
  rift_cannon: 6,
  flux_missile: 7,
  electron_computer: 8,
  positron_computer: 9,
  gluon_computer: 10,
  gauss_shield: 11,
  phase_shield: 12,
  absorption_shield: 13,
  hull: 14,
  improved_hull: 15,
  conifold_field: 16,
  sentient_hull: 17,
  nuclear_drive: 18,
  fusion_drive: 19,
  tachyon_drive: 20,
  transition_drive: 21,
  nuclear_source: 22,
  fusion_source: 23,
  tachyon_source: 24,
  zero_point_source: 25,
  ion_disruptor: 26,
  ion_turret: 27,
  plasma_turret: 28,
  soliton_charger: 29,
  ion_missile: 30,
  antimatter_missile: 31,
  soliton_missile: 32,
  axion_computer: 33,
  flux_shield: 34,
  inversion_shield: 35,
  morph_shield: 36,
  shard_hull: 37,
  conformal_drive: 38,
  nonlinear_drive: 39,
  jump_drive: 40,
  hypergrid_source: 41,
  ion_turret_exile: 42,
  muon_source: 43,
  rift_conductor: 44,
};

export const EXPANSION_BITS: Record<keyof Expansions, number> = { outcasts: 1, seekers: 2, rift: 4 };
const ALL_BITS = Object.values(EXPANSION_BITS).reduce((a, b) => a | b, 0);

/** What each number in a code stays below. All have room for more than there is now. */
export const LIMIT = { version: 8, expansions: 32, species: 32, switch: 2, rerolls: 8, ship: 8, count: 10, slots: 16, part: 64, neutral: 16, neutralCount: 8 };

/** 1 was spelled out, as in 1-7-por00.i2.c1-n.an2-qb, and isn't read any more. */
const VERSION = 2;
/** Far longer than any battle's code. */
const MAX_LENGTH = 400;

/** Without 0, O, I and l, which look alike. */
export const DIGITS = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const BASE = BigInt(DIGITS.length);
/**
 * Every code leaves REST when divided by CHECK. As CHECK is a prime, no code does after a change to one character or a
 * swap of two neighbours; and with this REST, none does without its last one or two characters.
 */
const CHECK = 4093n, REST = 11n;

const flipped = <K extends string>(codes: Record<K, number>) => new Map((Object.entries(codes) as [K, number][]).map(([id, code]) => [code, id]));
const SHIPS = flipped(SHIP_CODES), SPECIES = flipped(SPECIES_CODES), NEUTRAL_IDS = flipped(NEUTRAL_CODES), PARTS = flipped(PART_CODES);

/** A number and what it stays below. */
export type Entry = [value: number, limit: number];

/** Numbers as a code. Zeros at the end take no room. */
export function pack(entries: Entry[]): string {
  let n = entries.reduceRight((n, [value, limit]) => n * BigInt(limit) + BigInt(value), 0n) * CHECK + REST;
  let code = '';
  for (; n > 0n; n /= BASE) code = DIGITS[Number(n % BASE)] + code;
  return code;
}

/** Reads a code's numbers one after another, given the same limits. */
function unpack(code: string) {
  let n = 0n;
  // The first digit is never a zero, or one battle would have many codes.
  if (!code || code.length > MAX_LENGTH || code[0] === DIGITS[0]) throw new Unreadable('damaged');
  for (const c of code) {
    const digit = DIGITS.indexOf(c);
    if (digit < 0) throw new Unreadable('damaged');
    n = n * BASE + BigInt(digit);
  }
  if (n % CHECK !== REST) throw new Unreadable('damaged');
  n /= CHECK;
  return {
    next(limit: number): number {
      const value = Number(n % BigInt(limit));
      n /= BigInt(limit);
      return value;
    },
    done: () => n === 0n,
  };
}
type Reader = ReturnType<typeof unpack>;

/** The battle as text: the same for the same battle. Groups without ships and the benched fleet are left out. */
export function encodeBattle(s: BattleState): string {
  const bits = (Object.keys(EXPANSION_BITS) as (keyof Expansions)[]).reduce((n, x) => n | (s.expansions[x] ? EXPANSION_BITS[x] : 0), 0);
  return pack([[VERSION, LIMIT.version], [bits, LIMIT.expansions], ...sideEntries(s.attacker), ...sideEntries(s.defender)]);
}

function sideEntries(sd: PlayerSide | NeutralSide): Entry[] {
  if (sd.kind === 'neutral') {
    const counts = new Map(sd.groups.map((g) => [g.neutralId, g.count]));
    const groups = NEUTRALS.filter((n) => counts.get(n.id)).flatMap((n): Entry[] => [[NEUTRAL_CODES[n.id], LIMIT.neutral], [counts.get(n.id)!, LIMIT.neutralCount]]);
    return [[0, LIMIT.species], ...groups, [0, LIMIT.neutral]];
  }
  const out: Entry[] = [[SPECIES_CODES[sd.species], LIMIT.species], [sd.antimatterSplitter ? 1 : 0, LIMIT.switch]];
  if (sd.species === 'lyra') out.push([sd.rerolls, LIMIT.rerolls]);
  const part = (p: string | null | undefined): Entry => [p ? PART_CODES[p] : 0, LIMIT.part];
  for (const t of SHIP_ORDER) {
    const bp = sd.blueprints[t], count = sd.counts[t] ?? 0;
    // A changed blueprint is kept even without ships: it is the player's work.
    const changed = !!bp && !isDefaultBlueprint(bp);
    if (!count && !changed) continue;
    out.push([SHIP_CODES[t], LIMIT.ship], [count, LIMIT.count], [changed ? 1 : 0, LIMIT.switch]);
    // The number of slots is there for boards that are corrected later.
    if (changed) out.push([bp.slots.length, LIMIT.slots], ...bp.slots.map(part), part(bp.outside[0]));
  }
  return [...out, [0, LIMIT.ship]];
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

function known<T>(map: Map<number, T>, code: number): T {
  const x = map.get(code);
  if (x === undefined) throw new Unreadable('newer');
  return x;
}

function decode(code: string): BattleState {
  const from = unpack(code);
  // The check is right, so this is what some version of Halys wrote.
  const version = from.next(LIMIT.version);
  if (version !== VERSION) throw new Unreadable(version > VERSION ? 'newer' : 'damaged');
  const bits = from.next(LIMIT.expansions);
  if (bits > ALL_BITS) throw new Unreadable('newer');
  const battle = checkBattle({
    version: 2,
    expansions: Object.fromEntries(Object.entries(EXPANSION_BITS).map(([x, bit]) => [x, (bits & bit) !== 0])),
    attacker: decodeSide(from),
    defender: decodeSide(from),
  });
  if (!battle || !from.done()) throw new Unreadable('damaged');
  return battle;
}

function decodeSide(from: Reader): PlayerSide | NeutralSide {
  const kind = from.next(LIMIT.species);
  if (kind === 0) {
    const groups: NeutralSide['groups'] = [];
    for (let id; (id = from.next(LIMIT.neutral)); ) groups.push({ neutralId: known(NEUTRAL_IDS, id), count: from.next(LIMIT.neutralCount) });
    return { kind: 'neutral', groups };
  }
  const species = known(SPECIES, kind);
  const side = { ...playerSide(species), antimatterSplitter: from.next(LIMIT.switch) === 1, rerolls: species === 'lyra' ? from.next(LIMIT.rerolls) : 0 };
  const seen = new Set<string>();
  const part = () => {
    const p = from.next(LIMIT.part);
    return p ? known(PARTS, p) : null;
  };
  for (let ship; (ship = from.next(LIMIT.ship)); ) {
    const type = known(SHIPS, ship), bp = side.blueprints[type];
    if (!bp || seen.has(type)) throw new Unreadable('damaged');
    seen.add(type);
    const count = from.next(LIMIT.count);
    if (count) side.counts[type] = count;
    if (!from.next(LIMIT.switch)) continue;
    const slots = Array.from({ length: from.next(LIMIT.slots) }, part), outside = part();
    side.blueprints[type] = { ...bp, slots, outside: outside ? [outside] : [] };
  }
  return side;
}
