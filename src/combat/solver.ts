// Exact battle solver.
//
// The battle is a finite game of chance. A state is the damage on every living ship (plus Lyra
// rerolls left). Damage only increases, so ordering each side's states by remaining HP makes
// the engagement phase a strict DAG except for the single "nobody changed this round" cycle,
// solved in closed form (x = a / (1 - b)) — and with 1-pass tree evaluation + scalar Newton
// when Lyra rerolls create piecewise-linear round values.
//
// Performance architecture:
// - Each group's multisets are restricted to damages reachable from the opponent's weapons and
//   sorted by ascending remaining HP, so rank 0 is always "all dead" and every hit strictly
//   decreases the side's integer index.
// - Activation decision trees are compiled into flat typed-array FastTrees (no rerolls) or
//   RerollTrees (Lyra), deduplicating identical option sets, pruning Pareto-dominated choices,
//   and sharing an incremental hit-step trie across all shooting groups and alive counts.
// - Engagement DP runs bottom-up in topological order with unit-stride L1-cache layout
//   (row-major for attacker shots, column-major for defender shots), followed by a
//   zero-allocation reverse-topological forward pass. Battles too big for that, or with a large
//   space that is partly unreachable (missile-only damage values), fall back to top-down memoization over the same compact trees.

import {
  binomialHitProbs,
  buildFlatGroup,
  buildGroupRankTrie,
  buildOneHitGraph,
  flattenRerollTree,
  FastTreeArena,
  FLAT_TABLE_MAX_SIDE,
  hasDice,
  HitEngine,
  lookupGroupRank,
  reachableDamages,
  SideCodec,
  sideHitDamages,
  sideName,
  UNCHANGED_FAST_TREE,
  UNCHANGED_REROLL_TREE,
  type FastTree,
  type FlatGroup,
  type FlatRerollTree,
  type GroupRankTrie,
  type OneHitGraph,
  type RerollChance,
  type RerollTree,
  type SideIdx,
} from './state';
import { DIE_COLOURS, DIE_DAMAGE, TooLargeError, type Battle, type BattleResult, type CombatProfile, type Side, type SurvivorOutcome } from './types';
import { solveHybrid } from './hybrid';
import { hasRift, riftDice, solveRiftBattle } from './rift';
import { damagedLimits, limitedMultisetCount, type FocusRule } from './focus';
import { hasRepair, solveRepairBattle } from './repair';

export const DEFAULT_STATE_LIMIT = 24_000_000;
/** Use dense Float64Arrays when the engagement value table fits in this many slots. */
const DENSE_MAX_SLOTS = 24_000_000;
/**
 * The same limit when only missiles can cause some damage values, so part of the dense space is
 * unreachable. Dense still wins there (it costs several times less per state), but a huge, mostly
 * unreachable space goes to the sparse solver.
 */
const DENSE_DIVERGENT_MAX_SLOTS = 4_000_000;
/** Max doubles allocated for opposing-side compact 1-hit DP tables (~96 MB). */
const FOE_OH_MAX_DOUBLES = 12_000_000;

export interface SolveOptions {
  stateLimit?: number;
  onProgress?: (states: number) => void;
  /** When true, fall back to Rao-Blackwellized hybrid Monte Carlo if the battle exceeds stateLimit. */
  allowApproximate?: boolean;
  /** Target sample count for the hybrid Monte Carlo fallback. */
  mcSamples?: number;
  /** Optional deterministic RNG seed for the hybrid Monte Carlo fallback. */
  mcSeed?: number;
  /** Skip survivor-distribution computation (returns `outcomes: []`) for faster win-odds previews. */
  oddsOnly?: boolean;
}

interface SolverOptions extends SolveOptions {
  /** Use dense arrays up to this many slots, instead of the usual limits. */
  denseSlots?: number;
}

export interface EndgameTable {
  /** Max ship counts included in the pre-solved exact table, per original group index on each side. */
  caps: [number[], number[]];
  /** Max rerolls included in the table per side. */
  R0: number;
  R1: number;
  /** Number of exact states pre-solved. */
  states: number;
  /** Exact attacker win probability if the current state fits inside the table, else null. */
  lookup(dmg0: number[][], dmg1: number[][], r0: number, r1: number, engageStep: number): number | null;
}

/**
 * Pre-solves a capped dense exact engagement table for Rao-Blackwellized Monte Carlo.
 * Returns null if the capped battle cannot be solved densely within `stateBudget`.
 */
export function buildEndgameTable(
  battle: Battle,
  caps: [number[], number[]],
  stateBudget: number,
): EndgameTable | null {
  const capped: Battle = {
    attacker: {
      ...battle.attacker,
      groups: battle.attacker.groups.map((g, i) => ({ profile: g.profile, count: caps[0][i] })),
    },
    defender: {
      ...battle.defender,
      groups: battle.defender.groups.map((g, i) => ({ profile: g.profile, count: caps[1][i] })),
    },
  };

  // Use the full battle's weapon damages so any damage value reached in the opening can be encoded.
  const dmgTo0 = sideHitDamages(battle.defender, 'all');
  const dmgTo1 = sideHitDamages(battle.attacker, 'all');

  const groups: FlatGroup[] = [];
  ([capped.attacker, capped.defender] as const).forEach((side, s) => {
    const enemyDmg = s === 0 ? dmgTo0 : dmgTo1;
    side.groups.forEach((g, i) => {
      if (g.count <= 0) return;
      groups.push(buildFlatGroup(s as SideIdx, i, g.profile, g.count, enemyDmg));
    });
  });

  const codecs: [SideCodec, SideCodec] = [
    new SideCodec(groups.filter((g) => g.side === 0)),
    new SideCodec(groups.filter((g) => g.side === 1)),
  ];
  const engines: [HitEngine, HitEngine] = [
    new HitEngine(codecs[1], capped.attacker.isNeutral),
    new HitEngine(codecs[0], capped.defender.isNeutral),
  ];
  const shared = new TreeStore(groups, codecs, engines, [capped.attacker, capped.defender]);

  // Canonical initiative order (defender wins ties; listed order within each side).
  const aOrder = groups.map((g, i) => ({ g, i })).filter((x) => x.g.side === 0).sort((a, b) => b.g.profile.initiative - a.g.profile.initiative || a.i - b.i).map((x) => x.i);
  const dOrder = groups.map((g, i) => ({ g, i })).filter((x) => x.g.side === 1).sort((a, b) => b.g.profile.initiative - a.g.profile.initiative || a.i - b.i).map((x) => x.i);
  const order = firingOrder(groups, aOrder, dOrder);
  const eOrd = order.filter((g) => hasDice(groups[g].profile.cannons));
  if (eOrd.length === 0) return null;

  const solver = new Solver(capped, groups, codecs, shared, [], eOrd, true, { stateLimit: stateBudget });
  const dense = solver.solveEngagementOnly();
  if (!dense) return null;

  const { val, prevShooter, states } = dense;
  const c0 = codecs[0];
  const c1 = codecs[1];
  const S0 = c0.size;
  const S1 = c1.size;
  const layerSize = S0 * S1;
  const R0 = capped.attacker.rerolls ?? 0;
  const R1 = capped.defender.rerolls ?? 0;
  const r0Stride = R0 + 1;

  // Map original group indices -> codec group indices.
  const mapSide = (c: SideCodec, origLen: number): Int32Array => {
    const m = new Int32Array(origLen).fill(-1);
    for (let i = 0; i < c.nGroups; i++) m[c.groups[i].index] = i;
    return m;
  };
  const map0 = mapSide(c0, battle.attacker.groups.length);
  const map1 = mapSide(c1, battle.defender.groups.length);
  const tries0: GroupRankTrie[] = c0.groups.map((fg) => buildGroupRankTrie(fg));
  const tries1: GroupRankTrie[] = c1.groups.map((fg) => buildGroupRankTrie(fg));

  const encodeSide = (c: SideCodec, map: Int32Array, tries: GroupRankTrie[], dmg: number[][], cap: number[]): number => {
    let idx = 0;
    for (let orig = 0; orig < dmg.length; orig++) {
      const ships = dmg[orig];
      if (ships.length > cap[orig]) return -1;
      const ci = map[orig];
      if (ci === -1) {
        if (ships.length > 0) return -1;
        continue;
      }
      if (ships.length === 0) continue;
      const r = lookupGroupRank(tries[ci], ships);
      if (r < 0) return -1;
      idx += r * c.radix[ci];
    }
    return idx;
  };

  return {
    caps,
    R0,
    R1,
    states,
    lookup(dmg0, dmg1, r0, r1, engageStep) {
      if (r0 > R0 || r1 > R1) return null;
      const s0 = encodeSide(c0, map0, tries0, dmg0, caps[0]);
      if (s0 < 0) return null;
      const s1 = encodeSide(c1, map1, tries1, dmg1, caps[1]);
      if (s1 < 0) return null;
      if (s0 === 0) return 0;
      if (s1 === 0) return 1;
      if ((c0.hasCannon[s0] | c1.hasCannon[s1]) === 0) return 0;
      const rl = r1 * r0Stride + r0;
      const idx = prevShooter[engageStep] === 0 ? rl * layerSize + s0 * S1 + s1 : rl * layerSize + s1 * S0 + s0;
      return val[engageStep][idx];
    },
  };
}

export function solveBattle(battle: Battle, opts: SolveOptions = {}): BattleResult {
  // Repair and Rift self-damage each break an assumption of the main solver, so they have their own.
  if (hasRepair(battle) || hasRift(battle)) {
    try {
      return (hasRepair(battle) ? solveRepairBattle : solveRiftBattle)(battle, {
        stateLimit: opts.stateLimit,
        onProgress: opts.onProgress,
        oddsOnly: opts.oddsOnly,
      });
    } catch (err) {
      if (err instanceof TooLargeError && opts.allowApproximate) {
        return solveHybrid(battle, opts);
      }
      throw err;
    }
  }
  try {
    return solveBattleExact(battle, opts);
  } catch (err) {
    if (err instanceof TooLargeError && opts.allowApproximate) {
      return solveHybrid(battle, opts);
    }
    throw err;
  }
}

export function multisetCount(count: number, numDamages: number): number {
  // Number of multisets of size 0..count from numDamages distinct damage values = C(count + numDamages, numDamages)
  const n = count + numDamages;
  const k = Math.min(count, numDamages);
  let res = 1;
  for (let i = 1; i <= k; i++) res = (res * (n - k + i)) / i;
  return Math.round(res);
}

function solveBattleExact(battle: Battle, opts: SolveOptions = {}): BattleResult {
  const limit = opts.stateLimit ?? DEFAULT_STATE_LIMIT;
  const dmgTo0 = sideHitDamages(battle.defender, 'all');
  const dmgTo1 = sideHitDamages(battle.attacker, 'all');
  const cannonTo0 = sideHitDamages(battle.defender, 'cannons');
  const cannonTo1 = sideHitDamages(battle.attacker, 'cannons');

  // Fast pre-check before enumerating multisets: if both sides have cannons that generate all
  // reachable damages and the guaranteed reachable state lower bound exceeds `limit`, abort immediately.
  if (cannonTo0.length > 0 && cannonTo1.length > 0) {
    let canGenAll = true;
    let s0Total = 1;
    let s0NoCan = 1;
    let s1Total = 1;
    let s1NoCan = 1;
    let ne = 0;
    for (const g of battle.attacker.groups) {
      if (g.count <= 0) continue;
      const dAll = reachableDamages(g.profile.hull, dmgTo0).length;
      const dCan = reachableDamages(g.profile.hull, cannonTo0).length;
      if (dAll !== dCan) canGenAll = false;
      const m = multisetCount(g.count, dAll);
      s0Total *= m;
      if (hasDice(g.profile.cannons)) ne++;
      else s0NoCan *= m;
    }
    for (const g of battle.defender.groups) {
      if (g.count <= 0) continue;
      const dAll = reachableDamages(g.profile.hull, dmgTo1).length;
      const dCan = reachableDamages(g.profile.hull, cannonTo1).length;
      if (dAll !== dCan) canGenAll = false;
      const m = multisetCount(g.count, dAll);
      s1Total *= m;
      if (hasDice(g.profile.cannons)) ne++;
      else s1NoCan *= m;
    }
    if (canGenAll && ne > 0) {
      const nR = ((battle.attacker.rerolls ?? 0) + 1) * ((battle.defender.rerolls ?? 0) + 1);
      // Every pair where both sides still have at least one living cannon ship is guaranteed reachable.
      const minReachable = (s0Total - s0NoCan) * (s1Total - s1NoCan) * nR * ne;
      if (minReachable > limit) throw new TooLargeError(limit);
    }
  }

  const groups: FlatGroup[] = [];
  ([battle.attacker, battle.defender] as const).forEach((side, s) => {
    const enemyDmg = s === 0 ? dmgTo0 : dmgTo1;
    side.groups.forEach((g, i) => {
      if (g.count <= 0) return;
      groups.push(buildFlatGroup(s as SideIdx, i, g.profile, g.count, enemyDmg));
    });
  });

  // Check whether cannon damages alone generate all reachable multiset damages on both sides.
  let cannonGeneratesAll = true;
  for (const g of groups) {
    const allDmg = g.side === 0 ? dmgTo0 : dmgTo1;
    const canDmg = g.side === 0 ? cannonTo0 : cannonTo1;
    if (allDmg.length === 0) continue;
    if (canDmg.length === 0) {
      cannonGeneratesAll = false;
      break;
    }
    const rAll = reachableDamages(g.profile.hull, allDmg);
    const rCan = reachableDamages(g.profile.hull, canDmg);
    if (rAll.length !== rCan.length) {
      cannonGeneratesAll = false;
      break;
    }
  }

  const codecs: [SideCodec, SideCodec] = [
    new SideCodec(groups.filter((g) => g.side === 0)),
    new SideCodec(groups.filter((g) => g.side === 1)),
  ];
  const engines: [HitEngine, HitEngine] = [
    new HitEngine(codecs[1], battle.attacker.isNeutral),
    new HitEngine(codecs[0], battle.defender.isNeutral),
  ];
  return solveOrders(battle, groups, codecs, engines, cannonGeneratesAll, opts);
}

export type FocusOptions = SolveOptions & Pick<FocusRule, 'onlySide' | 'workLimit'>;

/** The damage values a ship can have. Rift weapons can also hurt the ships that fire them, by 1 at a time. */
function shipDamages(p: CombatProfile, enemyHits: number[]): number {
  const hits = riftDice(p) > 0 && !enemyHits.includes(1) ? [1, ...enemyHits] : enemyHits;
  return hits.length === 0 ? 1 : reachableDamages(p.hull, hits, p.hull > 0 ? p.repair : 0).length;
}

/**
 * The size of a battle for `solveFocused`: its states over all firing orders, counted as the solver it goes to counts
 * them, and whether the limit leaves any out.
 */
export function focusedSize(battle: Battle, maxDamaged: number, onlySide?: FocusOptions['onlySide']): { states: number; orders: number; complete: boolean } {
  const limits = damagedLimits(battle, { maxDamaged, onlySide });
  const groups: { side: SideIdx; profile: CombatProfile }[] = [];
  let states = ((battle.attacker.rerolls ?? 0) + 1) * ((battle.defender.rerolls ?? 0) + 1);
  let complete = true;
  for (const s of [0, 1] as const) {
    const [side, enemy] = s === 0 ? [battle.attacker, battle.defender] : [battle.defender, battle.attacker];
    const enemyHits = sideHitDamages(enemy, 'all');
    let wide = 1;
    for (const g of side.groups) {
      if (g.count <= 0) continue;
      groups.push({ side: s, profile: g.profile });
      const unhurt = enemyHits.length === 0 && riftDice(g.profile) === 0;
      const all = unhurt ? 2 : multisetCount(g.count, shipDamages(g.profile, enemyHits));
      const kept = unhurt ? 2 : limitedMultisetCount(g.count, shipDamages(g.profile, enemyHits), limits[s]);
      wide *= all;
      states *= kept;
      if (kept < all) complete = false;
    }
    if (wide > FLAT_TABLE_MAX_SIDE) states = Infinity; // hits are applied in tables of the unlimited side
  }
  // The Rift solver counts positions, the others positions at each activation.
  if (hasRepair(battle) || !hasRift(battle)) states *= groups.filter((g) => isArmed(g.profile, 'cannons')).length;
  const { aOrders, dOrders } = ordersToTry(battle, groups);
  const orders = new Set(dOrders.flatMap((d) => aOrders.map((a) => orderKey(groups, firingOrder(groups, a, d)))));
  return { states: states * orders.size, orders: orders.size, complete };
}

const isArmed = (p: CombatProfile, kind: 'missiles' | 'cannons') => hasDice(p[kind]) || (kind === 'cannons' && riftDice(p) > 0);

/** Battles with Rift weapons have more to work out per state: from about here on they can take seconds. */
const RIFT_SLOW_STATES = 10_000;
/** Battles with repair (Morph Shield) take longer per state than plain battles: show a quick estimate first above this. */
const REPAIR_SLOW_STATES = 250_000;

/**
 * Whether an exact solve would take long, often only to find that the battle has too many states. Battles with Rift
 * weapons or large repair battles are slow by nature. Others are when their tables would be too big, so that states are looked up one by one.
 */
export function exactIsSlow(battle: Battle): boolean {
  const { states, orders } = focusedSize(battle, Infinity);
  if (hasRift(battle)) return states > RIFT_SLOW_STATES;
  if (hasRepair(battle)) return states > REPAIR_SLOW_STATES;
  const missileOnly = ([battle.attacker, battle.defender] as const).some((side, s) => {
    const damages = sideHitDamages(side, 'all'), byCannon = sideHitDamages(side, 'cannons');
    const enemy = s === 0 ? battle.defender : battle.attacker;
    return enemy.groups.some(
      ({ profile: { hull }, count }) => count > 0 && reachableDamages(hull, damages).length !== reachableDamages(hull, byCannon).length,
    );
  });
  return states / orders > (missileOnly ? DENSE_DIVERGENT_MAX_SLOTS : DENSE_MAX_SLOTS);
}

/**
 * Solves the battle with one rule added: a player's shots leave at most `maxDamaged` damaged ships in each enemy
 * group. That is close to optimal play and has far fewer states.
 */
export function solveFocused(battle: Battle, maxDamaged: 1 | 2, { onlySide, workLimit, ...opts }: FocusOptions = {}): BattleResult {
  const { states, complete } = focusedSize(battle, maxDamaged, onlySide);
  const finish = (r: BattleResult): BattleResult => (complete ? r : { ...r, approximate: { method: 'focused', maxDamaged } });
  if (states === Infinity) throw new TooLargeError(opts.stateLimit ?? DEFAULT_STATE_LIMIT);
  if (hasRepair(battle)) return finish(solveRepairBattle(battle, { ...opts, maxDamaged, onlySide, workLimit }));
  if (hasRift(battle)) return finish(solveRiftBattle(battle, { ...opts, maxDamaged, onlySide, workLimit }));

  const limit = opts.stateLimit ?? DEFAULT_STATE_LIMIT;
  if (states > limit) throw new TooLargeError(limit);

  const limits = damagedLimits(battle, { maxDamaged, onlySide });
  const groups: FlatGroup[] = [];
  const codecs: SideCodec[] = [];
  const wide: SideCodec[] = [];
  let cannonGeneratesAll = true;
  for (const s of [0, 1] as const) {
    const [side, enemy] = s === 0 ? [battle.attacker, battle.defender] : [battle.defender, battle.attacker];
    const damages = sideHitDamages(enemy, 'all');
    const byCannon = sideHitDamages(enemy, 'cannons');
    const mine: FlatGroup[] = [];
    const mineWide: FlatGroup[] = [];
    side.groups.forEach((g, i) => {
      if (g.count <= 0) return;
      const group = buildFlatGroup(s, i, g.profile, g.count, damages, 0, limits[s]);
      mine.push(group);
      const rAll = damages.length === 0 ? 1 : reachableDamages(g.profile.hull, damages).length;
      mineWide.push(rAll <= 1 || g.count <= limits[s] ? group : buildFlatGroup(s, i, g.profile, g.count, damages, 0, Infinity, false));
      if (damages.length > 0 && (byCannon.length === 0 || rAll !== reachableDamages(g.profile.hull, byCannon).length))
        cannonGeneratesAll = false;
    });
    groups.push(...mine);
    codecs.push(new SideCodec(mine));
    wide.push(mineWide.every((g, i) => g === mine[i]) ? codecs[s] : new SideCodec(mineWide));
  }
  const engines: [HitEngine, HitEngine] = [
    new HitEngine(codecs[1], battle.attacker.isNeutral, false, wide[1]),
    new HitEngine(codecs[0], battle.defender.isNeutral, false, wide[0]),
  ];
  return finish(solveOrders(battle, groups, codecs as [SideCodec, SideCodec], engines, cannonGeneratesAll, {
    ...opts,
    stateLimit: limit,
    denseSlots: limit,
  }));
}

/** The orders each side may choose from for its tied groups; only the listed ones when there are too many. */
function ordersToTry(battle: Battle, groups: { side: SideIdx; profile: CombatProfile }[]) {
  const attackerOrders = tieOrders(groups, 0, battle.attacker.isNeutral);
  const defenderOrders = tieOrders(groups, 1, battle.defender.isNeutral);
  const tooMany = attackerOrders.length * defenderOrders.length > 24;
  return {
    aOrders: tooMany ? attackerOrders.slice(0, 1) : attackerOrders,
    dOrders: tooMany ? defenderOrders.slice(0, 1) : defenderOrders,
  };
}

/** Firing orders with the same key play out the same. */
function orderKey(groups: { profile: CombatProfile }[], order: number[]): string {
  const armed = (kind: 'missiles' | 'cannons') => order.filter((g) => isArmed(groups[g].profile, kind)).join(',');
  return armed('missiles') + '|' + armed('cannons');
}

/** Solves the battle for every order tied groups may fire in, and picks the one both sides settle on. */
function solveOrders(
  battle: Battle,
  groups: FlatGroup[],
  codecs: [SideCodec, SideCodec],
  engines: [HitEngine, HitEngine],
  cannonGeneratesAll: boolean,
  opts: SolverOptions,
): BattleResult {
  const shared = new TreeStore(groups, codecs, engines, [battle.attacker, battle.defender]);
  const { aOrders, dOrders } = ordersToTry(battle, groups);

  // Defender commits to a tie order first; the attacker responds.
  const orderCache = new Map<string, BattleResult>();
  let best: BattleResult | null = null;
  for (const dOrder of dOrders) {
    let bestForAttacker: BattleResult | null = null;
    for (const aOrder of aOrders) {
      const order = firingOrder(groups, aOrder, dOrder);
      const mOrd = order.filter((g) => hasDice(groups[g].profile.missiles));
      const eOrd = order.filter((g) => hasDice(groups[g].profile.cannons));
      const key = orderKey(groups, order);
      let r = orderCache.get(key);
      if (!r) {
        r = new Solver(battle, groups, codecs, shared, mOrd, eOrd, cannonGeneratesAll, opts).run();
        orderCache.set(key, r);
      }
      if (!bestForAttacker || r.attackerWin > bestForAttacker.attackerWin) bestForAttacker = r;
    }
    if (!best || bestForAttacker!.attackerWin < best.attackerWin) best = bestForAttacker;
  }
  return best!;
}

/** Shared activation tree cache (reused across tie-order solves of the same battle). */
export class TreeStore {
  readonly arena = new FastTreeArena();
  private groups: FlatGroup[];
  private codecs: [SideCodec, SideCodec];
  private engines: [HitEngine, HitEngine];
  private sides: [Side, Side];
  /** Arena tree IDs: Int32Array(ec.size) filled with -1 (unbuilt), shared by roll signature. */
  private arenaCannonRows: ((Int32Array | null)[] | null)[];
  private arenaMissileRows: ((Int32Array | null)[] | null)[];
  private arenaBySig = new Map<string, Int32Array>();
  /** Fallback object cache for huge non-flat sides (and sparse mode). */
  private fastCannonRows: (((FastTree | undefined)[] | Map<number, FastTree>)[] | null)[];
  private fastMissileRows: (((FastTree | undefined)[] | Map<number, FastTree>)[] | null)[];
  private bySig = new Map<string, (FastTree | undefined)[] | Map<number, FastTree>>();
  private rerollCache = new Map<string, RerollTree>();
  /** Flattened engagement reroll trees: [group][alive * (max rerolls + 1) + rerolls][enemy]. */
  private flatRerolls: (FlatRerollTree | undefined)[][][] = [];
  private oneHitGraphs: (OneHitGraph | undefined)[][] = [[], []];

  constructor(groups: FlatGroup[], codecs: [SideCodec, SideCodec], engines: [HitEngine, HitEngine], sides: [Side, Side]) {
    this.groups = groups;
    this.codecs = codecs;
    this.engines = engines;
    this.sides = sides;
    const makeArenaRows = (kind: 'cannons' | 'missiles') =>
      groups.map((g) => {
        const d = g.profile[kind];
        if (!hasDice(d)) return null;
        const ec = codecs[1 - g.side];
        if (!ec.hasFlatTables) return null;
        const rows: (Int32Array | null)[] = new Array(g.count + 1);
        rows[0] = null;
        for (let alive = 1; alive <= g.count; alive++) {
          const sig = `${g.side}|${g.profile.computer}|${alive * d.yellow},${alive * d.orange},${alive * d.blue},${alive * d.red}`;
          let row = this.arenaBySig.get(sig);
          if (!row) {
            row = new Int32Array(ec.size).fill(-1);
            row[0] = 0;
            this.arenaBySig.set(sig, row);
          }
          rows[alive] = row;
        }
        return rows;
      });
    this.arenaCannonRows = makeArenaRows('cannons');
    this.arenaMissileRows = makeArenaRows('missiles');

    const makeRows = (kind: 'cannons' | 'missiles') =>
      groups.map((g) => {
        const d = g.profile[kind];
        if (!hasDice(d)) return null;
        const ec = codecs[1 - g.side];
        const rows: ((FastTree | undefined)[] | Map<number, FastTree>)[] = new Array(g.count + 1);
        for (let alive = 1; alive <= g.count; alive++) {
          const sig = `${g.side}|${g.profile.computer}|${alive * d.yellow},${alive * d.orange},${alive * d.blue},${alive * d.red}`;
          let row = this.bySig.get(sig);
          if (!row) {
            row = ec.hasFlatTables ? new Array(ec.size) : new Map();
            this.bySig.set(sig, row);
          }
          rows[alive] = row;
        }
        return rows;
      });
    this.fastCannonRows = makeRows('cannons');
    this.fastMissileRows = makeRows('missiles');
  }

  getOneHitGraph(enemySide: SideIdx, dmg: number): OneHitGraph {
    let g = this.oneHitGraphs[enemySide][dmg];
    if (!g) {
      g = buildOneHitGraph(this.codecs[enemySide], dmg);
      this.oneHitGraphs[enemySide][dmg] = g;
    }
    return g;
  }

  /** Pre-build all arena tree IDs for group `g`'s cannons across alive = 1..count, enemy = 1..S-1. */
  ensureArenaCannonGroup(g: number): (Int32Array | null)[] {
    const rows = this.arenaCannonRows[g]!;
    const group = this.groups[g];
    const ec = this.codecs[1 - group.side];
    const engine = this.engines[group.side];
    const splitter = !!this.sides[group.side].antimatterSplitter;
    for (let alive = 1; alive <= group.count; alive++) {
      const row = rows[alive]!;
      for (let e = 1; e < ec.size; e++) {
        if (row[e] === -1) {
          row[e] = engine.buildFastTreeInArena(this.arena, group, 'cannons', alive, e, splitter);
        }
      }
    }
    return rows;
  }

  getArenaId(g: number, kind: 'cannons' | 'missiles', alive: number, enemyIdx: number): number {
    if (alive === 0 || enemyIdx === 0) return 0;
    const row = (kind === 'cannons' ? this.arenaCannonRows : this.arenaMissileRows)[g]![alive]!;
    let id = row[enemyIdx];
    if (id === -1) {
      const group = this.groups[g];
      id = this.engines[group.side].buildFastTreeInArena(
        this.arena,
        group,
        kind,
        alive,
        enemyIdx,
        !!this.sides[group.side].antimatterSplitter,
      );
      row[enemyIdx] = id;
    }
    return id;
  }

  getFast(g: number, kind: 'cannons' | 'missiles', alive: number, enemyIdx: number): FastTree {
    if (alive === 0 || enemyIdx === 0) return UNCHANGED_FAST_TREE;
    const row = (kind === 'cannons' ? this.fastCannonRows : this.fastMissileRows)[g]![alive];
    const group = this.groups[g];
    if (Array.isArray(row)) {
      let t = row[enemyIdx];
      if (!t) {
        t = this.engines[group.side].buildFastTree(group, kind, alive, enemyIdx, !!this.sides[group.side].antimatterSplitter);
        row[enemyIdx] = t;
      }
      return t;
    }
    let t = row.get(enemyIdx);
    if (!t) {
      t = this.engines[group.side].buildFastTree(group, kind, alive, enemyIdx, !!this.sides[group.side].antimatterSplitter);
      row.set(enemyIdx, t);
    }
    return t;
  }

  /** Cannon reroll trees by enemy state for one (group, alive, rerolls); fill via getFlatReroll. */
  flatRerollRow(g: number, alive: number, rerolls: number, maxRerolls: number): (FlatRerollTree | undefined)[] {
    const rows = (this.flatRerolls[g] ??= []);
    return (rows[alive * (maxRerolls + 1) + rerolls] ??= new Array(this.codecs[1 - this.groups[g].side].size));
  }

  getFlatReroll(row: (FlatRerollTree | undefined)[], g: number, alive: number, enemyIdx: number, rerolls: number): FlatRerollTree {
    return (row[enemyIdx] ??= flattenRerollTree(this.getReroll(g, 'cannons', alive, enemyIdx, rerolls), rerolls));
  }

  getReroll(g: number, kind: 'cannons' | 'missiles', alive: number, enemyIdx: number, rerolls: number): RerollTree {
    if (alive === 0 || enemyIdx === 0) return UNCHANGED_REROLL_TREE;
    const key = g + kind[0] + alive + ':' + enemyIdx + ':' + rerolls;
    let t = this.rerollCache.get(key);
    if (!t) {
      const group = this.groups[g];
      t = this.engines[group.side].buildRerollTree(
        group,
        kind,
        alive,
        enemyIdx,
        rerolls,
        !!this.sides[group.side].antimatterSplitter,
      );
      this.rerollCache.set(key, t);
    }
    return t;
  }
}

/** Evaluate every slot and gamble of `t` once. bases[r]: V offset of the shooter's row with r rerolls left. */
function evalRerollSlots(
  t: FlatRerollTree,
  V: Float64Array,
  bases: Int32Array,
  shooter: SideIdx,
  slotVal: Float64Array,
  chanceVal: Float64Array,
) {
  const { slotAfter, slotOff, slotEnemies, chanceOff, chanceSlot, chanceProb } = t;
  for (let i = 0, k = 0; i < slotAfter.length; i++) {
    const base = bases[slotAfter[i]];
    const end = slotOff[i + 1];
    let best = V[base + slotEnemies[k]];
    if (shooter === 0) {
      for (k++; k < end; k++) {
        const v = V[base + slotEnemies[k]];
        if (v > best) best = v;
      }
    } else {
      for (k++; k < end; k++) {
        const v = V[base + slotEnemies[k]];
        if (v < best) best = v;
      }
    }
    slotVal[i] = best;
  }
  for (let i = 0, k = 0; i + 1 < chanceOff.length; i++) {
    let a = 0;
    for (const end = chanceOff[i + 1]; k < end; k++) a += chanceProb[k] * slotVal[chanceSlot[k]];
    chanceVal[i] = a;
  }
}

/** All orderings a side may choose for its groups that are tied on initiative. */
export function tieOrders(groups: { side: SideIdx; profile: CombatProfile }[], side: SideIdx, isNeutral: boolean): number[][] {
  const mine = groups.map((g, i) => ({ g, i })).filter((x) => x.g.side === side);
  // Neutral ships don't choose: groups with the same initiative fire as listed.
  if (isNeutral) return [mine.sort((a, b) => b.g.profile.initiative - a.g.profile.initiative).map((x) => x.i)];
  const byInit = new Map<number, number[]>();
  for (const x of mine) {
    const list = byInit.get(x.g.profile.initiative) ?? [];
    list.push(x.i);
    byInit.set(x.g.profile.initiative, list);
  }
  let orders: number[][] = [[]];
  for (const init of [...byInit.keys()].sort((a, b) => b - a)) {
    const perms = permutations(byInit.get(init)!);
    orders = orders.flatMap((o) => perms.map((p) => [...o, ...p]));
  }
  return orders;
}

function permutations<T>(xs: T[]): T[][] {
  if (xs.length <= 1) return [xs];
  return xs.flatMap((x, i) => permutations([...xs.slice(0, i), ...xs.slice(i + 1)]).map((p) => [x, ...p]));
}

/** Merge both sides' orders by initiative; ties between sides go to the defender. */
export function firingOrder(groups: { profile: CombatProfile }[], aOrder: number[], dOrder: number[]): number[] {
  const out: number[] = [];
  let i = 0;
  let j = 0;
  while (i < aOrder.length || j < dOrder.length) {
    if (j >= dOrder.length) out.push(aOrder[i++]);
    else if (i >= aOrder.length) out.push(dOrder[j++]);
    else if (groups[aOrder[i]].profile.initiative > groups[dOrder[j]].profile.initiative) out.push(aOrder[i++]);
    else out.push(dOrder[j++]);
  }
  return out;
}

// ---------- FastTree / RerollChance evaluation helpers (monomorphic, zero-allocation) ----------

function evalFastMax(t: FastTree, V: Float64Array, base: number): number {
  let a = 0;
  const fp = t.forcedProb;
  const fe = t.forcedEnemy;
  for (let i = 0; i < fp.length; i++) a += fp[i] * V[base + fe[i]];
  const cp = t.choiceProb;
  const co = t.choiceOffsets;
  const ce = t.choiceEnemies;
  for (let i = 0; i < cp.length; i++) {
    let k = co[i];
    const end = co[i + 1];
    let best = V[base + ce[k]];
    for (k++; k < end; k++) {
      const v = V[base + ce[k]];
      if (v > best) best = v;
    }
    a += cp[i] * best;
  }
  return a;
}

function evalFastMin(t: FastTree, V: Float64Array, base: number): number {
  let a = 0;
  const fp = t.forcedProb;
  const fe = t.forcedEnemy;
  for (let i = 0; i < fp.length; i++) a += fp[i] * V[base + fe[i]];
  const cp = t.choiceProb;
  const co = t.choiceOffsets;
  const ce = t.choiceEnemies;
  for (let i = 0; i < cp.length; i++) {
    let k = co[i];
    const end = co[i + 1];
    let best = V[base + ce[k]];
    for (k++; k < end; k++) {
      const v = V[base + ce[k]];
      if (v < best) best = v;
    }
    a += cp[i] * best;
  }
  return a;
}

function evalChanceDense(t: RerollChance, V: Float64Array, base: number, shooter: SideIdx): number {
  let a = 0;
  const fp = t.forcedProb;
  const fe = t.forcedEnemy;
  for (let i = 0; i < fp.length; i++) a += fp[i] * V[base + fe[i]];
  const cp = t.choiceProb;
  const co = t.choiceOffsets;
  const ce = t.choiceEnemies;
  if (shooter === 0) {
    for (let i = 0; i < cp.length; i++) {
      let k = co[i];
      const end = co[i + 1];
      let best = V[base + ce[k]];
      for (k++; k < end; k++) {
        const v = V[base + ce[k]];
        if (v > best) best = v;
      }
      a += cp[i] * best;
    }
  } else {
    for (let i = 0; i < cp.length; i++) {
      let k = co[i];
      const end = co[i + 1];
      let best = V[base + ce[k]];
      for (k++; k < end; k++) {
        const v = V[base + ce[k]];
        if (v < best) best = v;
      }
      a += cp[i] * best;
    }
  }
  return a;
}

function evalChanceFn(t: FastTree | RerollChance, shooter: SideIdx, valOf: (e: number) => number): number {
  let a = 0;
  const fp = t.forcedProb;
  const fe = t.forcedEnemy;
  for (let i = 0; i < fp.length; i++) a += fp[i] * valOf(fe[i]);
  const cp = t.choiceProb;
  const co = t.choiceOffsets;
  const ce = t.choiceEnemies;
  if (shooter === 0) {
    for (let i = 0; i < cp.length; i++) {
      let k = co[i];
      const end = co[i + 1];
      let best = valOf(ce[k]);
      for (k++; k < end; k++) {
        const v = valOf(ce[k]);
        if (v > best) best = v;
      }
      a += cp[i] * best;
    }
  } else {
    for (let i = 0; i < cp.length; i++) {
      let k = co[i];
      const end = co[i + 1];
      let best = valOf(ce[k]);
      for (k++; k < end; k++) {
        const v = valOf(ce[k]);
        if (v < best) best = v;
      }
      a += cp[i] * best;
    }
  }
  return a;
}

function bestOfEnemiesDense(enemies: Int32Array, V: Float64Array, base: number, shooter: SideIdx): number {
  let best = V[base + enemies[0]];
  if (shooter === 0) {
    for (let i = 1; i < enemies.length; i++) {
      const v = V[base + enemies[i]];
      if (v > best) best = v;
    }
  } else {
    for (let i = 1; i < enemies.length; i++) {
      const v = V[base + enemies[i]];
      if (v < best) best = v;
    }
  }
  return best;
}

function bestEnemyIndexDense(enemies: Int32Array, V: Float64Array, base: number, shooter: SideIdx): number {
  let bestE = enemies[0];
  let bestVal = V[base + bestE];
  if (shooter === 0) {
    for (let i = 1; i < enemies.length; i++) {
      const e = enemies[i];
      const v = V[base + e];
      if (v > bestVal + 1e-15) {
        bestVal = v;
        bestE = e;
      }
    }
  } else {
    for (let i = 1; i < enemies.length; i++) {
      const e = enemies[i];
      const v = V[base + e];
      if (v < bestVal - 1e-15) {
        bestVal = v;
        bestE = e;
      }
    }
  }
  return bestE;
}

function bestOfEnemiesFn(enemies: Int32Array, shooter: SideIdx, valOf: (e: number) => number): number {
  let best = valOf(enemies[0]);
  if (shooter === 0) {
    for (let i = 1; i < enemies.length; i++) {
      const v = valOf(enemies[i]);
      if (v > best) best = v;
    }
  } else {
    for (let i = 1; i < enemies.length; i++) {
      const v = valOf(enemies[i]);
      if (v < best) best = v;
    }
  }
  return best;
}

function bestEnemyIndexFn(enemies: Int32Array, shooter: SideIdx, valOf: (e: number) => number): number {
  let bestE = enemies[0];
  let bestVal = valOf(bestE);
  if (shooter === 0) {
    for (let i = 1; i < enemies.length; i++) {
      const e = enemies[i];
      const v = valOf(e);
      if (v > bestVal + 1e-15) {
        bestVal = v;
        bestE = e;
      }
    }
  } else {
    for (let i = 1; i < enemies.length; i++) {
      const e = enemies[i];
      const v = valOf(e);
      if (v < bestVal - 1e-15) {
        bestVal = v;
        bestE = e;
      }
    }
  }
  return bestE;
}

interface OneHitStep {
  dicePerShip: number;
  mult: number;
  maxLayers: number;
  nbrOff: Int32Array;
  nbrIdx: Int32Array;
  probsByAlive: Float64Array[];
  F: Float64Array;
}

interface FoeOneHitPlan {
  dmg: number;
  maxHits: number;
  pStay: Float64Array;
  hitProb: (Float64Array | null)[];
  perm: Int32Array;
  permAl: Uint8Array;
  lenByH: Int32Array;
}

class Solver {
  private groups: FlatGroup[];
  private codecs: [SideCodec, SideCodec];
  private shared: TreeStore;
  private sides: [Side, Side];
  private local: Int32Array;
  private missileOrder: number[];
  private engageOrder: number[];
  private engageSide: Int8Array;
  private engageLocal: Int32Array;
  private nextIdx: Int32Array;
  private prevShooter: Int8Array;
  /** Major side layout of denseVal[j] (0 = s0*S1+s1, 1 = s1*S0+s0). Defaults to prevShooter[j]. */
  private layoutMajor: Int8Array;
  private R0: number;
  private R1: number;
  private S0: number;
  private S1: number;
  private nR: number;
  private layerSize: number;
  private side0HasCannons: boolean;
  private side1HasCannons: boolean;
  private useDense: boolean;
  private limit: number;
  private opts: SolverOptions;

  // Engagement value storage (either dense unit-stride arrays or sparse map)
  private denseVal: Float64Array[] | null = null;
  private sparseEngage = new Map<number | string, number>();
  private missileMemo = new Map<number | string, number>();
  private safeKey: boolean;
  private statesSolved = 0;
  private nextProgress = 20000;

  constructor(
    battle: Battle,
    groups: FlatGroup[],
    codecs: [SideCodec, SideCodec],
    shared: TreeStore,
    missileOrder: number[],
    engageOrder: number[],
    cannonGeneratesAll: boolean,
    opts: SolverOptions,
  ) {
    this.groups = groups;
    this.codecs = codecs;
    this.shared = shared;
    this.sides = [battle.attacker, battle.defender];
    this.local = new Int32Array(groups.length);
    for (let g = 0; g < groups.length; g++) {
      this.local[g] = codecs[groups[g].side].groups.indexOf(groups[g]);
    }
    this.missileOrder = missileOrder;
    this.engageOrder = engageOrder;
    const ne = engageOrder.length;
    this.engageSide = new Int8Array(ne);
    this.engageLocal = new Int32Array(ne);
    this.nextIdx = new Int32Array(ne);
    this.prevShooter = new Int8Array(ne);
    let has0 = false;
    let has1 = false;
    for (let j = 0; j < ne; j++) {
      const g = engageOrder[j];
      const s = groups[g].side;
      this.engageSide[j] = s;
      this.engageLocal[j] = this.local[g];
      this.nextIdx[j] = j + 1 === ne ? 0 : j + 1;
      if (s === 0) has0 = true;
      else has1 = true;
    }
    for (let j = 0; j < ne; j++) {
      this.prevShooter[j] = this.engageSide[(j - 1 + ne) % ne];
    }
    this.layoutMajor = Int8Array.from(this.prevShooter);
    this.side0HasCannons = has0;
    this.side1HasCannons = has1;
    this.R0 = battle.attacker.rerolls ?? 0;
    this.R1 = battle.defender.rerolls ?? 0;
    this.S0 = codecs[0].size;
    this.S1 = codecs[1].size;
    this.nR = (this.R0 + 1) * (this.R1 + 1);
    this.layerSize = this.S0 * this.S1;
    this.limit = opts.stateLimit ?? DEFAULT_STATE_LIMIT;
    this.opts = opts;

    const maxAct = Math.max(ne, missileOrder.length, 1);
    this.safeKey = this.S0 * this.S1 * this.nR * (maxAct + 1) < Number.MAX_SAFE_INTEGER / 2;

    // Decide whether to run dense bottom-up DP for the engagement phase.
    let useDense = false;
    if (has0 && has1 && codecs[0].hasFlatTables && codecs[1].hasFlatTables) {
      const totalSlots = this.layerSize * this.nR * ne;
      if (totalSlots <= (this.opts.denseSlots ?? (cannonGeneratesAll ? DENSE_MAX_SLOTS : DENSE_DIVERGENT_MAX_SLOTS))) {
        let noC0 = 0;
        let noC1 = 0;
        const hc0 = codecs[0].hasCannon;
        const hc1 = codecs[1].hasCannon;
        for (let s0 = 1; s0 < this.S0; s0++) if (hc0[s0] === 0) noC0++;
        for (let s1 = 1; s1 < this.S1; s1++) if (hc1[s1] === 0) noC1++;
        const nonStalemate = ((this.S0 - 1) * (this.S1 - 1) - noC0 * noC1) * this.nR * ne;
        if (nonStalemate <= this.limit) useDense = true;
      }
    }
    this.useDense = useDense;
  }

  /** Pre-solve dense engagement values only (used by Rao-Blackwellized endgame tables). */
  solveEngagementOnly(): { val: Float64Array[]; prevShooter: Int8Array; states: number } | null {
    if (!this.useDense) return null;
    this.solveEngagementDense();
    return { val: this.denseVal!, prevShooter: this.layoutMajor, states: this.statesSolved };
  }

  run(): BattleResult {
    const fresh0 = this.codecs[0].fresh;
    const fresh1 = this.codecs[1].fresh;

    if (this.useDense) this.solveEngagementDense();

    const attackerWin =
      this.missileOrder.length > 0
        ? this.missileValue(fresh0, fresh1, this.R0, this.R1, 0)
        : this.engageValue(fresh0, fresh1, this.R0, this.R1, 0);

    const outcomes = this.opts.oddsOnly
      ? []
      : this.useDense
        ? this.forwardDense(fresh0, fresh1)
        : this.forwardSparse(fresh0, fresh1);

    return {
      attackerWin,
      defenderWin: 1 - attackerWin,
      outcomes,
      states: this.statesSolved,
      firingOrder: this.engageOrder.map((g) => sideName(this.groups[g].side) + ': ' + this.groups[g].profile.label),
      order: {
        missiles: this.missileOrder.map((g) => ({ side: this.groups[g].side, index: this.groups[g].index })),
        cannons: this.engageOrder.map((g) => ({ side: this.groups[g].side, index: this.groups[g].index })),
      },
    };
  }

  private countState(delta: number) {
    this.statesSolved += delta;
    if (this.statesSolved > this.limit) throw new TooLargeError(this.limit);
    if (this.opts.onProgress && this.statesSolved >= this.nextProgress) {
      this.opts.onProgress(this.statesSolved);
      this.nextProgress = this.statesSolved + 20000;
    }
  }

  private stateNum(s0: number, s1: number, r0: number, r1: number): number | string {
    if (this.safeKey) return s0 + this.S0 * (s1 + this.S1 * (r0 + (this.R0 + 1) * r1));
    return `${s0}:${s1}:${r0}:${r1}`;
  }

  private slotKey(s0: number, s1: number, r0: number, r1: number, slot: number, stride: number): number | string {
    if (this.safeKey) return (s0 + this.S0 * (s1 + this.S1 * (r0 + (this.R0 + 1) * r1))) * stride + slot;
    return `${s0}:${s1}:${r0}:${r1}:${slot}`;
  }

  private denseIndex(j: number, s0: number, s1: number, rl: number): number {
    return this.layoutMajor[j] === 0 ? rl * this.layerSize + s0 * this.S1 + s1 : rl * this.layerSize + s1 * this.S0 + s0;
  }

  // ---------- Dense bottom-up engagement DP ----------

  private solveEngagementDense() {
    const ne = this.engageOrder.length;
    const S0 = this.S0;
    const S1 = this.S1;
    const layerSize = this.layerSize;
    const nR = this.nR;

    // Dynamically pick which side gets primary 1-hit incremental DP, and when rerolls === 0
    // check whether the opposing side also qualifies for compact prefix-sorted 1-hit DP.
    const tile0OH = Math.min(32, Math.max(1, S0 - 1));
    const tile1OH = Math.min(32, Math.max(1, S1 - 1));
    const score0 = this.oneHitScore(0, tile0OH);
    const score1 = this.oneHitScore(1, tile1OH);

    let dualOhSide: SideIdx | -1 = -1;
    let dualFoePlans: (FoeOneHitPlan | null)[] | null = null;
    if (this.R0 === 0 && this.R1 === 0 && (score0 > 0 || score1 > 0)) {
      const ohSide: SideIdx = score1 > score0 ? 1 : 0;
      const foePlans = this.buildFoeOneHitPlans((1 - ohSide) as SideIdx);
      if (foePlans.some((p) => p !== null)) {
        dualOhSide = ohSide;
        dualFoePlans = foePlans;
        for (let j = 0; j < ne; j++) {
          if (foePlans[j]) this.layoutMajor[this.nextIdx[j]] = ohSide;
        }
      }
    }

    const val: Float64Array[] = new Array(ne);
    for (let j = 0; j < ne; j++) {
      const arr = new Float64Array(nR * layerSize);
      // Terminal s1 === 0, s0 > 0: attacker wins (1.0). s0 === 0 and stalemate stay 0.0.
      const rowMajor = this.layoutMajor[j] === 0;
      for (let rl = 0; rl < nR; rl++) {
        const off = rl * layerSize;
        if (rowMajor) {
          for (let s0 = 1; s0 < S0; s0++) arr[off + s0 * S1] = 1;
        } else {
          arr.fill(1, off + 1, off + S0);
        }
      }
      val[j] = arr;
    }
    this.denseVal = val;

    if (dualOhSide !== -1 && dualFoePlans) {
      this.solveDenseBaseDualOH(val, dualOhSide, dualFoePlans);
    } else if (score1 > score0) {
      this.solveDenseBaseDefOH(val, tile1OH);
    } else {
      this.solveDenseBaseAttOH(val, tile0OH);
    }

    if (this.R0 > 0 || this.R1 > 0) this.solveDenseRerolls(val);
  }

  private oneHitScore(side: SideIdx, tileStrip: number): number {
    if (this.sides[side].isNeutral) return 0;
    const enemyCodec = this.codecs[1 - side];
    if (enemyCodec.nGroups === 0) return 0;
    const splitter = !!this.sides[side].antimatterSplitter;
    const enemySize = enemyCodec.size;
    let score = 0;
    for (let j = 0; j < this.engageOrder.length; j++) {
      if (this.engageSide[j] !== side) continue;
      const grp = this.groups[this.engageOrder[j]];
      const cannons = grp.profile.cannons;
      const cols = DIE_COLOURS.filter((c) => cannons[c] > 0);
      if (cols.length !== 1) continue;
      const col = cols[0];
      const comp = grp.profile.computer;
      const hf0 = Math.min(5, Math.max(1, 1 + comp - enemyCodec.shields[0]));
      let uniform = true;
      for (let k = 1; k < enemyCodec.nGroups; k++) {
        if (Math.min(5, Math.max(1, 1 + comp - enemyCodec.shields[k])) !== hf0) {
          uniform = false;
          break;
        }
      }
      if (!uniform) continue;
      const split = col === 'red' && splitter;
      const mult = split ? DIE_DAMAGE.red : 1;
      const maxHits = grp.count * cannons[col] * mult;
      const maxLayers = Math.max(0, maxHits - 1);
      if (tileStrip * maxLayers * enemySize > 2_000_000) continue;
      score += maxHits * maxHits;
    }
    return score;
  }

  private buildOneHitSteps(side: SideIdx, tileStrip: number): { steps: (OneHitStep | null)[]; any: boolean } {
    const ne = this.engageOrder.length;
    const steps: (OneHitStep | null)[] = new Array(ne).fill(null);
    if (this.sides[side].isNeutral) return { steps, any: false };
    const enemySide = (1 - side) as SideIdx;
    const enemyCodec = this.codecs[enemySide];
    if (enemyCodec.nGroups === 0) return { steps, any: false };

    const splitter = !!this.sides[side].antimatterSplitter;
    const enemySize = enemyCodec.size;
    const terminalVal = side === 0 ? 1 : 0;
    let any = false;

    for (let j = 0; j < ne; j++) {
      if (this.engageSide[j] !== side) continue;
      const grp = this.groups[this.engageOrder[j]];
      const cannons = grp.profile.cannons;
      const cols = DIE_COLOURS.filter((c) => cannons[c] > 0);
      if (cols.length !== 1) continue;
      const col = cols[0];
      const comp = grp.profile.computer;
      const hf0 = Math.min(5, Math.max(1, 1 + comp - enemyCodec.shields[0]));
      let uniform = true;
      for (let k = 1; k < enemyCodec.nGroups; k++) {
        if (Math.min(5, Math.max(1, 1 + comp - enemyCodec.shields[k])) !== hf0) {
          uniform = false;
          break;
        }
      }
      if (!uniform) continue;
      const split = col === 'red' && splitter;
      const dmg = split ? 1 : DIE_DAMAGE[col];
      const mult = split ? DIE_DAMAGE.red : 1;
      const dicePerShip = cannons[col];
      const maxHits = grp.count * dicePerShip * mult;
      const maxLayers = Math.max(0, maxHits - 1);
      if (tileStrip * maxLayers * enemySize > 2_000_000) continue;

      const graph = this.shared.getOneHitGraph(enemySide, dmg);
      const probsByAlive: Float64Array[] = new Array(grp.count + 1);
      for (let a = 1; a <= grp.count; a++) probsByAlive[a] = binomialHitProbs(a * dicePerShip, hf0);
      const F = new Float64Array(tileStrip * enemySize * maxLayers);
      if (terminalVal !== 0) {
        for (let r = 0; r < tileStrip; r++) {
          const base0 = r * enemySize * maxLayers;
          for (let l = 0; l < maxLayers; l++) F[base0 + l] = terminalVal;
        }
      }
      steps[j] = { dicePerShip, mult, maxLayers, nbrOff: graph.nbrOff, nbrIdx: graph.nbrIdx, probsByAlive, F };
      any = true;
    }
    return { steps, any };
  }

  private buildFoeOneHitPlans(foeSide: SideIdx): (FoeOneHitPlan | null)[] {
    const ne = this.engageOrder.length;
    const plans: (FoeOneHitPlan | null)[] = new Array(ne).fill(null);
    if (this.sides[foeSide].isNeutral) return plans;

    const ohSide = (1 - foeSide) as SideIdx;
    const cOwn = this.codecs[ohSide];
    const cFoe = this.codecs[foeSide];
    if (cOwn.nGroups === 0 || cFoe.nGroups === 0) return plans;

    const S_own = cOwn.size;
    const S_foe = cFoe.size;
    const splitter = !!this.sides[foeSide].antimatterSplitter;
    const aliveFoe = cFoe.aliveAt;
    const ngFoe = cFoe.nGroups;

    interface FoeCand {
      j: number;
      dmg: number;
      hf: number;
      dicePerShip: number;
      mult: number;
      maxHits: number;
      weight: number;
    }
    const cands: FoeCand[] = [];
    for (let j = 0; j < ne; j++) {
      if (this.engageSide[j] !== foeSide) continue;
      const grp = this.groups[this.engageOrder[j]];
      const cannons = grp.profile.cannons;
      const cols = DIE_COLOURS.filter((c) => cannons[c] > 0);
      if (cols.length !== 1) continue;
      const col = cols[0];
      const comp = grp.profile.computer;
      const hf = Math.min(5, Math.max(1, 1 + comp - cOwn.shields[0]));
      let uniform = true;
      for (let k = 1; k < cOwn.nGroups; k++) {
        if (Math.min(5, Math.max(1, 1 + comp - cOwn.shields[k])) !== hf) {
          uniform = false;
          break;
        }
      }
      if (!uniform) continue;
      const split = col === 'red' && splitter;
      const dmg = split ? 1 : DIE_DAMAGE[col];
      const mult = split ? DIE_DAMAGE.red : 1;
      const dicePerShip = cannons[col];
      const maxHits = grp.count * dicePerShip * mult;
      if (maxHits < 2) continue;
      cands.push({ j, dmg, hf, dicePerShip, mult, maxHits, weight: maxHits * maxHits });
    }
    if (cands.length === 0) return plans;

    cands.sort((a, b) => b.weight - a.weight);
    let usedDoubles = 0;

    for (const { j, dmg, hf, dicePerShip, mult, maxHits } of cands) {
      const grp = this.groups[this.engageOrder[j]];
      const count = grp.count;
      const loc = this.engageLocal[j];
      const hitsPerShip = dicePerShip * mult;

      const byAlCount = new Int32Array(count + 1);
      for (let e = 1; e < S_foe; e++) {
        const al = aliveFoe[e * ngFoe + loc];
        if (al > 0) byAlCount[al]++;
      }
      const lenByH = new Int32Array(maxHits + 1);
      for (let h = 0; h < maxHits; h++) {
        let cnt = 0;
        for (let al = 1; al <= count; al++) {
          if (al * hitsPerShip > h) cnt += byAlCount[al];
        }
        lenByH[h] = cnt;
      }
      let needDoubles = 0;
      for (let h = 1; h < maxHits; h++) needDoubles += S_own * lenByH[h];
      if (usedDoubles + needDoubles > FOE_OH_MAX_DOUBLES) continue;
      usedDoubles += needDoubles;

      const len0 = lenByH[0];
      const perm = new Int32Array(len0);
      const permAl = new Uint8Array(len0);
      const offByAl = new Int32Array(count + 1);
      let cursor = 0;
      for (let al = count; al >= 1; al--) {
        offByAl[al] = cursor;
        cursor += byAlCount[al];
      }
      for (let e = 1; e < S_foe; e++) {
        const al = aliveFoe[e * ngFoe + loc];
        if (al === 0) continue;
        const pos = offByAl[al]++;
        perm[pos] = e;
        permAl[pos] = al;
      }

      const pStay = new Float64Array(count + 1);
      pStay[0] = 1;
      const hitProb: (Float64Array | null)[] = new Array(count + 1).fill(null);
      for (let al = 1; al <= count; al++) {
        const n = al * dicePerShip;
        const probs = binomialHitProbs(n, hf);
        pStay[al] = probs[0];
        const hp = new Float64Array(n * mult + 1);
        for (let k = 1; k <= n; k++) hp[k * mult] = probs[k];
        hitProb[al] = hp;
      }

      plans[j] = { dmg, maxHits, pStay, hitProb, perm, permAl, lenByH };
    }

    return plans;
  }

  /**
   * Dual-axis 1-hit incremental DP (no rerolls): `ohSide` uses L1-resident single-row 1-hit DP,
   * while eligible opposing-side (`foeSide`) groups run sequentially per `sOwn` row in prefix-sorted
   * compact layers so `foeSide` evaluation becomes a single array read inside the `sFoe` loop.
   */
  private solveDenseBaseDualOH(val: Float64Array[], ohSide: SideIdx, foePlans: (FoeOneHitPlan | null)[]) {
    const ne = this.engageOrder.length;
    const foeSide = (1 - ohSide) as SideIdx;
    const ownIsAtt = ohSide === 0;
    const cOwn = this.codecs[ohSide];
    const cFoe = this.codecs[foeSide];
    const S_own = cOwn.size;
    const S_foe = cFoe.size;
    const hasCOwn = cOwn.hasCannon;
    const hasCFoe = cFoe.hasCannon;
    const aliveOwn = cOwn.aliveAt;
    const aliveFoe = cFoe.aliveAt;
    const ngOwn = cOwn.nGroups;
    const ngFoe = cFoe.nGroups;
    const engageOrder = this.engageOrder;
    const engageSide = this.engageSide;
    const engageLocal = this.engageLocal;
    const nextIdx = this.nextIdx;
    const layoutMajor = this.layoutMajor;
    const shared = this.shared;
    const onProgress = this.opts.onProgress;

    const { steps: oneHitOwn } = this.buildOneHitSteps(ohSide, 1);

    const arenaRows: ((Int32Array | null)[] | null)[] = new Array(ne).fill(null);
    let maxFoeCount = 0;
    const ownOhOff: (Int32Array | null)[] = [null, null, null, null, null];
    const ownOhIdx: (Int32Array | null)[] = [null, null, null, null, null];
    const foeOHIndices: number[] = [];
    const foeLayer: (Float64Array[] | null)[] = new Array(ne).fill(null);
    const foeOut: (Float64Array | null)[] = new Array(ne).fill(null);

    for (let j = 0; j < ne; j++) {
      if (oneHitOwn[j]) continue;
      const fPlan = foePlans[j];
      if (fPlan) {
        if (!ownOhOff[fPlan.dmg]) {
          const gr = shared.getOneHitGraph(ohSide, fPlan.dmg);
          ownOhOff[fPlan.dmg] = gr.nbrOff;
          ownOhIdx[fPlan.dmg] = gr.nbrIdx;
        }
        const H = fPlan.maxHits;
        const layers: Float64Array[] = new Array(H);
        for (let h = 1; h < H; h++) {
          const len = fPlan.lenByH[h];
          const arr = new Float64Array(S_own * len);
          // Boundary sOwn === 0 (ohSide all dead): foeSide wins (0 if foe=def, 1 if foe=att).
          if (!ownIsAtt) arr.fill(1, 0, len);
          layers[h] = arr;
        }
        foeLayer[j] = layers;
        foeOut[j] = new Float64Array(S_foe);
        foeOHIndices.push(j);
      } else {
        const g = engageOrder[j];
        arenaRows[j] = shared.ensureArenaCannonGroup(g);
        if (engageSide[j] === foeSide && this.groups[g].count > maxFoeCount) maxFoeCount = this.groups[g].count;
      }
    }

    const arena = shared.arena;
    const arPStay = arena.pStay;
    const arFStart = arena.fStart;
    const arFEnd = arena.fEnd;
    const arFP = arena.forcedProb;
    const arFE = arena.forcedEnemy;
    const arCStart = arena.cStart;
    const arCEnd = arena.cEnd;
    const arCP = arena.choiceProb;
    const arCO = arena.choiceOff;
    const arCE = arena.choiceEnemy;

    const aa = new Float64Array(ne);
    const bb = new Float64Array(ne);
    let maxOHHits = 0;
    for (let j = 0; j < ne; j++) {
      const oh = oneHitOwn[j];
      if (oh && oh.maxLayers + 1 > maxOHHits) maxOHHits = oh.maxLayers + 1;
    }
    const bestBuf = new Float64Array(maxOHHits);
    const rowOwnAlive = new Uint8Array(ne);
    const rowOwnArena: (Int32Array | null)[] = new Array(ne).fill(null);
    const foeStride = maxFoeCount + 1;
    const foePlanIds = new Int32Array(ne * foeStride);
    const foeTmp = new Float64Array(S_foe);

    const hpOwn = new Int32Array(S_own);
    const ownRanks = cOwn.ranks;
    const ownGroups = cOwn.groups;
    for (let s = 1; s < S_own; s++) {
      let hp = 0;
      const rBase = s * ngOwn;
      for (let g = 0; g < ngOwn; g++) {
        const r = ownRanks[rBase + g];
        if (r === 0) continue;
        const og = ownGroups[g];
        hp += og.rankAlive[r] * (og.profile.hull + 1) - og.rankDmgSum[r];
      }
      hpOwn[s] = hp;
    }

    for (let sOwn = 1; sOwn < S_own; sOwn++) {
      const hcOwn = hasCOwn[sOwn];
      const ownBase = sOwn * S_foe;
      const aBaseOwn = sOwn * ngOwn;
      let rowSolved = 0;

      for (let j = 0; j < ne; j++) {
        if (engageSide[j] === ohSide) {
          const al = aliveOwn[aBaseOwn + engageLocal[j]];
          rowOwnAlive[j] = al;
          const ar = arenaRows[j];
          rowOwnArena[j] = ar && al > 0 ? ar[al] : null;
        } else if (!foePlans[j]) {
          const rows = arenaRows[j]!;
          const cnt = this.groups[engageOrder[j]].count;
          const fOff = j * foeStride;
          foePlanIds[fOff] = 0;
          for (let a = 1; a <= cnt; a++) foePlanIds[fOff + a] = rows[a]![sOwn];
        }
      }

      // Compute all foeOH single-damage 1-hit groups sequentially for the entire row `sOwn`.
      const hpO = hpOwn[sOwn];
      for (let fi = 0; fi < foeOHIndices.length; fi++) {
        const j = foeOHIndices[fi];
        const fPlan = foePlans[j]!;
        const out = foeOut[j]!;
        out.fill(0);

        const gOff = ownOhOff[fPlan.dmg]!;
        const gIdx = ownOhIdx[fPlan.dmg]!;
        const kStart = gOff[sOwn];
        const kEnd = gOff[sOwn + 1];
        const perm = fPlan.perm;
        const permAl = fPlan.permAl;
        const hitProb = fPlan.hitProb;
        const lenByH = fPlan.lenByH;
        const layers = foeLayer[j]!;
        const H = fPlan.maxHits;

        // Layer h = 1 (reads val[nj] sequentially at nb * S_foe + e).
        const len0 = lenByH[0];
        const len1 = lenByH[1];
        if (hpO <= 1) {
          if (!ownIsAtt) {
            for (let ci = 0; ci < len0; ci++) {
              const p = hitProb[permAl[ci]]![1];
              if (p > 0) out[perm[ci]] += p;
            }
            if (len1 > 0) layers[1].fill(1, sOwn * len1, sOwn * len1 + len1);
          }
        } else {
          const V = val[nextIdx[j]];
          const off0 = gIdx[kStart] * S_foe;
          for (let e = 1; e < S_foe; e++) foeTmp[e] = V[off0 + e];
          if (ownIsAtt) {
            // foeSide is defender: minimize attackerWin.
            for (let k = kStart + 1; k < kEnd; k++) {
              const off = gIdx[k] * S_foe;
              for (let e = 1; e < S_foe; e++) {
                const v = V[off + e];
                if (v < foeTmp[e]) foeTmp[e] = v;
              }
            }
          } else {
            // foeSide is attacker: maximize attackerWin.
            for (let k = kStart + 1; k < kEnd; k++) {
              const off = gIdx[k] * S_foe;
              for (let e = 1; e < S_foe; e++) {
                const v = V[off + e];
                if (v > foeTmp[e]) foeTmp[e] = v;
              }
            }
          }
          for (let ci = 0; ci < len0; ci++) {
            const p = hitProb[permAl[ci]]![1];
            if (p > 0) {
              const e = perm[ci];
              out[e] += p * foeTmp[e];
            }
          }
          if (len1 > 0) {
            const dstOff = sOwn * len1;
            const l1 = layers[1];
            for (let ci = 0; ci < len1; ci++) l1[dstOff + ci] = foeTmp[perm[ci]];
          }
        }

        // Layers h = 2 .. H (unit-stride prefix min/max in compact perm order).
        for (let h = 2; h <= H; h++) {
          const lenEval = lenByH[h - 1];
          const lenStore = lenByH[h];
          if (hpO <= h) {
            if (!ownIsAtt) {
              for (let ci = 0; ci < lenEval; ci++) {
                const p = hitProb[permAl[ci]]![h];
                if (p > 0) out[perm[ci]] += p;
              }
              if (lenStore > 0) layers[h].fill(1, sOwn * lenStore, sOwn * lenStore + lenStore);
            }
            continue;
          }
          const prev = layers[h - 1];
          const off0 = gIdx[kStart] * lenEval;
          for (let ci = 0; ci < lenEval; ci++) foeTmp[ci] = prev[off0 + ci];
          if (ownIsAtt) {
            for (let k = kStart + 1; k < kEnd; k++) {
              const off = gIdx[k] * lenEval;
              for (let ci = 0; ci < lenEval; ci++) {
                const v = prev[off + ci];
                if (v < foeTmp[ci]) foeTmp[ci] = v;
              }
            }
          } else {
            for (let k = kStart + 1; k < kEnd; k++) {
              const off = gIdx[k] * lenEval;
              for (let ci = 0; ci < lenEval; ci++) {
                const v = prev[off + ci];
                if (v > foeTmp[ci]) foeTmp[ci] = v;
              }
            }
          }
          for (let ci = 0; ci < lenEval; ci++) {
            const p = hitProb[permAl[ci]]![h];
            if (p > 0) out[perm[ci]] += p * foeTmp[ci];
          }
          if (lenStore > 0) {
            const dstOff = sOwn * lenStore;
            const lh = layers[h];
            for (let ci = 0; ci < lenStore; ci++) lh[dstOff + ci] = foeTmp[ci];
          }
        }
      }

      for (let sFoe = 1; sFoe < S_foe; sFoe++) {
        if ((hcOwn | hasCFoe[sFoe]) === 0) continue;
        const aBaseFoe = sFoe * ngFoe;
        const foeBase = sFoe * S_own;
        let aNext = 0;
        let bNext = 1;

        for (let j = ne - 1; j >= 0; j--) {
          const nj = nextIdx[j];
          const V = val[nj];

          if (engageSide[j] === ohSide) {
            const al = rowOwnAlive[j];
            if (al === 0) {
              aa[j] = aNext;
              bb[j] = bNext;
              continue;
            }
            const oh = oneHitOwn[j];
            if (oh !== null) {
              const nDice = al * oh.dicePerShip;
              const mult = oh.mult;
              const nHits = nDice * mult;
              const hitProbs = oh.probsByAlive[al];
              const pStay = hitProbs[0];
              const nbrOff = oh.nbrOff;
              const nbrIdx = oh.nbrIdx;
              const nStart = nbrOff[sFoe];
              const nEnd = nbrOff[sFoe + 1];
              const maxL = oh.maxLayers;
              const F = oh.F;

              if (nHits === 1) {
                let best = V[ownBase + nbrIdx[nStart]];
                if (ownIsAtt) {
                  for (let k = nStart + 1; k < nEnd; k++) {
                    const v = V[ownBase + nbrIdx[k]];
                    if (v > best) best = v;
                  }
                } else {
                  for (let k = nStart + 1; k < nEnd; k++) {
                    const v = V[ownBase + nbrIdx[k]];
                    if (v < best) best = v;
                  }
                }
                aNext = hitProbs[1] * best + pStay * aNext;
                bNext = pStay * bNext;
                aa[j] = aNext;
                bb[j] = bNext;
              } else {
                const nPrev = nHits - 1;
                const n0 = nbrIdx[nStart];
                bestBuf[0] = V[ownBase + n0];
                let nOff = n0 * maxL;
                for (let l = 0; l < nPrev; l++) bestBuf[l + 1] = F[nOff + l];

                if (ownIsAtt) {
                  for (let k = nStart + 1; k < nEnd; k++) {
                    const nb = nbrIdx[k];
                    const v0 = V[ownBase + nb];
                    if (v0 > bestBuf[0]) bestBuf[0] = v0;
                    nOff = nb * maxL;
                    for (let l = 0; l < nPrev; l++) {
                      const vl = F[nOff + l];
                      if (vl > bestBuf[l + 1]) bestBuf[l + 1] = vl;
                    }
                  }
                } else {
                  for (let k = nStart + 1; k < nEnd; k++) {
                    const nb = nbrIdx[k];
                    const v0 = V[ownBase + nb];
                    if (v0 < bestBuf[0]) bestBuf[0] = v0;
                    nOff = nb * maxL;
                    for (let l = 0; l < nPrev; l++) {
                      const vl = F[nOff + l];
                      if (vl < bestBuf[l + 1]) bestBuf[l + 1] = vl;
                    }
                  }
                }

                const dstOff = sFoe * maxL;
                let a = 0;
                if (mult === 1) {
                  for (let l = 0; l < nPrev; l++) {
                    const bv = bestBuf[l];
                    F[dstOff + l] = bv;
                    a += hitProbs[l + 1] * bv;
                  }
                  a += hitProbs[nHits] * bestBuf[nPrev];
                } else {
                  for (let l = 0; l < nPrev; l++) F[dstOff + l] = bestBuf[l];
                  for (let d = 1; d <= nDice; d++) a += hitProbs[d] * bestBuf[d * mult - 1];
                }
                aNext = a + pStay * aNext;
                bNext = pStay * bNext;
                aa[j] = aNext;
                bb[j] = bNext;
              }
            } else {
              const id = rowOwnArena[j]![sFoe];
              let a = 0;
              for (let fi = arFStart[id], feEnd = arFEnd[id]; fi < feEnd; fi++) a += arFP[fi] * V[ownBase + arFE[fi]];
              if (ownIsAtt) {
                for (let ci = arCStart[id], ceEnd = arCEnd[id]; ci < ceEnd; ci++) {
                  let k = arCO[ci];
                  const end = arCO[ci + 1];
                  let best = V[ownBase + arCE[k]];
                  for (k++; k < end; k++) {
                    const v = V[ownBase + arCE[k]];
                    if (v > best) best = v;
                  }
                  a += arCP[ci] * best;
                }
              } else {
                for (let ci = arCStart[id], ceEnd = arCEnd[id]; ci < ceEnd; ci++) {
                  let k = arCO[ci];
                  const end = arCO[ci + 1];
                  let best = V[ownBase + arCE[k]];
                  for (k++; k < end; k++) {
                    const v = V[ownBase + arCE[k]];
                    if (v < best) best = v;
                  }
                  a += arCP[ci] * best;
                }
              }
              const pStay = arPStay[id];
              aNext = a + pStay * aNext;
              bNext = pStay * bNext;
              aa[j] = aNext;
              bb[j] = bNext;
            }
          } else {
            const al = aliveFoe[aBaseFoe + engageLocal[j]];
            if (al === 0) {
              aa[j] = aNext;
              bb[j] = bNext;
              continue;
            }
            const fPlan = foePlans[j];
            if (fPlan) {
              const pStay = fPlan.pStay[al];
              aNext = foeOut[j]![sFoe] + pStay * aNext;
              bNext = pStay * bNext;
              aa[j] = aNext;
              bb[j] = bNext;
              continue;
            }
            const id = foePlanIds[j * foeStride + al];
            let a = 0;
            for (let fi = arFStart[id], feEnd = arFEnd[id]; fi < feEnd; fi++) a += arFP[fi] * V[foeBase + arFE[fi]];
            if (ownIsAtt) {
              for (let ci = arCStart[id], ceEnd = arCEnd[id]; ci < ceEnd; ci++) {
                let k = arCO[ci];
                const end = arCO[ci + 1];
                let best = V[foeBase + arCE[k]];
                for (k++; k < end; k++) {
                  const v = V[foeBase + arCE[k]];
                  if (v < best) best = v;
                }
                a += arCP[ci] * best;
              }
            } else {
              for (let ci = arCStart[id], ceEnd = arCEnd[id]; ci < ceEnd; ci++) {
                let k = arCO[ci];
                const end = arCO[ci + 1];
                let best = V[foeBase + arCE[k]];
                for (k++; k < end; k++) {
                  const v = V[foeBase + arCE[k]];
                  if (v > best) best = v;
                }
                a += arCP[ci] * best;
              }
            }
            const pStay = arPStay[id];
            aNext = a + pStay * aNext;
            bNext = pStay * bNext;
            aa[j] = aNext;
            bb[j] = bNext;
          }
        }

        const x = bNext >= 1 - 1e-15 ? 0 : aNext / (1 - bNext);
        const idxOwn = ownBase + sFoe;
        const idxFoe = foeBase + sOwn;
        for (let j = 0; j < ne; j++) {
          val[j][layoutMajor[j] === ohSide ? idxOwn : idxFoe] = aa[j] + bb[j] * x;
        }
        rowSolved += ne;
      }

      this.statesSolved += rowSolved;
      if (onProgress && this.statesSolved >= this.nextProgress) {
        onProgress(this.statesSolved);
        this.nextProgress = this.statesSolved + 20000;
      }
    }
  }

  /** Base layer (r0=r1=0) with Attacker on the 1-hit incremental DP axis and Defender on FastTreeArena. */
  private solveDenseBaseAttOH(val: Float64Array[], tile0OH: number) {
    const ne = this.engageOrder.length;
    const S0 = this.S0;
    const S1 = this.S1;
    const c0 = this.codecs[0];
    const c1 = this.codecs[1];
    const hasC0 = c0.hasCannon;
    const hasC1 = c1.hasCannon;
    const alive0 = c0.aliveAt;
    const alive1 = c1.aliveAt;
    const ng0 = c0.nGroups;
    const ng1 = c1.nGroups;
    const engageOrder = this.engageOrder;
    const engageSide = this.engageSide;
    const engageLocal = this.engageLocal;
    const nextIdx = this.nextIdx;
    const prevShooter = this.prevShooter;
    const shared = this.shared;
    const onProgress = this.opts.onProgress;

    const { steps: oneHitAtt, any: anyOneHit } = this.buildOneHitSteps(0, tile0OH);

    const arenaRows: ((Int32Array | null)[] | null)[] = new Array(ne).fill(null);
    let maxDefCount = 0;
    for (let j = 0; j < ne; j++) {
      if (oneHitAtt[j]) continue;
      const g = engageOrder[j];
      arenaRows[j] = shared.ensureArenaCannonGroup(g);
      if (engageSide[j] === 1 && this.groups[g].count > maxDefCount) maxDefCount = this.groups[g].count;
    }

    const arena = shared.arena;
    const arPStay = arena.pStay;
    const arFStart = arena.fStart;
    const arFEnd = arena.fEnd;
    const arFP = arena.forcedProb;
    const arFE = arena.forcedEnemy;
    const arCStart = arena.cStart;
    const arCEnd = arena.cEnd;
    const arCP = arena.choiceProb;
    const arCO = arena.choiceOff;
    const arCE = arena.choiceEnemy;

    const TILE_0 = anyOneHit ? tile0OH : 64;
    const TILE_1 = 64;
    const aa = new Float64Array(ne);
    const bb = new Float64Array(ne);
    let maxOHHits = 0;
    for (let j = 0; j < ne; j++) {
      const oh = oneHitAtt[j];
      if (oh && oh.maxLayers + 1 > maxOHHits) maxOHHits = oh.maxLayers + 1;
    }
    const bestBuf = new Float64Array(maxOHHits);
    const defStride = maxDefCount + 1;
    const defStripIds = new Int32Array(TILE_0 * ne * defStride);
    const attStripAlive = new Uint8Array(TILE_0 * ne);
    const attStripRows: (Int32Array | null)[] = new Array(TILE_0 * ne);

    for (let b0 = 1; b0 < S0; b0 += TILE_0) {
      const e0 = Math.min(b0 + TILE_0, S0);
      const nRows = e0 - b0;

      for (let r = 0; r < nRows; r++) {
        const s0 = b0 + r;
        const aBase0 = s0 * ng0;
        const rNe = r * ne;
        for (let j = 0; j < ne; j++) {
          if (engageSide[j] === 0) {
            const al = alive0[aBase0 + engageLocal[j]];
            attStripAlive[rNe + j] = al;
            const ar = arenaRows[j];
            attStripRows[rNe + j] = ar && al > 0 ? ar[al] : null;
          } else {
            const rows = arenaRows[j]!;
            const cnt = this.groups[engageOrder[j]].count;
            const dOff = (rNe + j) * defStride;
            defStripIds[dOff] = 0;
            for (let a = 1; a <= cnt; a++) defStripIds[dOff + a] = rows[a]![s0];
          }
        }
      }

      for (let b1 = 1; b1 < S1; b1 += TILE_1) {
        const e1 = Math.min(b1 + TILE_1, S1);
        for (let r = 0; r < nRows; r++) {
          const s0 = b0 + r;
          const hc0 = hasC0[s0];
          const s0S1 = s0 * S1;
          const rNe = r * ne;
          let rowSolved = 0;

          for (let s1 = b1; s1 < e1; s1++) {
            if ((hc0 | hasC1[s1]) === 0) continue;
            const aBase1 = s1 * ng1;
            const s1S0 = s1 * S0;
            let aNext = 0;
            let bNext = 1;

            for (let j = ne - 1; j >= 0; j--) {
              const side = engageSide[j];
              const nj = nextIdx[j];
              const V = val[nj];

              if (side === 0) {
                const al = attStripAlive[rNe + j];
                if (al === 0) {
                  aa[j] = aNext;
                  bb[j] = bNext;
                  continue;
                }
                const oh = oneHitAtt[j];
                if (oh !== null) {
                  const nDice = al * oh.dicePerShip;
                  const mult = oh.mult;
                  const nHits = nDice * mult;
                  const hitProbs = oh.probsByAlive[al];
                  const pStay = hitProbs[0];
                  const nbrOff = oh.nbrOff;
                  const nbrIdx = oh.nbrIdx;
                  const nStart = nbrOff[s1];
                  const nEnd = nbrOff[s1 + 1];
                  const maxL = oh.maxLayers;
                  const F = oh.F;
                  const fRowBase = r * S1 * maxL;

                  if (nHits === 1) {
                    let best = V[s0S1 + nbrIdx[nStart]];
                    for (let k = nStart + 1; k < nEnd; k++) {
                      const v = V[s0S1 + nbrIdx[k]];
                      if (v > best) best = v;
                    }
                    aNext = hitProbs[1] * best + pStay * aNext;
                    bNext = pStay * bNext;
                    aa[j] = aNext;
                    bb[j] = bNext;
                  } else {
                    const nPrev = nHits - 1;
                    const n0 = nbrIdx[nStart];
                    bestBuf[0] = V[s0S1 + n0];
                    let nOff = fRowBase + n0 * maxL;
                    for (let l = 0; l < nPrev; l++) bestBuf[l + 1] = F[nOff + l];

                    for (let k = nStart + 1; k < nEnd; k++) {
                      const nb = nbrIdx[k];
                      const v0 = V[s0S1 + nb];
                      if (v0 > bestBuf[0]) bestBuf[0] = v0;
                      nOff = fRowBase + nb * maxL;
                      for (let l = 0; l < nPrev; l++) {
                        const vl = F[nOff + l];
                        if (vl > bestBuf[l + 1]) bestBuf[l + 1] = vl;
                      }
                    }

                    const dstOff = fRowBase + s1 * maxL;
                    let a = 0;
                    if (mult === 1) {
                      for (let l = 0; l < nPrev; l++) {
                        const bv = bestBuf[l];
                        F[dstOff + l] = bv;
                        a += hitProbs[l + 1] * bv;
                      }
                      a += hitProbs[nHits] * bestBuf[nPrev];
                    } else {
                      for (let l = 0; l < nPrev; l++) F[dstOff + l] = bestBuf[l];
                      for (let d = 1; d <= nDice; d++) a += hitProbs[d] * bestBuf[d * mult - 1];
                    }
                    aNext = a + pStay * aNext;
                    bNext = pStay * bNext;
                    aa[j] = aNext;
                    bb[j] = bNext;
                  }
                } else {
                  const id = attStripRows[rNe + j]![s1];
                  let a = 0;
                  let fi = arFStart[id];
                  const feEnd = arFEnd[id];
                  if (fi < feEnd) {
                    for (; fi < feEnd; fi++) a += arFP[fi] * V[s0S1 + arFE[fi]];
                  }
                  for (let ci = arCStart[id], ceEnd = arCEnd[id]; ci < ceEnd; ci++) {
                    let k = arCO[ci];
                    const end = arCO[ci + 1];
                    let best = V[s0S1 + arCE[k]];
                    for (k++; k < end; k++) {
                      const v = V[s0S1 + arCE[k]];
                      if (v > best) best = v;
                    }
                    a += arCP[ci] * best;
                  }
                  const pStay = arPStay[id];
                  aNext = a + pStay * aNext;
                  bNext = pStay * bNext;
                  aa[j] = aNext;
                  bb[j] = bNext;
                }
              } else {
                const al = alive1[aBase1 + engageLocal[j]];
                if (al === 0) {
                  aa[j] = aNext;
                  bb[j] = bNext;
                  continue;
                }
                const id = defStripIds[(rNe + j) * defStride + al];
                let a = 0;
                let fi = arFStart[id];
                const feEnd = arFEnd[id];
                if (fi < feEnd) {
                  for (; fi < feEnd; fi++) a += arFP[fi] * V[s1S0 + arFE[fi]];
                }
                for (let ci = arCStart[id], ceEnd = arCEnd[id]; ci < ceEnd; ci++) {
                  let k = arCO[ci];
                  const end = arCO[ci + 1];
                  let best = V[s1S0 + arCE[k]];
                  for (k++; k + 1 < end; k += 2) {
                    const v1 = V[s1S0 + arCE[k]];
                    const v2 = V[s1S0 + arCE[k + 1]];
                    if (v1 < best) best = v1;
                    if (v2 < best) best = v2;
                  }
                  if (k < end) {
                    const v = V[s1S0 + arCE[k]];
                    if (v < best) best = v;
                  }
                  a += arCP[ci] * best;
                }
                const pStay = arPStay[id];
                aNext = a + pStay * aNext;
                bNext = pStay * bNext;
                aa[j] = aNext;
                bb[j] = bNext;
              }
            }

            const x = bNext >= 1 - 1e-15 ? 0 : aNext / (1 - bNext);
            const idx0 = s0S1 + s1;
            const idx1 = s1S0 + s0;
            for (let j = 0; j < ne; j++) {
              val[j][prevShooter[j] === 0 ? idx0 : idx1] = aa[j] + bb[j] * x;
            }
            rowSolved += ne;
          }

          this.statesSolved += rowSolved;
          if (onProgress && this.statesSolved >= this.nextProgress) {
            onProgress(this.statesSolved);
            this.nextProgress = this.statesSolved + 20000;
          }
        }
      }
    }
  }

  /** Base layer (r0=r1=0) with Defender on the 1-hit incremental DP axis and Attacker on FastTreeArena. */
  private solveDenseBaseDefOH(val: Float64Array[], tile1OH: number) {
    const ne = this.engageOrder.length;
    const S0 = this.S0;
    const S1 = this.S1;
    const c0 = this.codecs[0];
    const c1 = this.codecs[1];
    const hasC0 = c0.hasCannon;
    const hasC1 = c1.hasCannon;
    const alive0 = c0.aliveAt;
    const alive1 = c1.aliveAt;
    const ng0 = c0.nGroups;
    const ng1 = c1.nGroups;
    const engageOrder = this.engageOrder;
    const engageSide = this.engageSide;
    const engageLocal = this.engageLocal;
    const nextIdx = this.nextIdx;
    const prevShooter = this.prevShooter;
    const shared = this.shared;
    const onProgress = this.opts.onProgress;

    const { steps: oneHitDef } = this.buildOneHitSteps(1, tile1OH);

    const arenaRows: ((Int32Array | null)[] | null)[] = new Array(ne).fill(null);
    let maxAttCount = 0;
    for (let j = 0; j < ne; j++) {
      if (oneHitDef[j]) continue;
      const g = engageOrder[j];
      arenaRows[j] = shared.ensureArenaCannonGroup(g);
      if (engageSide[j] === 0 && this.groups[g].count > maxAttCount) maxAttCount = this.groups[g].count;
    }

    const arena = shared.arena;
    const arPStay = arena.pStay;
    const arFStart = arena.fStart;
    const arFEnd = arena.fEnd;
    const arFP = arena.forcedProb;
    const arFE = arena.forcedEnemy;
    const arCStart = arena.cStart;
    const arCEnd = arena.cEnd;
    const arCP = arena.choiceProb;
    const arCO = arena.choiceOff;
    const arCE = arena.choiceEnemy;

    const TILE_1 = tile1OH;
    const TILE_0 = 64;
    const aa = new Float64Array(ne);
    const bb = new Float64Array(ne);
    let maxOHHits = 0;
    for (let j = 0; j < ne; j++) {
      const oh = oneHitDef[j];
      if (oh && oh.maxLayers + 1 > maxOHHits) maxOHHits = oh.maxLayers + 1;
    }
    const bestBuf = new Float64Array(maxOHHits);
    const attStride = maxAttCount + 1;
    const attStripIds = new Int32Array(TILE_1 * ne * attStride);
    const defStripAlive = new Uint8Array(TILE_1 * ne);
    const defStripRows: (Int32Array | null)[] = new Array(TILE_1 * ne);

    for (let b1 = 1; b1 < S1; b1 += TILE_1) {
      const e1 = Math.min(b1 + TILE_1, S1);
      const nRows = e1 - b1;

      for (let r = 0; r < nRows; r++) {
        const s1 = b1 + r;
        const aBase1 = s1 * ng1;
        const rNe = r * ne;
        for (let j = 0; j < ne; j++) {
          if (engageSide[j] === 1) {
            const al = alive1[aBase1 + engageLocal[j]];
            defStripAlive[rNe + j] = al;
            const ar = arenaRows[j];
            defStripRows[rNe + j] = ar && al > 0 ? ar[al] : null;
          } else {
            const rows = arenaRows[j]!;
            const cnt = this.groups[engageOrder[j]].count;
            const aOff = (rNe + j) * attStride;
            attStripIds[aOff] = 0;
            for (let a = 1; a <= cnt; a++) attStripIds[aOff + a] = rows[a]![s1];
          }
        }
      }

      for (let b0 = 1; b0 < S0; b0 += TILE_0) {
        const e0 = Math.min(b0 + TILE_0, S0);
        for (let r = 0; r < nRows; r++) {
          const s1 = b1 + r;
          const hc1 = hasC1[s1];
          const s1S0 = s1 * S0;
          const rNe = r * ne;
          let rowSolved = 0;

          for (let s0 = b0; s0 < e0; s0++) {
            if ((hasC0[s0] | hc1) === 0) continue;
            const aBase0 = s0 * ng0;
            const s0S1 = s0 * S1;
            let aNext = 0;
            let bNext = 1;

            for (let j = ne - 1; j >= 0; j--) {
              const side = engageSide[j];
              const nj = nextIdx[j];
              const V = val[nj];

              if (side === 1) {
                const al = defStripAlive[rNe + j];
                if (al === 0) {
                  aa[j] = aNext;
                  bb[j] = bNext;
                  continue;
                }
                const oh = oneHitDef[j];
                if (oh !== null) {
                  const nDice = al * oh.dicePerShip;
                  const mult = oh.mult;
                  const nHits = nDice * mult;
                  const hitProbs = oh.probsByAlive[al];
                  const pStay = hitProbs[0];
                  const nbrOff = oh.nbrOff;
                  const nbrIdx = oh.nbrIdx;
                  const nStart = nbrOff[s0];
                  const nEnd = nbrOff[s0 + 1];
                  const maxL = oh.maxLayers;
                  const F = oh.F;
                  const fRowBase = r * S0 * maxL;

                  if (nHits === 1) {
                    let best = V[s1S0 + nbrIdx[nStart]];
                    for (let k = nStart + 1; k < nEnd; k++) {
                      const v = V[s1S0 + nbrIdx[k]];
                      if (v < best) best = v;
                    }
                    aNext = hitProbs[1] * best + pStay * aNext;
                    bNext = pStay * bNext;
                    aa[j] = aNext;
                    bb[j] = bNext;
                  } else {
                    const nPrev = nHits - 1;
                    const n0 = nbrIdx[nStart];
                    bestBuf[0] = V[s1S0 + n0];
                    let nOff = fRowBase + n0 * maxL;
                    for (let l = 0; l < nPrev; l++) bestBuf[l + 1] = F[nOff + l];

                    for (let k = nStart + 1; k < nEnd; k++) {
                      const nb = nbrIdx[k];
                      const v0 = V[s1S0 + nb];
                      if (v0 < bestBuf[0]) bestBuf[0] = v0;
                      nOff = fRowBase + nb * maxL;
                      for (let l = 0; l < nPrev; l++) {
                        const vl = F[nOff + l];
                        if (vl < bestBuf[l + 1]) bestBuf[l + 1] = vl;
                      }
                    }

                    const dstOff = fRowBase + s0 * maxL;
                    let a = 0;
                    if (mult === 1) {
                      for (let l = 0; l < nPrev; l++) {
                        const bv = bestBuf[l];
                        F[dstOff + l] = bv;
                        a += hitProbs[l + 1] * bv;
                      }
                      a += hitProbs[nHits] * bestBuf[nPrev];
                    } else {
                      for (let l = 0; l < nPrev; l++) F[dstOff + l] = bestBuf[l];
                      for (let d = 1; d <= nDice; d++) a += hitProbs[d] * bestBuf[d * mult - 1];
                    }
                    aNext = a + pStay * aNext;
                    bNext = pStay * bNext;
                    aa[j] = aNext;
                    bb[j] = bNext;
                  }
                } else {
                  const id = defStripRows[rNe + j]![s0];
                  let a = 0;
                  let fi = arFStart[id];
                  const feEnd = arFEnd[id];
                  if (fi < feEnd) {
                    for (; fi < feEnd; fi++) a += arFP[fi] * V[s1S0 + arFE[fi]];
                  }
                  for (let ci = arCStart[id], ceEnd = arCEnd[id]; ci < ceEnd; ci++) {
                    let k = arCO[ci];
                    const end = arCO[ci + 1];
                    let best = V[s1S0 + arCE[k]];
                    for (k++; k < end; k++) {
                      const v = V[s1S0 + arCE[k]];
                      if (v < best) best = v;
                    }
                    a += arCP[ci] * best;
                  }
                  const pStay = arPStay[id];
                  aNext = a + pStay * aNext;
                  bNext = pStay * bNext;
                  aa[j] = aNext;
                  bb[j] = bNext;
                }
              } else {
                const al = alive0[aBase0 + engageLocal[j]];
                if (al === 0) {
                  aa[j] = aNext;
                  bb[j] = bNext;
                  continue;
                }
                const id = attStripIds[(rNe + j) * attStride + al];
                let a = 0;
                let fi = arFStart[id];
                const feEnd = arFEnd[id];
                if (fi < feEnd) {
                  for (; fi < feEnd; fi++) a += arFP[fi] * V[s0S1 + arFE[fi]];
                }
                for (let ci = arCStart[id], ceEnd = arCEnd[id]; ci < ceEnd; ci++) {
                  let k = arCO[ci];
                  const end = arCO[ci + 1];
                  let best = V[s0S1 + arCE[k]];
                  for (k++; k + 1 < end; k += 2) {
                    const v1 = V[s0S1 + arCE[k]];
                    const v2 = V[s0S1 + arCE[k + 1]];
                    if (v1 > best) best = v1;
                    if (v2 > best) best = v2;
                  }
                  if (k < end) {
                    const v = V[s0S1 + arCE[k]];
                    if (v > best) best = v;
                  }
                  a += arCP[ci] * best;
                }
                const pStay = arPStay[id];
                aNext = a + pStay * aNext;
                bNext = pStay * bNext;
                aa[j] = aNext;
                bb[j] = bNext;
              }
            }

            const x = bNext >= 1 - 1e-15 ? 0 : aNext / (1 - bNext);
            const idx0 = s0S1 + s1;
            const idx1 = s1S0 + s0;
            for (let j = 0; j < ne; j++) {
              val[j][prevShooter[j] === 0 ? idx0 : idx1] = aa[j] + bb[j] * x;
            }
            rowSolved += ne;
          }

          this.statesSolved += rowSolved;
          if (onProgress && this.statesSolved >= this.nextProgress) {
            onProgress(this.statesSolved);
            this.nextProgress = this.statesSolved + 20000;
          }
        }
      }
    }
  }

  /** Reroll layers: r0 + r1 > 0. Each tree is evaluated once; Newton runs on scalars only. */
  private solveDenseRerolls(val: Float64Array[]) {
    const ne = this.engageOrder.length;
    const S0 = this.S0;
    const S1 = this.S1;
    const layerSize = this.layerSize;
    const R0 = this.R0;
    const R1 = this.R1;
    const c0 = this.codecs[0];
    const c1 = this.codecs[1];
    const hasC0 = c0.hasCannon;
    const hasC1 = c1.hasCannon;
    const alive0 = c0.aliveAt;
    const alive1 = c1.aliveAt;
    const ng0 = c0.nGroups;
    const ng1 = c1.nGroups;
    const engageOrder = this.engageOrder;
    const engageSide = this.engageSide;
    const engageLocal = this.engageLocal;
    const nextIdx = this.nextIdx;
    const prevShooter = this.prevShooter;
    const shared = this.shared;
    const onProgress = this.opts.onProgress;

    const aa = new Float64Array(ne);
    const bb = new Float64Array(ne);
    const rowAlive0 = new Uint8Array(ne);
    const hitExp = new Float64Array(ne);
    const pMissArr = new Float64Array(ne);
    const missRerollArr = new Float64Array(ne);
    const r0Stride = R0 + 1;
    let slotVal = new Float64Array(256);
    let chanceVal = new Float64Array(256);
    /** V offset of the shooter's row by rerolls left. */
    const bases = new Int32Array(Math.max(R0, R1) + 1);

    for (let r1 = 0; r1 <= R1; r1++) {
      for (let r0 = 0; r0 <= R0; r0++) {
        if (r0 === 0 && r1 === 0) continue;
        const rl = r1 * r0Stride + r0;
        const lOff = rl * layerSize;
        for (let s0 = 1; s0 < S0; s0++) {
          const hc0 = hasC0[s0];
          const aBase0 = s0 * ng0;
          for (let j = 0; j < ne; j++) {
            if (engageSide[j] === 0) rowAlive0[j] = alive0[aBase0 + engageLocal[j]];
          }
          const s0S1 = s0 * S1;
          for (let s1 = 1; s1 < S1; s1++) {
            if ((hc0 | hasC1[s1]) === 0) continue;
            const aBase1 = s1 * ng1;
            const s1S0 = s1 * S0;

            for (let j = 0; j < ne; j++) {
              const side = engageSide[j] as SideIdx;
              const alive = side === 0 ? rowAlive0[j] : alive1[aBase1 + engageLocal[j]];
              if (alive === 0) {
                hitExp[j] = 0;
                pMissArr[j] = 1;
                missRerollArr[j] = side === 0 ? -Infinity : Infinity;
                continue;
              }
              const nj = nextIdx[j];
              const V = val[nj];
              const rowBase = side === 0 ? s0S1 : s1S0;
              const rShooter = side === 0 ? r0 : r1;

              if (rShooter === 0) {
                const tree = shared.getFast(engageOrder[j], 'cannons', alive, side === 0 ? s1 : s0);
                pMissArr[j] = tree.pStay;
                hitExp[j] = side === 0 ? evalFastMax(tree, V, lOff + rowBase) : evalFastMin(tree, V, lOff + rowBase);
                missRerollArr[j] = side === 0 ? -Infinity : Infinity;
              } else {
                const enemyIdx = side === 0 ? s1 : s0;
                const g = engageOrder[j];
                const maxR = side === 0 ? R0 : R1;
                const tree = shared.getFlatReroll(shared.flatRerollRow(g, alive, rShooter, maxR), g, alive, enemyIdx, rShooter);
                const { chanceOff, missChances, branchProb, branchKeep, branchOff, branchChances } = tree;
                if (tree.slotAfter.length > slotVal.length) slotVal = new Float64Array(tree.slotAfter.length * 2);
                if (chanceOff.length > chanceVal.length) chanceVal = new Float64Array(chanceOff.length * 2);
                for (let left = 0; left <= rShooter; left++) {
                  bases[left] = (side === 0 ? r1 * r0Stride + left : left * r0Stride + r0) * layerSize + rowBase;
                }
                evalRerollSlots(tree, V, bases, side, slotVal, chanceVal);

                // Best reroll value on the 0-hit roll
                let bestMiss = side === 0 ? -Infinity : Infinity;
                for (let o = 0; o < missChances.length; o++) {
                  const v = chanceVal[missChances[o]];
                  if (side === 0 ? v > bestMiss : v < bestMiss) bestMiss = v;
                }
                missRerollArr[j] = bestMiss;

                // Expected value over all >= 1-hit rolls (independent of x)
                let exp = 0;
                for (let b = 0; b < branchProb.length; b++) {
                  let best = slotVal[branchKeep[b]];
                  for (let o = branchOff[b], end = branchOff[b + 1]; o < end; o++) {
                    const v = chanceVal[branchChances[o]];
                    if (side === 0 ? v > best : v < best) best = v;
                  }
                  exp += branchProb[b] * best;
                }
                pMissArr[j] = tree.pMiss;
                hitExp[j] = exp;
              }
            }

            // Scalar Newton iteration for fixed point x = A[0](x)
            let x = 0.5;
            for (let iter = 0; iter < 60; iter++) {
              let aNext = 0;
              let bNext = 1;
              for (let j = ne - 1; j >= 0; j--) {
                const side = engageSide[j];
                const rv = missRerollArr[j];
                let mA = aNext;
                let mB = bNext;
                if (side === 0 ? rv > aNext + bNext * x + 1e-15 : rv < aNext + bNext * x - 1e-15) {
                  mA = rv;
                  mB = 0;
                }
                aNext = hitExp[j] + pMissArr[j] * mA;
                bNext = pMissArr[j] * mB;
                aa[j] = aNext;
                bb[j] = bNext;
              }
              const nx = bNext >= 1 - 1e-15 ? 0 : aNext / (1 - bNext);
              if (Math.abs(nx - x) < 1e-14) {
                x = nx;
                break;
              }
              x = nx;
            }

            for (let j = 0; j < ne; j++) {
              val[j][lOff + (prevShooter[j] === 0 ? s0S1 + s1 : s1S0 + s0)] = aa[j] + bb[j] * x;
            }
            this.statesSolved += ne;
            if (onProgress && this.statesSolved >= this.nextProgress) {
              onProgress(this.statesSolved);
              this.nextProgress = this.statesSolved + 20000;
            }
          }
        }
      }
    }
  }

  // ---------- Value lookups (missiles & sparse engagement) ----------

  private engageValue(s0: number, s1: number, r0: number, r1: number, j: number): number {
    if (s0 === 0) return 0;
    if (s1 === 0) return 1;
    if (!this.side1HasCannons) {
      // Side 1 has no cannons: attacker wins iff side 0 still has a living cannon ship.
      return this.side0HasCannons && this.codecs[0].hasLivingCannon(s0) ? 1 : 0;
    }
    if (!this.side0HasCannons) {
      // Side 0 has no cannons: defender always wins (either kills attacker or stalemate).
      return 0;
    }
    if (!this.codecs[0].hasLivingCannon(s0) && !this.codecs[1].hasLivingCannon(s1)) return 0;

    if (this.denseVal) {
      const rl = r1 * (this.R0 + 1) + r0;
      return this.denseVal[j][this.denseIndex(j, s0, s1, rl)];
    }

    const ne = this.engageOrder.length;
    const k = this.slotKey(s0, s1, r0, r1, j, ne);
    const cached = this.sparseEngage.get(k);
    if (cached !== undefined) return cached;
    this.solveRoundSparse(s0, s1, r0, r1);
    return this.sparseEngage.get(k)!;
  }

  private solveRoundSparse(s0: number, s1: number, r0: number, r1: number) {
    const ne = this.engageOrder.length;
    const hitExp = new Float64Array(ne);
    const pMissArr = new Float64Array(ne);
    const missRerollArr = new Float64Array(ne);

    for (let j = 0; j < ne; j++) {
      const g = this.engageOrder[j];
      const side = this.engageSide[j] as SideIdx;
      const alive = this.codecs[side].aliveIn(side === 0 ? s0 : s1, this.engageLocal[j]);
      if (alive === 0) {
        hitExp[j] = 0;
        pMissArr[j] = 1;
        missRerollArr[j] = side === 0 ? -Infinity : Infinity;
        continue;
      }
      const nj = this.nextIdx[j];
      const rShooter = side === 0 ? r0 : r1;
      const enemyIdx = side === 0 ? s1 : s0;

      if (rShooter === 0) {
        const tree = this.shared.getFast(g, 'cannons', alive, enemyIdx);
        pMissArr[j] = tree.pStay;
        hitExp[j] = evalChanceFn(tree, side, (e) =>
          side === 0 ? this.engageValue(s0, e, r0, r1, nj) : this.engageValue(e, s1, r0, r1, nj),
        );
        missRerollArr[j] = side === 0 ? -Infinity : Infinity;
      } else {
        const rtree = this.shared.getReroll(g, 'cannons', alive, enemyIdx, rShooter);
        pMissArr[j] = rtree.pMiss;

        let bestMiss = side === 0 ? -Infinity : Infinity;
        for (let o = 0; o < rtree.missRerollOptions.length; o++) {
          const opt = rtree.missRerollOptions[o];
          const nr0 = side === 0 ? opt.rerollsAfter : r0;
          const nr1 = side === 1 ? opt.rerollsAfter : r1;
          const v = evalChanceFn(opt, side, (e) =>
            side === 0 ? this.engageValue(s0, e, nr0, nr1, nj) : this.engageValue(e, s1, nr0, nr1, nj),
          );
          if (side === 0 ? v > bestMiss : v < bestMiss) bestMiss = v;
        }
        missRerollArr[j] = bestMiss;

        let exp = 0;
        for (let b = 0; b < rtree.hitBranches.length; b++) {
          const br = rtree.hitBranches[b];
          let best = bestOfEnemiesFn(br.keepEnemies, side, (e) =>
            side === 0 ? this.engageValue(s0, e, r0, r1, nj) : this.engageValue(e, s1, r0, r1, nj),
          );
          for (let o = 0; o < br.rerollOptions.length; o++) {
            const opt = br.rerollOptions[o];
            const nr0 = side === 0 ? opt.rerollsAfter : r0;
            const nr1 = side === 1 ? opt.rerollsAfter : r1;
            const v = evalChanceFn(opt, side, (e) =>
              side === 0 ? this.engageValue(s0, e, nr0, nr1, nj) : this.engageValue(e, s1, nr0, nr1, nj),
            );
            if (side === 0 ? v > best : v < best) best = v;
          }
          exp += br.p * best;
        }
        hitExp[j] = exp;
      }
    }

    const aa = new Float64Array(ne);
    const bb = new Float64Array(ne);
    let x = 0.5;
    const maxIter = r0 === 0 && r1 === 0 ? 1 : 60;
    for (let iter = 0; iter < maxIter; iter++) {
      let aNext = 0;
      let bNext = 1;
      for (let j = ne - 1; j >= 0; j--) {
        const side = this.engageSide[j];
        const rv = missRerollArr[j];
        let mA = aNext;
        let mB = bNext;
        if (side === 0 ? rv > aNext + bNext * x + 1e-15 : rv < aNext + bNext * x - 1e-15) {
          mA = rv;
          mB = 0;
        }
        aNext = hitExp[j] + pMissArr[j] * mA;
        bNext = pMissArr[j] * mB;
        aa[j] = aNext;
        bb[j] = bNext;
      }
      const nx = bNext >= 1 - 1e-15 ? 0 : aNext / (1 - bNext);
      if (Math.abs(nx - x) < 1e-14 || maxIter === 1) {
        x = nx;
        break;
      }
      x = nx;
    }

    for (let j = 0; j < ne; j++) {
      this.sparseEngage.set(this.slotKey(s0, s1, r0, r1, j, ne), aa[j] + bb[j] * x);
    }
    this.countState(ne);
  }

  private missileValue(s0: number, s1: number, r0: number, r1: number, idx: number): number {
    if (s0 === 0) return 0;
    if (s1 === 0) return 1;
    const nm = this.missileOrder.length;
    if (idx >= nm) return this.engageValue(s0, s1, r0, r1, 0);

    const k = this.slotKey(s0, s1, r0, r1, idx, nm);
    const cached = this.missileMemo.get(k);
    if (cached !== undefined) return cached;

    const g = this.missileOrder[idx];
    const side = this.groups[g].side;
    const alive = this.codecs[side].aliveIn(side === 0 ? s0 : s1, this.local[g]);
    const rShooter = side === 0 ? r0 : r1;
    const enemyIdx = side === 0 ? s1 : s0;

    let v: number;
    if (alive === 0) {
      v = this.missileValue(s0, s1, r0, r1, idx + 1);
    } else if (rShooter === 0) {
      const tree = this.shared.getFast(g, 'missiles', alive, enemyIdx);
      const hitV = evalChanceFn(tree, side, (e) =>
        side === 0 ? this.missileValue(s0, e, r0, r1, idx + 1) : this.missileValue(e, s1, r0, r1, idx + 1),
      );
      v = hitV + (tree.pStay > 0 ? tree.pStay * this.missileValue(s0, s1, r0, r1, idx + 1) : 0);
    } else {
      const rtree = this.shared.getReroll(g, 'missiles', alive, enemyIdx, rShooter);
      // 0-hit roll: compare keeping (staying at enemyIdx, rerolls) vs rerolling
      let bestMiss = this.missileValue(s0, s1, r0, r1, idx + 1);
      for (let o = 0; o < rtree.missRerollOptions.length; o++) {
        const opt = rtree.missRerollOptions[o];
        const nr0 = side === 0 ? opt.rerollsAfter : r0;
        const nr1 = side === 1 ? opt.rerollsAfter : r1;
        const ov = evalChanceFn(opt, side, (e) =>
          side === 0 ? this.missileValue(s0, e, nr0, nr1, idx + 1) : this.missileValue(e, s1, nr0, nr1, idx + 1),
        );
        if (side === 0 ? ov > bestMiss : ov < bestMiss) bestMiss = ov;
      }
      let exp = rtree.pMiss * bestMiss;
      for (let b = 0; b < rtree.hitBranches.length; b++) {
        const br = rtree.hitBranches[b];
        let best = bestOfEnemiesFn(br.keepEnemies, side, (e) =>
          side === 0 ? this.missileValue(s0, e, r0, r1, idx + 1) : this.missileValue(e, s1, r0, r1, idx + 1),
        );
        for (let o = 0; o < br.rerollOptions.length; o++) {
          const opt = br.rerollOptions[o];
          const nr0 = side === 0 ? opt.rerollsAfter : r0;
          const nr1 = side === 1 ? opt.rerollsAfter : r1;
          const ov = evalChanceFn(opt, side, (e) =>
            side === 0 ? this.missileValue(s0, e, nr0, nr1, idx + 1) : this.missileValue(e, s1, nr0, nr1, idx + 1),
          );
          if (side === 0 ? ov > best : ov < best) best = ov;
        }
        exp += br.p * best;
      }
      v = exp;
    }

    this.missileMemo.set(k, v);
    this.countState(1);
    return v;
  }

  // ---------- Forward pass: missile phase (shared by dense and sparse) ----------

  private forwardMissiles(
    fresh0: number,
    fresh1: number,
    onTerminal: (s0: number, s1: number, m: number) => void,
    onEngage: (s0: number, s1: number, r0: number, r1: number, m: number) => void,
  ) {
    const nm = this.missileOrder.length;
    if (nm === 0) {
      if (fresh0 === 0 || fresh1 === 0) onTerminal(fresh0, fresh1, 1);
      else onEngage(fresh0, fresh1, this.R0, this.R1, 1);
      return;
    }

    interface MState {
      s0: number;
      s1: number;
      r0: number;
      r1: number;
      m: number;
    }
    let cur = new Map<number | string, MState>();
    const addTo = (map: Map<number | string, MState>, s0: number, s1: number, r0: number, r1: number, m: number) => {
      if (m === 0) return;
      if (s0 === 0 || s1 === 0) {
        onTerminal(s0, s1, m);
        return;
      }
      const k = this.stateNum(s0, s1, r0, r1);
      const ex = map.get(k);
      if (ex) ex.m += m;
      else map.set(k, { s0, s1, r0, r1, m });
    };

    addTo(cur, fresh0, fresh1, this.R0, this.R1, 1);

    for (let k = 0; k < nm; k++) {
      const next = new Map<number | string, MState>();
      const g = this.missileOrder[k];
      const side = this.groups[g].side;
      const loc = this.local[g];

      for (const st of cur.values()) {
        const { s0, s1, r0, r1, m } = st;
        const alive = this.codecs[side].aliveIn(side === 0 ? s0 : s1, loc);
        if (alive === 0) {
          addTo(next, s0, s1, r0, r1, m);
          continue;
        }
        const rShooter = side === 0 ? r0 : r1;
        const enemyIdx = side === 0 ? s1 : s0;
        const pushChance = (t: FastTree | RerollChance, massScale: number, nr0: number, nr1: number) => {
          const valOf = (e: number) =>
            side === 0 ? this.missileValue(s0, e, nr0, nr1, k + 1) : this.missileValue(e, s1, nr0, nr1, k + 1);
          const emit = (e: number, dm: number) => {
            if (side === 0) addTo(next, s0, e, nr0, nr1, dm);
            else addTo(next, e, s1, nr0, nr1, dm);
          };
          const fp = t.forcedProb;
          const fe = t.forcedEnemy;
          for (let i = 0; i < fp.length; i++) emit(fe[i], massScale * fp[i]);
          const cp = t.choiceProb;
          const co = t.choiceOffsets;
          const ce = t.choiceEnemies;
          for (let i = 0; i < cp.length; i++) {
            const bestE = bestEnemyIndexFn(ce.subarray(co[i], co[i + 1]), side, valOf);
            emit(bestE, massScale * cp[i]);
          }
        };

        if (rShooter === 0) {
          const tree = this.shared.getFast(g, 'missiles', alive, enemyIdx);
          if (tree.pStay > 0) addTo(next, s0, s1, r0, r1, m * tree.pStay);
          pushChance(tree, m, r0, r1);
        } else {
          const rtree = this.shared.getReroll(g, 'missiles', alive, enemyIdx, rShooter);
          // 0-hit roll
          if (rtree.pMiss > 0) {
            let bestVal = this.missileValue(s0, s1, r0, r1, k + 1);
            let bestOpt: RerollChance | null = null;
            for (let o = 0; o < rtree.missRerollOptions.length; o++) {
              const opt = rtree.missRerollOptions[o];
              const nr0 = side === 0 ? opt.rerollsAfter : r0;
              const nr1 = side === 1 ? opt.rerollsAfter : r1;
              const v = evalChanceFn(opt, side, (e) =>
                side === 0 ? this.missileValue(s0, e, nr0, nr1, k + 1) : this.missileValue(e, s1, nr0, nr1, k + 1),
              );
              if (side === 0 ? v > bestVal + 1e-15 : v < bestVal - 1e-15) {
                bestVal = v;
                bestOpt = opt;
              }
            }
            if (!bestOpt) {
              addTo(next, s0, s1, r0, r1, m * rtree.pMiss);
            } else {
              const nr0 = side === 0 ? bestOpt.rerollsAfter : r0;
              const nr1 = side === 1 ? bestOpt.rerollsAfter : r1;
              pushChance(bestOpt, m * rtree.pMiss, nr0, nr1);
            }
          }
          // >= 1-hit rolls
          for (let b = 0; b < rtree.hitBranches.length; b++) {
            const br = rtree.hitBranches[b];
            const valKeep = (e: number) =>
              side === 0 ? this.missileValue(s0, e, r0, r1, k + 1) : this.missileValue(e, s1, r0, r1, k + 1);
            let bestVal = bestOfEnemiesFn(br.keepEnemies, side, valKeep);
            let bestOpt: RerollChance | null = null;
            for (let o = 0; o < br.rerollOptions.length; o++) {
              const opt = br.rerollOptions[o];
              const nr0 = side === 0 ? opt.rerollsAfter : r0;
              const nr1 = side === 1 ? opt.rerollsAfter : r1;
              const v = evalChanceFn(opt, side, (e) =>
                side === 0 ? this.missileValue(s0, e, nr0, nr1, k + 1) : this.missileValue(e, s1, nr0, nr1, k + 1),
              );
              if (side === 0 ? v > bestVal + 1e-15 : v < bestVal - 1e-15) {
                bestVal = v;
                bestOpt = opt;
              }
            }
            if (!bestOpt) {
              const bestE = bestEnemyIndexFn(br.keepEnemies, side, valKeep);
              if (side === 0) addTo(next, s0, bestE, r0, r1, m * br.p);
              else addTo(next, bestE, s1, r0, r1, m * br.p);
            } else {
              const nr0 = side === 0 ? bestOpt.rerollsAfter : r0;
              const nr1 = side === 1 ? bestOpt.rerollsAfter : r1;
              pushChance(bestOpt, m * br.p, nr0, nr1);
            }
          }
        }
      }
      cur = next;
    }

    for (const st of cur.values()) onEngage(st.s0, st.s1, st.r0, st.r1, st.m);
  }

  // ---------- Active-only reverse-topological forward pass (halves peak RAM) ----------

  private forwardDense(fresh0: number, fresh1: number): SurvivorOutcome[] {
    const ne = this.engageOrder.length;
    const S0 = this.S0;
    const S1 = this.S1;
    const layerSize = this.layerSize;
    const R0 = this.R0;
    const R1 = this.R1;
    const nR = this.nR;
    const r0Stride = R0 + 1;
    const val = this.denseVal!;

    const attWin = new Float64Array(S0);
    const defWin = new Float64Array(S1);

    // Sparse active rows indexed by rl * S0 + s0 -> Map<s1, Float64Array(ne)>.
    // Only ~1-5% of states ever receive positive mass under optimal play.
    const activeRows: (Map<number, Float64Array> | undefined)[] = new Array(nR * S0);
    const heap = new Int32Array(S1 + 1);
    let heapLen = 0;
    let curRl = -1;
    let curS0 = -1;
    let curRow: Map<number, Float64Array> | null = null;

    const heapPush = (v: number) => {
      let i = heapLen++;
      heap[i] = v;
      while (i > 0) {
        const p = (i - 1) >> 1;
        if (heap[p] >= heap[i]) break;
        const tmp = heap[p];
        heap[p] = heap[i];
        heap[i] = tmp;
        i = p;
      }
    };

    const heapPop = (): number => {
      const top = heap[0];
      const last = heap[--heapLen];
      if (heapLen > 0) {
        let i = 0;
        while (true) {
          let l = (i << 1) + 1;
          if (l >= heapLen) break;
          const r = l + 1;
          if (r < heapLen && heap[r] > heap[l]) l = r;
          if (last >= heap[l]) break;
          heap[i] = heap[l];
          i = l;
        }
        heap[i] = last;
      }
      return top;
    };

    const addMass = (s0: number, s1: number, rl: number, slot: number, dm: number) => {
      if (dm === 0) return;
      if (s0 === 0) {
        defWin[s1] += dm;
        return;
      }
      if (s1 === 0) {
        attWin[s0] += dm;
        return;
      }
      if (rl === curRl && s0 === curS0) {
        let arr = curRow!.get(s1);
        if (!arr) {
          arr = new Float64Array(ne);
          curRow!.set(s1, arr);
          heapPush(s1);
        }
        arr[slot] += dm;
        return;
      }
      const rIdx = rl * S0 + s0;
      let row = activeRows[rIdx];
      if (!row) {
        row = new Map();
        activeRows[rIdx] = row;
      }
      let arr = row.get(s1);
      if (!arr) {
        arr = new Float64Array(ne);
        row.set(s1, arr);
      }
      arr[slot] += dm;
    };

    this.forwardMissiles(
      fresh0,
      fresh1,
      (s0, s1, m) => {
        if (s0 === 0) defWin[s1] += m;
        else attWin[s0] += m;
      },
      (s0, s1, r0, r1, m) => {
        const rl = r1 * r0Stride + r0;
        addMass(s0, s1, rl, 0, m);
      },
    );

    const c0 = this.codecs[0];
    const c1 = this.codecs[1];
    const hasC0 = c0.hasCannon;
    const hasC1 = c1.hasCannon;
    const alive0 = c0.aliveAt;
    const alive1 = c1.aliveAt;
    const ng0 = c0.nGroups;
    const ng1 = c1.nGroups;
    const engageOrder = this.engageOrder;
    const engageSide = this.engageSide;
    const engageLocal = this.engageLocal;
    const nextIdx = this.nextIdx;
    const prevShooter = this.prevShooter;
    const shared = this.shared;
    const arena = shared.arena;

    const u = new Float64Array(ne);
    const M = new Float64Array(ne);
    const treeIds = new Int32Array(ne);
    const missOpts: (RerollChance | null)[] = new Array(ne);

    const pushArena = (
      id: number,
      scale: number,
      side: SideIdx,
      V: Float64Array,
      vBase: number,
      eStride: number,
      s0: number,
      s1: number,
      dstRl: number,
      nj: number,
    ) => {
      if (id === 0) return;
      const fp = arena.forcedProb;
      const fe = arena.forcedEnemy;
      for (let i = arena.fStart[id], end = arena.fEnd[id]; i < end; i++) {
        const en = fe[i];
        const dm = scale * fp[i];
        if (side === 0) addMass(s0, en, dstRl, nj, dm);
        else addMass(en, s1, dstRl, nj, dm);
      }
      const cp = arena.choiceProb;
      const co = arena.choiceOff;
      const ce = arena.choiceEnemy;
      if (side === 0) {
        for (let ci = arena.cStart[id], ceEnd = arena.cEnd[id]; ci < ceEnd; ci++) {
          let k = co[ci];
          const end = co[ci + 1];
          let bestE = ce[k];
          let bestVal = V[vBase + bestE * eStride];
          for (k++; k < end; k++) {
            const e = ce[k];
            const v = V[vBase + e * eStride];
            if (v > bestVal + 1e-15) {
              bestVal = v;
              bestE = e;
            }
          }
          addMass(s0, bestE, dstRl, nj, scale * cp[ci]);
        }
      } else {
        for (let ci = arena.cStart[id], ceEnd = arena.cEnd[id]; ci < ceEnd; ci++) {
          let k = co[ci];
          const end = co[ci + 1];
          let bestE = ce[k];
          let bestVal = V[vBase + bestE * eStride];
          for (k++; k < end; k++) {
            const e = ce[k];
            const v = V[vBase + e * eStride];
            if (v < bestVal - 1e-15) {
              bestVal = v;
              bestE = e;
            }
          }
          addMass(bestE, s1, dstRl, nj, scale * cp[ci]);
        }
      }
    };

    const pushChanceReroll = (
      t: RerollChance,
      scale: number,
      side: SideIdx,
      V: Float64Array,
      vBase: number,
      s0: number,
      s1: number,
      dstRl: number,
      nj: number,
    ) => {
      const fp = t.forcedProb;
      const fe = t.forcedEnemy;
      for (let i = 0; i < fp.length; i++) {
        const en = fe[i];
        const dm = scale * fp[i];
        if (side === 0) addMass(s0, en, dstRl, nj, dm);
        else addMass(en, s1, dstRl, nj, dm);
      }
      const cp = t.choiceProb;
      const co = t.choiceOffsets;
      const ce = t.choiceEnemies;
      if (side === 0) {
        for (let i = 0; i < cp.length; i++) {
          let k = co[i];
          const end = co[i + 1];
          let bestE = ce[k];
          let bestVal = V[vBase + bestE];
          for (k++; k < end; k++) {
            const e = ce[k];
            const v = V[vBase + e];
            if (v > bestVal + 1e-15) {
              bestVal = v;
              bestE = e;
            }
          }
          addMass(s0, bestE, dstRl, nj, scale * cp[i]);
        }
      } else {
        for (let i = 0; i < cp.length; i++) {
          let k = co[i];
          const end = co[i + 1];
          let bestE = ce[k];
          let bestVal = V[vBase + bestE];
          for (k++; k < end; k++) {
            const e = ce[k];
            const v = V[vBase + e];
            if (v < bestVal - 1e-15) {
              bestVal = v;
              bestE = e;
            }
          }
          addMass(bestE, s1, dstRl, nj, scale * cp[i]);
        }
      }
    };

    for (let r1 = R1; r1 >= 0; r1--) {
      for (let r0 = R0; r0 >= 0; r0--) {
        const rl = r1 * r0Stride + r0;
        const lOff = rl * layerSize;
        const noRerolls = r0 === 0 && r1 === 0;
        curRl = rl;

        for (let s0 = S0 - 1; s0 >= 1; s0--) {
          const rIdx = rl * S0 + s0;
          const row = activeRows[rIdx];
          if (!row) continue;
          activeRows[rIdx] = undefined;
          curS0 = s0;
          curRow = row;
          heapLen = 0;
          for (const s1 of row.keys()) heapPush(s1);

          const hc0 = hasC0[s0];
          const aBase0 = s0 * ng0;
          const s0S1 = s0 * S1;

          while (heapLen > 0) {
            const s1 = heapPop();
            const eIn = row.get(s1)!;
            row.delete(s1);
            let sumE = 0;
            for (let j = 0; j < ne; j++) sumE += eIn[j];
            if (sumE === 0) continue;

            if ((hc0 | hasC1[s1]) === 0) {
              defWin[s1] += sumE;
              continue;
            }
            const aBase1 = s1 * ng1;
            const s1S0 = s1 * S0;

            if (noRerolls) {
              for (let j = 0; j < ne; j++) {
                const side = engageSide[j];
                const alive = side === 0 ? alive0[aBase0 + engageLocal[j]] : alive1[aBase1 + engageLocal[j]];
                if (alive === 0) {
                  treeIds[j] = 0;
                  u[j] = 1;
                } else {
                  const id = shared.getArenaId(engageOrder[j], 'cannons', alive, side === 0 ? s1 : s0);
                  treeIds[j] = id;
                  u[j] = arena.pStay[id];
                }
              }
              let suf = 1;
              let carry = 0;
              for (let j = ne - 1; j >= 1; j--) {
                suf *= u[j];
                carry += eIn[j] * suf;
              }
              carry += eIn[0];
              const loop = suf * u[0];
              M[0] = carry / (1 - loop);
              for (let j = 1; j < ne; j++) M[j] = eIn[j] + M[j - 1] * u[j - 1];

              for (let j = 0; j < ne; j++) {
                const mj = M[j];
                if (mj === 0) continue;
                const id = treeIds[j];
                if (id === 0) continue;
                const side = engageSide[j] as SideIdx;
                const nj = nextIdx[j];
                const ownMajor = this.layoutMajor[nj] === side;
                const vBase = lOff + (ownMajor ? (side === 0 ? s0S1 : s1S0) : side === 0 ? s0 : s1);
                const eStride = ownMajor ? 1 : side === 0 ? S0 : S1;
                pushArena(id, mj, side, val[nj], vBase, eStride, s0, s1, rl, nj);
              }
            } else {
              for (let j = 0; j < ne; j++) {
                const side = engageSide[j] as SideIdx;
                const alive = side === 0 ? alive0[aBase0 + engageLocal[j]] : alive1[aBase1 + engageLocal[j]];
                missOpts[j] = null;
                if (alive === 0) {
                  u[j] = 1;
                  continue;
                }
                const rShooter = side === 0 ? r0 : r1;
                if (rShooter === 0) {
                  const id = shared.getArenaId(engageOrder[j], 'cannons', alive, side === 0 ? s1 : s0);
                  treeIds[j] = id;
                  u[j] = arena.pStay[id];
                } else {
                  const rtree = shared.getReroll(engageOrder[j], 'cannons', alive, side === 0 ? s1 : s0, rShooter);
                  const nj = nextIdx[j];
                  const V = val[nj];
                  const rowBase = side === 0 ? s0S1 : s1S0;
                  let bestVal = V[lOff + (prevShooter[nj] === 0 ? s0S1 + s1 : s1S0 + s0)];
                  let bestOpt: RerollChance | null = null;
                  for (let o = 0; o < rtree.missRerollOptions.length; o++) {
                    const opt = rtree.missRerollOptions[o];
                    const oRl = side === 0 ? r1 * r0Stride + opt.rerollsAfter : opt.rerollsAfter * r0Stride + r0;
                    const v = evalChanceDense(opt, V, oRl * layerSize + rowBase, side);
                    if (side === 0 ? v > bestVal + 1e-15 : v < bestVal - 1e-15) {
                      bestVal = v;
                      bestOpt = opt;
                    }
                  }
                  if (bestOpt) {
                    u[j] = 0;
                    missOpts[j] = bestOpt;
                  } else {
                    u[j] = rtree.pMiss;
                  }
                }
              }

              let suf = 1;
              let carry = 0;
              for (let j = ne - 1; j >= 1; j--) {
                suf *= u[j];
                carry += eIn[j] * suf;
              }
              carry += eIn[0];
              const loop = suf * u[0];
              M[0] = carry / (1 - loop);
              for (let j = 1; j < ne; j++) M[j] = eIn[j] + M[j - 1] * u[j - 1];

              for (let j = 0; j < ne; j++) {
                const mj = M[j];
                if (mj === 0) continue;
                const side = engageSide[j] as SideIdx;
                const alive = side === 0 ? alive0[aBase0 + engageLocal[j]] : alive1[aBase1 + engageLocal[j]];
                if (alive === 0) continue;
                const nj = nextIdx[j];
                const V = val[nj];
                const rowBase = side === 0 ? s0S1 : s1S0;
                const rShooter = side === 0 ? r0 : r1;

                if (rShooter === 0) {
                  pushArena(treeIds[j], mj, side, V, lOff + rowBase, 1, s0, s1, rl, nj);
                } else {
                  const rtree = shared.getReroll(engageOrder[j], 'cannons', alive, side === 0 ? s1 : s0, rShooter);
                  const mOpt = missOpts[j];
                  if (mOpt && rtree.pMiss > 0) {
                    const oRl = side === 0 ? r1 * r0Stride + mOpt.rerollsAfter : mOpt.rerollsAfter * r0Stride + r0;
                    pushChanceReroll(mOpt, mj * rtree.pMiss, side, V, oRl * layerSize + rowBase, s0, s1, oRl, nj);
                  }
                  for (let b = 0; b < rtree.hitBranches.length; b++) {
                    const br = rtree.hitBranches[b];
                    let bestVal = bestOfEnemiesDense(br.keepEnemies, V, lOff + rowBase, side);
                    let bestOpt: RerollChance | null = null;
                    for (let o = 0; o < br.rerollOptions.length; o++) {
                      const opt = br.rerollOptions[o];
                      const oRl = side === 0 ? r1 * r0Stride + opt.rerollsAfter : opt.rerollsAfter * r0Stride + r0;
                      const v = evalChanceDense(opt, V, oRl * layerSize + rowBase, side);
                      if (side === 0 ? v > bestVal + 1e-15 : v < bestVal - 1e-15) {
                        bestVal = v;
                        bestOpt = opt;
                      }
                    }
                    if (!bestOpt) {
                      const bestE = bestEnemyIndexDense(br.keepEnemies, V, lOff + rowBase, side);
                      const dm = mj * br.p;
                      if (side === 0) addMass(s0, bestE, rl, nj, dm);
                      else addMass(bestE, s1, rl, nj, dm);
                    } else {
                      const oRl = side === 0 ? r1 * r0Stride + bestOpt.rerollsAfter : bestOpt.rerollsAfter * r0Stride + r0;
                      pushChanceReroll(bestOpt, mj * br.p, side, V, oRl * layerSize + rowBase, s0, s1, oRl, nj);
                    }
                  }
                }
              }
            }
          }
          curRow = null;
        }
      }
    }

    return this.collectOutcomes(attWin, defWin);
  }

  // ---------- Sparse forward pass (fallback when not using dense bottom-up) ----------

  private forwardSparse(fresh0: number, fresh1: number): SurvivorOutcome[] {
    const outcomes = new Map<string, SurvivorOutcome>();
    const finishSide = (w: SideIdx, sideIdx: number, m: number) => {
      if (m === 0) return;
      const winner = w === 0 ? 'attacker' : 'defender';
      const survivors = this.sides[w].groups.map(() => 0);
      const codec = this.codecs[w];
      for (let i = 0; i < codec.nGroups; i++) survivors[codec.groups[i].index] = codec.aliveIn(sideIdx, i);
      const k = winner + ':' + survivors.join(',');
      let o = outcomes.get(k);
      if (!o) {
        o = { winner, survivors, probability: 0 };
        outcomes.set(k, o);
      }
      o.probability += m;
    };

    const ne = this.engageOrder.length;
    interface Entry {
      s0: number;
      s1: number;
      r0: number;
      r1: number;
      e: Float64Array;
    }
    const buckets = new Map<number, Map<number | string, Entry>>();
    const addEngage = (s0: number, s1: number, r0: number, r1: number, idx: number, m: number) => {
      if (m === 0) return;
      if (s0 === 0) {
        finishSide(1, s1, m);
        return;
      }
      if (s1 === 0) {
        finishSide(0, s0, m);
        return;
      }
      if (!this.side1HasCannons) {
        if (this.side0HasCannons && this.codecs[0].hasLivingCannon(s0)) finishSide(0, s0, m);
        else finishSide(1, s1, m);
        return;
      }
      if (!this.side0HasCannons) {
        finishSide(1, s1, m);
        return;
      }
      const p =
        this.codecs[0].progressOf(s0) + this.codecs[1].progressOf(s1) + (this.R0 - r0) + (this.R1 - r1);
      let b = buckets.get(p);
      if (!b) buckets.set(p, (b = new Map()));
      const k = this.stateNum(s0, s1, r0, r1);
      let entry = b.get(k);
      if (!entry) {
        entry = { s0, s1, r0, r1, e: new Float64Array(ne) };
        b.set(k, entry);
      }
      entry.e[idx] += m;
    };

    this.forwardMissiles(
      fresh0,
      fresh1,
      (s0, s1, m) => {
        if (s0 === 0) finishSide(1, s1, m);
        else finishSide(0, s0, m);
      },
      (s0, s1, r0, r1, m) => addEngage(s0, s1, r0, r1, 0, m),
    );

    const u = new Float64Array(ne);
    const M = new Float64Array(ne);
    const missOpts: (RerollChance | null)[] = new Array(ne);

    while (buckets.size > 0) {
      let minP = Infinity;
      for (const p of buckets.keys()) if (p < minP) minP = p;
      const bucket = buckets.get(minP)!;
      buckets.delete(minP);

      for (const { s0, s1, r0, r1, e } of bucket.values()) {
        let sumE = 0;
        for (let j = 0; j < ne; j++) sumE += e[j];
        if (sumE === 0) continue;
        if (!this.codecs[0].hasLivingCannon(s0) && !this.codecs[1].hasLivingCannon(s1)) {
          finishSide(1, s1, sumE);
          continue;
        }

        for (let j = 0; j < ne; j++) {
          const g = this.engageOrder[j];
          const side = this.engageSide[j] as SideIdx;
          const alive = this.codecs[side].aliveIn(side === 0 ? s0 : s1, this.engageLocal[j]);
          missOpts[j] = null;
          if (alive === 0) {
            u[j] = 1;
            continue;
          }
          const rShooter = side === 0 ? r0 : r1;
          const enemyIdx = side === 0 ? s1 : s0;
          if (rShooter === 0) {
            u[j] = this.shared.getFast(g, 'cannons', alive, enemyIdx).pStay;
          } else {
            const rtree = this.shared.getReroll(g, 'cannons', alive, enemyIdx, rShooter);
            const nj = this.nextIdx[j];
            let bestVal = this.engageValue(s0, s1, r0, r1, nj);
            let bestOpt: RerollChance | null = null;
            for (let o = 0; o < rtree.missRerollOptions.length; o++) {
              const opt = rtree.missRerollOptions[o];
              const nr0 = side === 0 ? opt.rerollsAfter : r0;
              const nr1 = side === 1 ? opt.rerollsAfter : r1;
              const v = evalChanceFn(opt, side, (en) =>
                side === 0 ? this.engageValue(s0, en, nr0, nr1, nj) : this.engageValue(en, s1, nr0, nr1, nj),
              );
              if (side === 0 ? v > bestVal + 1e-15 : v < bestVal - 1e-15) {
                bestVal = v;
                bestOpt = opt;
              }
            }
            if (bestOpt) {
              u[j] = 0;
              missOpts[j] = bestOpt;
            } else {
              u[j] = rtree.pMiss;
            }
          }
        }

        let suf = 1;
        let carry = 0;
        for (let j = ne - 1; j >= 1; j--) {
          suf *= u[j];
          carry += e[j] * suf;
        }
        carry += e[0];
        const loop = suf * u[0];
        M[0] = carry / (1 - loop);
        for (let j = 1; j < ne; j++) M[j] = e[j] + M[j - 1] * u[j - 1];

        for (let j = 0; j < ne; j++) {
          const mj = M[j];
          if (mj === 0) continue;
          const g = this.engageOrder[j];
          const side = this.engageSide[j] as SideIdx;
          const alive = this.codecs[side].aliveIn(side === 0 ? s0 : s1, this.engageLocal[j]);
          if (alive === 0) continue;
          const nj = this.nextIdx[j];
          const rShooter = side === 0 ? r0 : r1;
          const enemyIdx = side === 0 ? s1 : s0;

          const pushChanceSparse = (t: FastTree | RerollChance, scale: number, nr0: number, nr1: number) => {
            const valOf = (en: number) =>
              side === 0 ? this.engageValue(s0, en, nr0, nr1, nj) : this.engageValue(en, s1, nr0, nr1, nj);
            const emit = (en: number, dm: number) => {
              if (side === 0) addEngage(s0, en, nr0, nr1, nj, dm);
              else addEngage(en, s1, nr0, nr1, nj, dm);
            };
            const fp = t.forcedProb;
            const fe = t.forcedEnemy;
            for (let i = 0; i < fp.length; i++) emit(fe[i], scale * fp[i]);
            const cp = t.choiceProb;
            const co = t.choiceOffsets;
            const ce = t.choiceEnemies;
            for (let i = 0; i < cp.length; i++) {
              const bestE = bestEnemyIndexFn(ce.subarray(co[i], co[i + 1]), side, valOf);
              emit(bestE, scale * cp[i]);
            }
          };

          if (rShooter === 0) {
            pushChanceSparse(this.shared.getFast(g, 'cannons', alive, enemyIdx), mj, r0, r1);
          } else {
            const rtree = this.shared.getReroll(g, 'cannons', alive, enemyIdx, rShooter);
            const mOpt = missOpts[j];
            if (mOpt && rtree.pMiss > 0) {
              const nr0 = side === 0 ? mOpt.rerollsAfter : r0;
              const nr1 = side === 1 ? mOpt.rerollsAfter : r1;
              pushChanceSparse(mOpt, mj * rtree.pMiss, nr0, nr1);
            }
            for (let b = 0; b < rtree.hitBranches.length; b++) {
              const br = rtree.hitBranches[b];
              const valKeep = (en: number) =>
                side === 0 ? this.engageValue(s0, en, r0, r1, nj) : this.engageValue(en, s1, r0, r1, nj);
              let bestVal = bestOfEnemiesFn(br.keepEnemies, side, valKeep);
              let bestOpt: RerollChance | null = null;
              for (let o = 0; o < br.rerollOptions.length; o++) {
                const opt = br.rerollOptions[o];
                const nr0 = side === 0 ? opt.rerollsAfter : r0;
                const nr1 = side === 1 ? opt.rerollsAfter : r1;
                const v = evalChanceFn(opt, side, (en) =>
                  side === 0 ? this.engageValue(s0, en, nr0, nr1, nj) : this.engageValue(en, s1, nr0, nr1, nj),
                );
                if (side === 0 ? v > bestVal + 1e-15 : v < bestVal - 1e-15) {
                  bestVal = v;
                  bestOpt = opt;
                }
              }
              if (!bestOpt) {
                const bestE = bestEnemyIndexFn(br.keepEnemies, side, valKeep);
                if (side === 0) addEngage(s0, bestE, r0, r1, nj, mj * br.p);
                else addEngage(bestE, s1, r0, r1, nj, mj * br.p);
              } else {
                const nr0 = side === 0 ? bestOpt.rerollsAfter : r0;
                const nr1 = side === 1 ? bestOpt.rerollsAfter : r1;
                pushChanceSparse(bestOpt, mj * br.p, nr0, nr1);
              }
            }
          }
        }
      }
    }

    return [...outcomes.values()].sort((a, b) => b.probability - a.probability);
  }

  private collectOutcomes(attWin: Float64Array, defWin: Float64Array): SurvivorOutcome[] {
    const outcomes = new Map<string, SurvivorOutcome>();
    const addSide = (w: SideIdx, arr: Float64Array) => {
      const winner = w === 0 ? 'attacker' : 'defender';
      const codec = this.codecs[w];
      const nSideGroups = this.sides[w].groups.length;
      for (let idx = 1; idx < arr.length; idx++) {
        const m = arr[idx];
        if (m === 0) continue;
        const survivors = new Array(nSideGroups).fill(0);
        for (let i = 0; i < codec.nGroups; i++) survivors[codec.groups[i].index] = codec.aliveIn(idx, i);
        const k = winner + ':' + survivors.join(',');
        let o = outcomes.get(k);
        if (!o) {
          o = { winner, survivors, probability: 0 };
          outcomes.set(k, o);
        }
        o.probability += m;
      }
    };
    addSide(0, attWin);
    addSide(1, defWin);
    return [...outcomes.values()].sort((a, b) => b.probability - a.probability);
  }
}
