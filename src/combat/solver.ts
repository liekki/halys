// Exact battle solver. See docs/specs/2026-12-20-eclipse-combat-calculator-design.md §5.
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
//   zero-allocation reverse-topological forward pass. Sparse / missile-divergent / high-limit
//   battles automatically fall back to top-down memoization over the same compact trees.

import {
  buildFlatGroup,
  hasDice,
  HitEngine,
  reachableDamages,
  SideCodec,
  sideHitDamages,
  UNCHANGED_FAST_TREE,
  UNCHANGED_REROLL_TREE,
  type FastTree,
  type FlatGroup,
  type RerollChance,
  type RerollTree,
  type SideIdx,
} from './state';
import { TooLargeError, type Battle, type BattleResult, type Side, type SurvivorOutcome } from './types';

export const DEFAULT_STATE_LIMIT = 12_000_000;
/** Use dense Float64Arrays when the engagement value table fits in this many slots. */
const DENSE_MAX_SLOTS = 12_000_000;

export interface SolveOptions {
  stateLimit?: number;
  onProgress?: (states: number) => void;
}

export function solveBattle(battle: Battle, opts: SolveOptions = {}): BattleResult {
  const dmgTo0 = sideHitDamages(battle.defender, 'all');
  const dmgTo1 = sideHitDamages(battle.attacker, 'all');
  const cannonTo0 = sideHitDamages(battle.defender, 'cannons');
  const cannonTo1 = sideHitDamages(battle.attacker, 'cannons');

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
  const shared = new TreeStore(groups, codecs, engines, [battle.attacker, battle.defender]);

  const attackerOrders = tieOrders(groups, 0, battle.attacker.isNeutral);
  const defenderOrders = tieOrders(groups, 1, battle.defender.isNeutral);
  const tooMany = attackerOrders.length * defenderOrders.length > 24;
  const aOrders = tooMany ? attackerOrders.slice(0, 1) : attackerOrders;
  const dOrders = tooMany ? defenderOrders.slice(0, 1) : defenderOrders;

  // Defender commits to a tie order first; the attacker responds (spec §5.2).
  const orderCache = new Map<string, BattleResult>();
  let best: BattleResult | null = null;
  for (const dOrder of dOrders) {
    let bestForAttacker: BattleResult | null = null;
    for (const aOrder of aOrders) {
      const order = firingOrder(groups, aOrder, dOrder);
      const mOrd = order.filter((g) => hasDice(groups[g].profile.missiles));
      const eOrd = order.filter((g) => hasDice(groups[g].profile.cannons));
      const key = mOrd.join(',') + '|' + eOrd.join(',');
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
class TreeStore {
  private groups: FlatGroup[];
  private engines: [HitEngine, HitEngine];
  private sides: [Side, Side];
  /** fastRows[g][alive] -> array indexed by enemyIdx (shared across identical roll signatures!). */
  private fastCannonRows: (((FastTree | undefined)[] | Map<number, FastTree>)[] | null)[];
  private fastMissileRows: (((FastTree | undefined)[] | Map<number, FastTree>)[] | null)[];
  private bySig = new Map<string, (FastTree | undefined)[] | Map<number, FastTree>>();
  private rerollCache = new Map<string, RerollTree>();

  constructor(groups: FlatGroup[], codecs: [SideCodec, SideCodec], engines: [HitEngine, HitEngine], sides: [Side, Side]) {
    this.groups = groups;
    this.engines = engines;
    this.sides = sides;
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

  getFastRow(g: number, kind: 'cannons' | 'missiles', alive: number): (FastTree | undefined)[] | null {
    if (alive === 0) return null;
    const rows = (kind === 'cannons' ? this.fastCannonRows : this.fastMissileRows)[g];
    if (!rows) return null;
    const row = rows[alive];
    return Array.isArray(row) ? row : null;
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

/** All orderings a side may choose for its groups that are tied on initiative. */
function tieOrders(groups: FlatGroup[], side: SideIdx, isNeutral: boolean): number[][] {
  const mine = groups.map((g, i) => ({ g, i })).filter((x) => x.g.side === side);
  if (isNeutral) return [mine.map((x) => x.i)];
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
function firingOrder(groups: FlatGroup[], aOrder: number[], dOrder: number[]): number[] {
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
  private opts: SolveOptions;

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
    opts: SolveOptions,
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
    if (has0 && has1 && cannonGeneratesAll && codecs[0].hasFlatTables && codecs[1].hasFlatTables) {
      const totalSlots = this.layerSize * this.nR * ne;
      if (totalSlots <= DENSE_MAX_SLOTS) {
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

  run(): BattleResult {
    const fresh0 = this.codecs[0].fresh;
    const fresh1 = this.codecs[1].fresh;

    if (this.useDense) this.solveEngagementDense();

    const attackerWin =
      this.missileOrder.length > 0
        ? this.missileValue(fresh0, fresh1, this.R0, this.R1, 0)
        : this.engageValue(fresh0, fresh1, this.R0, this.R1, 0);

    const outcomes = this.useDense ? this.forwardDense(fresh0, fresh1) : this.forwardSparse(fresh0, fresh1);

    return {
      attackerWin,
      defenderWin: 1 - attackerWin,
      outcomes,
      states: this.statesSolved,
      firingOrder: this.engageOrder.map((g) => sideName(this.groups[g].side) + ': ' + this.groups[g].profile.label),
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
    return this.prevShooter[j] === 0 ? rl * this.layerSize + s0 * this.S1 + s1 : rl * this.layerSize + s1 * this.S0 + s0;
  }

  // ---------- Dense bottom-up engagement DP ----------

  private solveEngagementDense() {
    const ne = this.engageOrder.length;
    const S0 = this.S0;
    const S1 = this.S1;
    const layerSize = this.layerSize;
    const R0 = this.R0;
    const R1 = this.R1;
    const nR = this.nR;
    const val: Float64Array[] = new Array(ne);
    for (let j = 0; j < ne; j++) {
      const arr = new Float64Array(nR * layerSize);
      // Terminal s1 === 0, s0 > 0: attacker wins (1.0). s0 === 0 and stalemate stay 0.0.
      const rowMajor = this.prevShooter[j] === 0;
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
    const attFastRows: ((FastTree | undefined)[] | null)[] = new Array(ne);
    const defTrees: FastTree[][] = new Array(ne);
    for (let j = 0; j < ne; j++) {
      if (engageSide[j] === 1) {
        const cnt = this.groups[engageOrder[j]].count;
        defTrees[j] = new Array(cnt + 1);
        defTrees[j][0] = UNCHANGED_FAST_TREE;
      }
    }

    // Base layer: r0 === 0 && r1 === 0 (2D cache-tiled, FastTree, 1 pass, zero allocations).
    const TILE = 64;
    for (let b0 = 1; b0 < S0; b0 += TILE) {
      const e0 = Math.min(b0 + TILE, S0);
      for (let b1 = 1; b1 < S1; b1 += TILE) {
        const e1 = Math.min(b1 + TILE, S1);
        for (let s0 = b0; s0 < e0; s0++) {
          const hc0 = hasC0[s0];
          const aBase0 = s0 * ng0;
          for (let j = 0; j < ne; j++) {
            const g = engageOrder[j];
            if (engageSide[j] === 0) {
              const al = alive0[aBase0 + engageLocal[j]];
              rowAlive0[j] = al;
              attFastRows[j] = al > 0 ? shared.getFastRow(g, 'cannons', al) : null;
            } else {
              const dt = defTrees[j];
              const cnt = dt.length - 1;
              for (let a = 1; a <= cnt; a++) dt[a] = shared.getFast(g, 'cannons', a, s0);
            }
          }
          const s0S1 = s0 * S1;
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
              let tree: FastTree;
              let a: number;
              if (side === 0) {
                const row = attFastRows[j];
                if (!row) {
                  aa[j] = aNext;
                  bb[j] = bNext;
                  continue;
                }
                let t = row[s1];
                if (!t) t = shared.getFast(engageOrder[j], 'cannons', rowAlive0[j], s1);
                tree = t;
                a = evalFastMax(tree, V, s0S1);
              } else {
                const alive = alive1[aBase1 + engageLocal[j]];
                if (alive === 0) {
                  aa[j] = aNext;
                  bb[j] = bNext;
                  continue;
                }
                tree = defTrees[j][alive];
                a = evalFastMin(tree, V, s1S0);
              }
              const pStay = tree.pStay;
              aNext = a + pStay * aNext;
              bNext = pStay * bNext;
              aa[j] = aNext;
              bb[j] = bNext;
            }
            const x = bNext >= 1 - 1e-15 ? 0 : aNext / (1 - bNext);
            for (let j = 0; j < ne; j++) {
              val[j][prevShooter[j] === 0 ? s0S1 + s1 : s1S0 + s0] = aa[j] + bb[j] * x;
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

    if (R0 === 0 && R1 === 0) return;

    // Reroll layers: r0 + r1 > 0. Each tree is evaluated once; Newton runs on scalars only.
    const hitExp = new Float64Array(ne);
    const pMissArr = new Float64Array(ne);
    const missRerollArr = new Float64Array(ne);
    const r0Stride = R0 + 1;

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
                const rtree = shared.getReroll(engageOrder[j], 'cannons', alive, side === 0 ? s1 : s0, rShooter);
                pMissArr[j] = rtree.pMiss;

                // Best reroll value on the 0-hit roll
                let bestMiss = side === 0 ? -Infinity : Infinity;
                const mOpts = rtree.missRerollOptions;
                for (let o = 0; o < mOpts.length; o++) {
                  const opt = mOpts[o];
                  const oRl = side === 0 ? r1 * r0Stride + opt.rerollsAfter : opt.rerollsAfter * r0Stride + r0;
                  const v = evalChanceDense(opt, V, oRl * layerSize + rowBase, side);
                  if (side === 0 ? v > bestMiss : v < bestMiss) bestMiss = v;
                }
                missRerollArr[j] = bestMiss;

                // Expected value over all >= 1-hit rolls (independent of x)
                let exp = 0;
                const branches = rtree.hitBranches;
                for (let b = 0; b < branches.length; b++) {
                  const br = branches[b];
                  let best = bestOfEnemiesDense(br.keepEnemies, V, lOff + rowBase, side);
                  const rOpts = br.rerollOptions;
                  for (let o = 0; o < rOpts.length; o++) {
                    const opt = rOpts[o];
                    const oRl = side === 0 ? r1 * r0Stride + opt.rerollsAfter : opt.rerollsAfter * r0Stride + r0;
                    const v = evalChanceDense(opt, V, oRl * layerSize + rowBase, side);
                    if (side === 0 ? v > best : v < best) best = v;
                  }
                  exp += br.p * best;
                }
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

  // ---------- Dense reverse-topological forward pass (zero-allocation) ----------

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
    const mass: Float64Array[] = new Array(ne);
    for (let j = 0; j < ne; j++) mass[j] = new Float64Array(nR * layerSize);

    const attWin = new Float64Array(S0);
    const defWin = new Float64Array(S1);

    this.forwardMissiles(
      fresh0,
      fresh1,
      (s0, s1, m) => {
        if (s0 === 0) defWin[s1] += m;
        else attWin[s0] += m;
      },
      (s0, s1, r0, r1, m) => {
        const rl = r1 * r0Stride + r0;
        mass[0][this.denseIndex(0, s0, s1, rl)] += m;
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

    const eIn = new Float64Array(ne);
    const u = new Float64Array(ne);
    const M = new Float64Array(ne);
    const trees: FastTree[] = new Array(ne);
    const missOpts: (RerollChance | null)[] = new Array(ne);

    const pushChanceDense = (
      t: FastTree | RerollChance,
      scale: number,
      side: SideIdx,
      V: Float64Array,
      Mdst: Float64Array,
      base: number,
      s0: number,
      s1: number,
    ) => {
      const fp = t.forcedProb;
      const fe = t.forcedEnemy;
      for (let i = 0; i < fp.length; i++) {
        const en = fe[i];
        const dm = scale * fp[i];
        if (en === 0) {
          if (side === 0) attWin[s0] += dm;
          else defWin[s1] += dm;
        } else {
          Mdst[base + en] += dm;
        }
      }
      const cp = t.choiceProb;
      const co = t.choiceOffsets;
      const ce = t.choiceEnemies;
      if (side === 0) {
        for (let i = 0; i < cp.length; i++) {
          let k = co[i];
          const end = co[i + 1];
          let bestE = ce[k];
          let bestVal = V[base + bestE];
          for (k++; k < end; k++) {
            const e = ce[k];
            const v = V[base + e];
            if (v > bestVal + 1e-15) {
              bestVal = v;
              bestE = e;
            }
          }
          const dm = scale * cp[i];
          if (bestE === 0) attWin[s0] += dm;
          else Mdst[base + bestE] += dm;
        }
      } else {
        for (let i = 0; i < cp.length; i++) {
          let k = co[i];
          const end = co[i + 1];
          let bestE = ce[k];
          let bestVal = V[base + bestE];
          for (k++; k < end; k++) {
            const e = ce[k];
            const v = V[base + e];
            if (v < bestVal - 1e-15) {
              bestVal = v;
              bestE = e;
            }
          }
          const dm = scale * cp[i];
          if (bestE === 0) defWin[s1] += dm;
          else Mdst[base + bestE] += dm;
        }
      }
    };

    for (let r1 = R1; r1 >= 0; r1--) {
      for (let r0 = R0; r0 >= 0; r0--) {
        const rl = r1 * r0Stride + r0;
        const lOff = rl * layerSize;
        const noRerolls = r0 === 0 && r1 === 0;

        for (let s0 = S0 - 1; s0 >= 1; s0--) {
          const hc0 = hasC0[s0];
          const aBase0 = s0 * ng0;
          const s0S1 = s0 * S1;
          for (let s1 = S1 - 1; s1 >= 1; s1--) {
            const s1S0 = s1 * S0;
            let sumE = 0;
            for (let j = 0; j < ne; j++) {
              const ej = mass[j][lOff + (prevShooter[j] === 0 ? s0S1 + s1 : s1S0 + s0)];
              eIn[j] = ej;
              sumE += ej;
            }
            if (sumE === 0) continue;

            if ((hc0 | hasC1[s1]) === 0) {
              defWin[s1] += sumE;
              continue;
            }
            const aBase1 = s1 * ng1;

            if (noRerolls) {
              for (let j = 0; j < ne; j++) {
                const side = engageSide[j];
                const alive = side === 0 ? alive0[aBase0 + engageLocal[j]] : alive1[aBase1 + engageLocal[j]];
                if (alive === 0) {
                  trees[j] = UNCHANGED_FAST_TREE;
                  u[j] = 1;
                } else {
                  const t = shared.getFast(engageOrder[j], 'cannons', alive, side === 0 ? s1 : s0);
                  trees[j] = t;
                  u[j] = t.pStay;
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
                const t = trees[j];
                if (t === UNCHANGED_FAST_TREE) continue;
                const side = engageSide[j] as SideIdx;
                const nj = nextIdx[j];
                pushChanceDense(t, mj, side, val[nj], mass[nj], lOff + (side === 0 ? s0S1 : s1S0), s0, s1);
              }
            } else {
              // Reroll-capable layer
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
                  const t = shared.getFast(engageOrder[j], 'cannons', alive, side === 0 ? s1 : s0);
                  u[j] = t.pStay;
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
                const Mdst = mass[nj];
                const rowBase = side === 0 ? s0S1 : s1S0;
                const rShooter = side === 0 ? r0 : r1;

                if (rShooter === 0) {
                  const t = shared.getFast(engageOrder[j], 'cannons', alive, side === 0 ? s1 : s0);
                  pushChanceDense(t, mj, side, V, Mdst, lOff + rowBase, s0, s1);
                } else {
                  const rtree = shared.getReroll(engageOrder[j], 'cannons', alive, side === 0 ? s1 : s0, rShooter);
                  const mOpt = missOpts[j];
                  if (mOpt && rtree.pMiss > 0) {
                    const oRl = side === 0 ? r1 * r0Stride + mOpt.rerollsAfter : mOpt.rerollsAfter * r0Stride + r0;
                    pushChanceDense(mOpt, mj * rtree.pMiss, side, V, Mdst, oRl * layerSize + rowBase, s0, s1);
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
                      if (bestE === 0) {
                        if (side === 0) attWin[s0] += dm;
                        else defWin[s1] += dm;
                      } else {
                        Mdst[lOff + rowBase + bestE] += dm;
                      }
                    } else {
                      const oRl = side === 0 ? r1 * r0Stride + bestOpt.rerollsAfter : bestOpt.rerollsAfter * r0Stride + r0;
                      pushChanceDense(bestOpt, mj * br.p, side, V, Mdst, oRl * layerSize + rowBase, s0, s1);
                    }
                  }
                }
              }
            }
          }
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

const sideName = (s: SideIdx) => (s === 0 ? 'Attacker' : 'Defender');
