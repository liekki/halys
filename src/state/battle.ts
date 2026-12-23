// The battle being built: two sides, each a player board (species + one blueprint per ship type) or,
// for the defender only, a set of neutral ships. All edits go through `reduce`.
import { newBlueprint, validate } from '../blueprint/stats';
import { SPECIES, TEMPLATES, templateFor } from '../data/blueprints';
import { NEUTRALS } from '../data/neutrals';
import { PART_BY_ID } from '../data/parts';
import type { Blueprint, Expansion, ShipType } from '../data/types';

export type PlayerShip = ShipType;
export const SHIP_ORDER: PlayerShip[] = ['interceptor', 'cruiser', 'dreadnought', 'starbase', 'orbital'];

export interface PlayerSide {
  kind: 'player';
  species: string;
  /** One per ship type the species has. */
  blueprints: Partial<Record<PlayerShip, Blueprint>>;
  /** Ship types on the battlefield. 0 = kept only while its panel is open. */
  counts: Partial<Record<PlayerShip, number>>;
  antimatterSplitter: boolean;
  /** Enlightened of Lyra: unused Colony Ships. */
  rerolls: number;
}

export interface NeutralSide {
  kind: 'neutral';
  /** At most one entry per neutral id. */
  groups: { neutralId: string; count: number }[];
}

export type Expansions = Record<Exclude<Expansion, 'base'>, boolean>;

export interface BattleState {
  version: 2;
  expansions: Expansions;
  /** Neutrals always defend, so the attacker is always a player. */
  attacker: PlayerSide;
  defender: PlayerSide | NeutralSide;
  /** The defender of the other kind, as it was when last switched away from. */
  benched?: PlayerSide | NeutralSide;
}

export type SideId = 'attacker' | 'defender';
/** A group on the battlefield: a ship type on a player side, or a neutral id. */
export interface GroupRef {
  side: SideId;
  key: string;
}
export const sameRef = (a: GroupRef | null, b: GroupRef | null) => !!a && !!b && a.side === b.side && a.key === b.key;

export const MAX_COUNT: Record<string, number> = {
  interceptor: 8,
  cruiser: 4,
  dreadnought: 2,
  starbase: 4,
  orbital: 4, // unverified
  ancient: 3,
  ancient_adv: 3,
  guardian: 1,
  guardian_adv: 1,
  gcds: 1,
  gcds_adv: 1,
};

export function shipTypesOf(species: string): PlayerShip[] {
  return SHIP_ORDER.filter((t) => TEMPLATES.some((x) => x.species === species && x.shipType === t));
}

export function playerSide(species: string, counts: PlayerSide['counts'] = {}): PlayerSide {
  const blueprints: PlayerSide['blueprints'] = {};
  for (const t of shipTypesOf(species)) blueprints[t] = newBlueprint(species, t);
  const kept: PlayerSide['counts'] = {};
  for (const [t, n] of Object.entries(counts) as [PlayerShip, number][]) if (blueprints[t]) kept[t] = n;
  return { kind: 'player', species, blueprints, counts: kept, antimatterSplitter: false, rerolls: 0 };
}

export function defaultBattle(): BattleState {
  return {
    version: 2,
    expansions: { outcasts: true, seekers: true, rift: true },
    attacker: playerSide('orion', { interceptor: 2, cruiser: 1 }),
    defender: { kind: 'neutral', groups: [{ neutralId: 'ancient', count: 2 }] },
  };
}

export function sideOf(s: BattleState, side: SideId): PlayerSide | NeutralSide {
  return side === 'attacker' ? s.attacker : s.defender;
}

/** Groups on a side, in battlefield order: ship types in board order, then neutrals in table order. */
export function groupsOf(s: BattleState, side: SideId): { ref: GroupRef; count: number }[] {
  const sd = sideOf(s, side);
  if (sd.kind === 'player') {
    return SHIP_ORDER.filter((t) => sd.counts[t] !== undefined).map((t) => ({ ref: { side, key: t }, count: sd.counts[t]! }));
  }
  return NEUTRALS.filter((n) => sd.groups.some((g) => g.neutralId === n.id)).map((n) => ({
    ref: { side, key: n.id },
    count: sd.groups.find((g) => g.neutralId === n.id)!.count,
  }));
}

export function countOf(s: BattleState, ref: GroupRef): number | undefined {
  return groupsOf(s, ref.side).find((g) => g.ref.key === ref.key)?.count;
}

/** Lowest count a group may be set to: a side is never left without ships. */
export function minCount(s: BattleState, ref: GroupRef): number {
  const others = groupsOf(s, ref.side)
    .filter((g) => g.ref.key !== ref.key)
    .reduce((t, g) => t + g.count, 0);
  return others > 0 ? 0 : 1;
}

/** Ship types / neutrals with no ships on a side, including one kept at 0 while its panel is open. */
export function addable(s: BattleState, side: SideId): string[] {
  const sd = sideOf(s, side);
  if (sd.kind === 'player') return shipTypesOf(sd.species).filter((t) => !sd.counts[t]);
  return NEUTRALS.map((n) => n.id).filter((id) => !sd.groups.some((g) => g.neutralId === id && g.count > 0));
}

export function speciesAvailable(s: BattleState) {
  return SPECIES.filter((sp) => sp.expansion === 'base' || s.expansions[sp.expansion]);
}

/**
 * Where each discovery part is, of which the game has only one: by part id, the group that has it. Looks at the
 * ships in the battle, except in the slot (or outside place) being filled.
 */
export function discoveriesInUse(s: BattleState, filling: { ref: GroupRef; slot: number | 'out' }): Map<string, GroupRef> {
  const found = new Map<string, GroupRef>();
  for (const side of ['attacker', 'defender'] as const) {
    const sd = sideOf(s, side);
    if (sd.kind !== 'player') continue;
    for (const { ref, count } of groupsOf(s, side)) {
      const bp = sd.blueprints[ref.key as PlayerShip];
      const here = sameRef(ref, filling.ref);
      if (!bp || (count === 0 && !here)) continue;
      const parts = [...bp.slots.filter((_, i) => !(here && i === filling.slot)), ...(here && filling.slot === 'out' ? [] : bp.outside)];
      for (const id of parts) if (id && PART_BY_ID[id]?.discovery && !found.has(id)) found.set(id, ref);
    }
  }
  return found;
}

/** Whether a blueprint still has its species' printed layout and nothing outside the grid. */
export function isDefaultBlueprint(bp: Blueprint): boolean {
  const t = templateFor(bp.species, bp.shipType);
  return !!t && bp.outside.length === 0 && bp.slots.length === t.slots.length && bp.slots.every((p, i) => p === t.slots[i]);
}

export type Action =
  | { type: 'setCount'; ref: GroupRef; count: number }
  | { type: 'addGroup'; side: SideId; key: string }
  | { type: 'removeGroup'; ref: GroupRef }
  /** Removes every group left at 0 ships (the panel that kept them open was dismissed). */
  | { type: 'prune' }
  | { type: 'setPart'; ref: GroupRef; slot: number; part: string | null }
  /** Every slot at once (an accepted scan). */
  | { type: 'setSlots'; ref: GroupRef; slots: (string | null)[] }
  | { type: 'setOutside'; ref: GroupRef; parts: string[] }
  /** Puts one ship type back to its species' printed layout, with nothing outside the grid. */
  | { type: 'resetBlueprint'; ref: GroupRef }
  /** On a neutral defender, also makes it a player. */
  | { type: 'setSpecies'; side: SideId; species: string }
  /** A scan showed that the fleet is another species: `ref` gets the scanned slots, the other ships as in `convert`. */
  | { type: 'convertSpecies'; ref: GroupRef; species: string; slots: (string | null)[] }
  | { type: 'setDefenderKind'; kind: 'player' | 'neutral' }
  | { type: 'setSideOption'; side: SideId; option: 'antimatterSplitter'; value: boolean }
  | { type: 'setSideOption'; side: SideId; option: 'rerolls'; value: number }
  | { type: 'setExpansion'; id: keyof Expansions; on: boolean }
  | { type: 'reset' };

/**
 * A fleet turned into another species, keeping its ships' parts. Slots still as printed take the new
 * board's print. A ship that worked and no longer would (short of energy, no drive) or whose board has
 * other slots starts from the new board.
 */
export function convert(sd: PlayerSide, species: string): { side: PlayerSide; /** Ship types in use that the species lacks. */ gone: PlayerShip[]; /** Changed ships that start over. */ restarted: PlayerShip[] } {
  const side = { ...playerSide(species, sd.counts), antimatterSplitter: sd.antimatterSplitter, rerolls: species === 'lyra' ? sd.rerolls : 0 };
  // Keep the side from emptying when the new species lacks every ship type it had.
  if (!Object.values(side.counts).some((n) => n > 0)) side.counts = { interceptor: 1 };
  const restarted: PlayerShip[] = [];
  for (const t of SHIP_ORDER) {
    const old = sd.blueprints[t], fresh = side.blueprints[t];
    if (!old || !fresh || isDefaultBlueprint(old)) continue;
    const printed = templateFor(sd.species, t)!.slots;
    const kept = { ...fresh, slots: old.slots.map((p, i) => (p === printed[i] ? fresh.slots[i] : p)), outside: old.outside };
    if (old.slots.length === fresh.slots.length && (!validate(kept).length || validate(old).length)) side.blueprints[t] = kept;
    else restarted.push(t);
  }
  return { side, gone: SHIP_ORDER.filter((t) => sd.counts[t] && !side.blueprints[t]), restarted };
}

function withSide(s: BattleState, side: SideId, f: (sd: PlayerSide | NeutralSide) => PlayerSide | NeutralSide): BattleState {
  if (side === 'attacker') {
    const a = f(s.attacker);
    return a.kind === 'player' ? { ...s, attacker: a } : s;
  }
  return { ...s, defender: f(s.defender) };
}

function withPlayer(s: BattleState, side: SideId, f: (sd: PlayerSide) => PlayerSide): BattleState {
  return withSide(s, side, (sd) => (sd.kind === 'player' ? f(sd) : sd));
}

function setCountRaw(sd: PlayerSide | NeutralSide, key: string, count: number | undefined): PlayerSide | NeutralSide {
  if (sd.kind === 'player') {
    const counts = { ...sd.counts };
    if (count === undefined) delete counts[key as PlayerShip];
    else counts[key as PlayerShip] = count;
    return { ...sd, counts };
  }
  const groups = sd.groups.filter((g) => g.neutralId !== key);
  if (count !== undefined) groups.push({ neutralId: key, count });
  return { ...sd, groups };
}

/** Drops groups left at 0 ships. */
function withoutEmpty(sd: PlayerSide | NeutralSide): PlayerSide | NeutralSide {
  if (sd.kind === 'neutral') return { ...sd, groups: sd.groups.filter((g) => g.count > 0) };
  return { ...sd, counts: Object.fromEntries(Object.entries(sd.counts).filter(([, n]) => n > 0)) };
}

export function reduce(s: BattleState, a: Action): BattleState {
  switch (a.type) {
    case 'setCount': {
      if (countOf(s, a.ref) === undefined) return s;
      const n = Math.max(minCount(s, a.ref), Math.min(MAX_COUNT[a.ref.key] ?? 8, Math.round(a.count)));
      return withSide(s, a.ref.side, (sd) => setCountRaw(sd, a.ref.key, n));
    }
    case 'addGroup': {
      if (!addable(s, a.side).includes(a.key)) return s;
      return withSide(s, a.side, (sd) => setCountRaw(sd, a.key, 1));
    }
    case 'removeGroup': {
      if (countOf(s, a.ref) === undefined || minCount(s, a.ref) > 0) return s;
      return withSide(s, a.ref.side, (sd) => setCountRaw(sd, a.ref.key, undefined));
    }
    case 'prune': {
      let out = s;
      for (const side of ['attacker', 'defender'] as const)
        for (const g of groupsOf(out, side)) if (g.count === 0) out = reduce(out, { type: 'removeGroup', ref: g.ref });
      return out;
    }
    case 'setPart':
      return withPlayer(s, a.ref.side, (sd) => {
        const bp = sd.blueprints[a.ref.key as PlayerShip];
        if (!bp || a.slot < 0 || a.slot >= bp.slots.length) return sd;
        const slots = bp.slots.slice();
        slots[a.slot] = a.part;
        return { ...sd, blueprints: { ...sd.blueprints, [a.ref.key]: { ...bp, slots } } };
      });
    case 'setSlots':
      return withPlayer(s, a.ref.side, (sd) => {
        const bp = sd.blueprints[a.ref.key as PlayerShip];
        if (!bp || a.slots.length !== bp.slots.length) return sd;
        return { ...sd, blueprints: { ...sd.blueprints, [a.ref.key]: { ...bp, slots: a.slots.slice() } } };
      });
    case 'setOutside':
      return withPlayer(s, a.ref.side, (sd) => {
        const bp = sd.blueprints[a.ref.key as PlayerShip];
        return bp ? { ...sd, blueprints: { ...sd.blueprints, [a.ref.key]: { ...bp, outside: a.parts.slice() } } } : sd;
      });
    case 'resetBlueprint':
      return withPlayer(s, a.ref.side, (sd) => {
        const key = a.ref.key as PlayerShip, bp = sd.blueprints[key];
        if (!bp || isDefaultBlueprint(bp)) return sd;
        return { ...sd, blueprints: { ...sd.blueprints, [key]: newBlueprint(sd.species, key) } };
      });
    case 'setSpecies':
      if (!SPECIES.some((x) => x.id === a.species)) return s;
      if (sideOf(s, a.side).kind === 'neutral') return reduce(reduce(s, { type: 'setDefenderKind', kind: 'player' }), a);
      return withPlayer(s, a.side, (sd) => {
        if (sd.species === a.species) return sd;
        const next = playerSide(a.species, sd.counts);
        // Keep the side from emptying when the new species lacks every ship type it had.
        if (!Object.values(next.counts).some((n) => n > 0)) next.counts = { interceptor: 1 };
        return { ...next, antimatterSplitter: sd.antimatterSplitter, rerolls: a.species === 'lyra' ? sd.rerolls : 0 };
      });
    case 'convertSpecies':
      if (!SPECIES.some((x) => x.id === a.species)) return s;
      return withPlayer(s, a.ref.side, (sd) => {
        const key = a.ref.key as PlayerShip, was = sd.blueprints[key];
        const { side } = convert(sd, a.species), bp = side.blueprints[key];
        if (!was || !bp || a.slots.length !== bp.slots.length) return sd;
        return { ...side, blueprints: { ...side.blueprints, [key]: { ...bp, slots: a.slots.slice(), outside: was.outside } } };
      });
    case 'setDefenderKind':
      if (s.defender.kind === a.kind) return s;
      return {
        ...s,
        defender:
          s.benched?.kind === a.kind
            ? s.benched
            : a.kind === 'player'
              ? playerSide('terran', { interceptor: 2 })
              : { kind: 'neutral', groups: [{ neutralId: 'ancient', count: 2 }] },
        benched: withoutEmpty(s.defender),
      };
    case 'setSideOption':
      return withPlayer(s, a.side, (sd) =>
        a.option === 'rerolls' ? { ...sd, rerolls: Math.max(0, Math.min(6, Math.round(a.value))) } : { ...sd, antimatterSplitter: a.value },
      );
    case 'setExpansion':
      return { ...s, expansions: { ...s.expansions, [a.id]: a.on } };
    case 'reset':
      return defaultBattle();
  }
}

export const STORAGE_KEY = 'eclipse-calc/v2';

/** Whether a saved side can be used. Blueprints saved before their board was corrected restart from the board. */
function usable(sd: PlayerSide | NeutralSide): boolean {
  if (sd.kind === 'neutral') return Array.isArray(sd.groups) && sd.groups.every((g) => NEUTRALS.some((n) => n.id === g.neutralId));
  if (sd.kind !== 'player' || !SPECIES.some((x) => x.id === sd.species) || typeof sd.counts !== 'object' || typeof sd.blueprints !== 'object') return false;
  for (const t of Object.keys(sd.counts)) if (!sd.blueprints[t as PlayerShip]) return false;
  for (const [t, bp] of Object.entries(sd.blueprints) as [PlayerShip, Blueprint][])
    if (bp && bp.slots.length !== templateFor(sd.species, t)?.slots.length) sd.blueprints[t] = newBlueprint(sd.species, t);
  return true;
}

/** The group whose blueprint is open: the one picked while it exists, else the first with ships. */
export function openGroup(s: BattleState, picked: GroupRef | null): GroupRef {
  if (picked && countOf(s, picked) !== undefined) return picked;
  const all = [...groupsOf(s, 'attacker'), ...groupsOf(s, 'defender')];
  return (all.find((g) => g.count > 0) ?? all[0]).ref;
}

/** Reads a saved battle; anything missing, old or malformed gives the default battle. */
export function loadBattle(raw: string | null): BattleState {
  if (!raw) return defaultBattle();
  try {
    const s = JSON.parse(raw) as BattleState;
    if (s?.version !== 2 || s.attacker?.kind !== 'player' || !s.defender || !s.expansions) return defaultBattle();
    if (!usable(s.attacker) || !usable(s.defender)) return defaultBattle();
    // The benched fleet is only a convenience: a broken one is dropped, not the whole battle.
    if (s.benched && (s.benched.kind === s.defender.kind || !usable(s.benched))) delete s.benched;
    s.expansions = { ...defaultBattle().expansions, ...s.expansions };
    return s;
  } catch {
    return defaultBattle();
  }
}
