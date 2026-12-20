// Exact battle solver. See docs/specs/2026-12-20-eclipse-combat-calculator-design.md §5.
//
// The battle is a finite game of chance. A state is the damage on every living ship (plus Lyra
// rerolls left). Each activation is a small decision tree: chance (dice), optional choice
// (rerolls), chance (rerolled dice), choice (hit assignment). Damage only increases, so the only
// cycle is an engagement round in which nothing changes; its value is solved in closed form
// (x = a / (1 - b)), using Newton steps on the piecewise-linear case that Lyra rerolls create.
//
// Performance notes: states are integers (mixed radix over per-group damage-multiset ranks), and
// an activation's tree depends only on (shooting group, its alive count, enemy side state,
// shooter's rerolls), so trees are cached and shared by every state of the shooting side.

import { enumerateAssignments, neutralBest, type GroupDamage, type Hit, type TargetGroup } from './assign';
import { categoryProbabilities, compositions } from './dice';
import {
  DIE_COLOURS,
  DIE_DAMAGE,
  TooLargeError,
  type Battle,
  type BattleResult,
  type CombatProfile,
  type DiceCounts,
  type DieColour,
  type Side,
  type SurvivorOutcome,
} from './types';

export const DEFAULT_STATE_LIMIT = 12_000_000;
/** Use a dense Float64Array (8 bytes per slot) when the whole state space fits in this many slots. */
const DENSE_MAX_SLOTS = 12_000_000;

/** Value storage: dense typed array when the state space is small enough, else a Map. */
class Store {
  size = 0;
  private dense: Float64Array | null;
  private map = new Map<number, number>();
  constructor(slots: number) {
    this.dense = slots <= DENSE_MAX_SLOTS ? new Float64Array(slots).fill(NaN) : null;
  }
  get(k: number): number | undefined {
    if (this.dense) {
      const v = this.dense[k];
      return Number.isNaN(v) ? undefined : v;
    }
    return this.map.get(k);
  }
  set(k: number, v: number) {
    if (this.dense) {
      if (Number.isNaN(this.dense[k])) this.size++;
      this.dense[k] = v;
    } else {
      this.map.set(k, v);
      this.size = this.map.size;
    }
  }
}

type SideIdx = 0 | 1; // 0 = attacker, 1 = defender

interface FlatGroup {
  side: SideIdx;
  index: number; // index within its side's group list
  profile: CombatProfile;
  count: number;
  multisets: GroupDamage[]; // all damage multisets for this group, by rank
  rank: Map<string, number>;
}

/** Tree leaves name the enemy side's new state and the shooter's rerolls left. */
type Node =
  | { t: 'leaf'; enemy: number; rerolls: number }
  | { t: 'chance'; branches: { p: number; node: Node }[] }
  | { t: 'choice'; options: Node[] };

interface Affine {
  a: number;
  b: number;
}

export interface SolveOptions {
  stateLimit?: number;
  onProgress?: (states: number) => void;
}

export function solveBattle(battle: Battle, opts: SolveOptions = {}): BattleResult {
  const groups = flatten(battle);
  const attackerOrders = tieOrders(groups, 0, battle.attacker.isNeutral);
  const defenderOrders = tieOrders(groups, 1, battle.defender.isNeutral);
  const tooMany = attackerOrders.length * defenderOrders.length > 24;
  const aOrders = tooMany ? attackerOrders.slice(0, 1) : attackerOrders;
  const dOrders = tooMany ? defenderOrders.slice(0, 1) : defenderOrders;

  // Defender commits to a tie order first; the attacker responds (spec §5.2).
  let best: BattleResult | null = null;
  for (const dOrder of dOrders) {
    let bestForAttacker: BattleResult | null = null;
    for (const aOrder of aOrders) {
      const order = firingOrder(groups, aOrder, dOrder);
      const r = new Solver(battle, groups, order, opts).run();
      if (!bestForAttacker || r.attackerWin > bestForAttacker.attackerWin) bestForAttacker = r;
    }
    if (!best || bestForAttacker!.attackerWin < best.attackerWin) best = bestForAttacker;
  }
  return best!;
}

function flatten(battle: Battle): FlatGroup[] {
  const out: FlatGroup[] = [];
  ([battle.attacker, battle.defender] as const).forEach((side, s) =>
    side.groups.forEach((g, i) => {
      if (g.count <= 0) return;
      const multisets = allMultisets(g.count, g.profile.hull);
      const rank = new Map(multisets.map((m, r) => [m.join(','), r]));
      out.push({ side: s as SideIdx, index: i, profile: g.profile, count: g.count, multisets, rank });
    }),
  );
  return out;
}

/** Every non-increasing array of length 0..count with values 0..hull. */
function allMultisets(count: number, hull: number): GroupDamage[] {
  const out: GroupDamage[] = [];
  const rec = (prefix: number[], max: number) => {
    out.push(prefix.slice());
    if (prefix.length === count) return;
    for (let v = max; v >= 0; v--) {
      prefix.push(v);
      rec(prefix, v);
      prefix.pop();
    }
  };
  rec([], hull);
  return out;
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

const hasDice = (d: DiceCounts) => DIE_COLOURS.some((c) => d[c] > 0);

/** Integer encoding of one side's state: mixed radix over its groups' multiset ranks. */
class SideCodec {
  readonly size: number;
  readonly groups: FlatGroup[];
  private radix: number[] = [];
  constructor(groups: FlatGroup[]) {
    this.groups = groups;
    let r = 1;
    for (const g of groups) {
      this.radix.push(r);
      r *= g.multisets.length;
    }
    this.size = r;
  }
  decode(idx: number): GroupDamage[] {
    return this.groups.map((g, i) => g.multisets[Math.floor(idx / this.radix[i]) % g.multisets.length]);
  }
  encode(dmg: GroupDamage[]): number {
    let idx = 0;
    this.groups.forEach((g, i) => (idx += g.rank.get(dmg[i].join(','))! * this.radix[i]));
    return idx;
  }
  aliveIn(idx: number, i: number): number {
    const g = this.groups[i];
    return g.multisets[Math.floor(idx / this.radix[i]) % g.multisets.length].length;
  }
  alive(idx: number): number {
    let n = 0;
    for (let i = 0; i < this.groups.length; i++) n += this.aliveIn(idx, i);
    return n;
  }
}

/** Full state: both sides plus rerolls, packed in one integer. */
interface Full {
  s: [number, number];
  r: [number, number];
}

class Solver {
  private memo: Store;
  private trees = new Map<string, Node>();
  private codecs: [SideCodec, SideCodec];
  private local: number[]; // flat group -> index within its side's codec
  private missileOrder: number[];
  private engageOrder: number[];
  private sides: [Side, Side];
  private R: [number, number];
  private nAct: number;
  private limit: number;

  private groups: FlatGroup[];
  private opts: SolveOptions;

  constructor(battle: Battle, groups: FlatGroup[], order: number[], opts: SolveOptions) {
    this.groups = groups;
    this.opts = opts;
    this.sides = [battle.attacker, battle.defender];
    const mine = (s: SideIdx) => groups.filter((g) => g.side === s);
    this.codecs = [new SideCodec(mine(0)), new SideCodec(mine(1))];
    this.local = groups.map((g) => this.codecs[g.side].groups.indexOf(g));
    this.missileOrder = order.filter((g) => hasDice(groups[g].profile.missiles));
    this.engageOrder = order.filter((g) => hasDice(groups[g].profile.cannons));
    this.R = [battle.attacker.rerolls ?? 0, battle.defender.rerolls ?? 0];
    this.nAct = this.missileOrder.length + this.engageOrder.length + 1;
    this.limit = opts.stateLimit ?? DEFAULT_STATE_LIMIT;
    const slots = this.codecs[0].size * this.codecs[1].size * (this.R[0] + 1) * (this.R[1] + 1) * this.nAct;
    this.memo = new Store(slots);
  }

  run(): BattleResult {
    const start: Full = {
      s: [this.encodeFresh(0), this.encodeFresh(1)],
      r: [this.R[0], this.R[1]],
    };
    const attackerWin = this.value(start, 'M', 0);
    const outcomes = this.forward(start);
    return {
      attackerWin,
      defenderWin: 1 - attackerWin,
      outcomes,
      states: this.memo.size,
      firingOrder: this.engageOrder.map((g) => sideName(this.groups[g].side) + ': ' + this.groups[g].profile.label),
    };
  }

  private encodeFresh(side: SideIdx): number {
    return this.codecs[side].encode(this.codecs[side].groups.map((g) => new Array(g.count).fill(0)));
  }

  // ---------- state helpers ----------

  private num(f: Full): number {
    const [c0, c1] = this.codecs;
    return f.s[0] + c0.size * (f.s[1] + c1.size * (f.r[0] + (this.R[0] + 1) * f.r[1]));
  }

  private memoKey(f: Full, phase: 'M' | 'E', idx: number): number {
    const slot = phase === 'M' ? idx : this.missileOrder.length + idx;
    return this.num(f) * this.nAct + slot;
  }

  private same(a: Full, b: Full): boolean {
    return a.s[0] === b.s[0] && a.s[1] === b.s[1] && a.r[0] === b.r[0] && a.r[1] === b.r[1];
  }

  /** 1 = attacker won, 0 = defender won, null = battle continues. */
  private terminal(f: Full): number | null {
    if (this.codecs[0].alive(f.s[0]) === 0) return 0;
    if (this.codecs[1].alive(f.s[1]) === 0) return 1;
    return null;
  }

  private aliveOf(f: Full, g: number): number {
    return this.codecs[this.groups[g].side].aliveIn(f.s[this.groups[g].side], this.local[g]);
  }

  private stalemate(f: Full): boolean {
    return !this.engageOrder.some((g) => this.aliveOf(f, g) > 0);
  }

  private progress(f: Full): number {
    let p = (this.R[0] - f.r[0]) + (this.R[1] - f.r[1]);
    for (const side of [0, 1] as const) {
      const dmg = this.codecs[side].decode(f.s[side]);
      this.codecs[side].groups.forEach((g, i) => {
        p += (g.count - dmg[i].length) * (g.profile.hull + 1);
        for (const d of dmg[i]) p += d;
      });
    }
    return p;
  }

  /** The full state after a leaf of group g's tree. */
  private after(f: Full, g: number, leaf: { enemy: number; rerolls: number }): Full {
    const shooter = this.groups[g].side;
    const s: [number, number] = [f.s[0], f.s[1]];
    const r: [number, number] = [f.r[0], f.r[1]];
    s[1 - shooter] = leaf.enemy;
    r[shooter] = leaf.rerolls;
    return { s, r };
  }

  // ---------- value function ----------

  /** Probability that the attacker wins from f, about to run activation idx of phase. */
  private value(f: Full, phase: 'M' | 'E', idx: number): number {
    const t = this.terminal(f);
    if (t !== null) return t;
    if (phase === 'M' && idx >= this.missileOrder.length) return this.value(f, 'E', 0);
    if (phase === 'E' && this.stalemate(f)) return 0;

    const k = this.memoKey(f, phase, idx);
    const cached = this.memo.get(k);
    if (cached !== undefined) return cached;

    if (phase === 'M') {
      const g = this.missileOrder[idx];
      const tree = this.tree(f, g, 'missiles');
      const shooter = this.groups[g].side;
      const v = this.evalNode(tree, shooter, (leaf) => ({ a: this.value(this.after(f, g, leaf), 'M', idx + 1), b: 0 }), 0).a;
      this.store(k, v);
      return v;
    }
    this.solveRound(f);
    return this.memo.get(k)!;
  }

  private store(k: number, v: number) {
    this.memo.set(k, v);
    if (this.memo.size > this.limit) throw new TooLargeError(this.limit);
    if (this.opts.onProgress && this.memo.size % 20000 === 0) this.opts.onProgress(this.memo.size);
  }

  /**
   * Solves V(f, E, j) for every j. Let x = V(f, E, 0). Walking the round backwards, each
   * V(f, E, j) is affine in x (the "nothing changed" path carries x; every other path leads to a
   * strictly later state whose value is already known). End of round: V = x. So x = a0 / (1 - b0).
   */
  private solveRound(f: Full) {
    const n = this.engageOrder.length;
    const trees = this.engageOrder.map((g) => this.tree(f, g, 'cannons'));
    const nextIdx = (j: number) => (j + 1 === n ? 0 : j + 1);
    // Known values of changed leaves are cached per round solve (Newton may re-walk the trees).
    const known = new Map<object, number>();

    const chain = (x: number): Affine[] => {
      const A: Affine[] = new Array(n + 1);
      A[n] = { a: 0, b: 1 };
      for (let j = n - 1; j >= 0; j--) {
        const g = this.engageOrder[j];
        A[j] = this.evalNode(
          trees[j],
          this.groups[g].side,
          (leaf) => {
            const nf = this.after(f, g, leaf);
            if (this.same(nf, f)) return A[j + 1];
            let v = known.get(leaf);
            if (v === undefined) {
              v = this.value(nf, 'E', nextIdx(j));
              known.set(leaf, v);
            }
            return { a: v, b: 0 };
          },
          x,
        );
      }
      return A;
    };

    let x = 0.5;
    let A = chain(x);
    for (let iter = 0; iter < 60; iter++) {
      const b = A[0].b;
      const nx = b >= 1 - 1e-15 ? 0 : A[0].a / (1 - b);
      const done = Math.abs(nx - x) < 1e-14;
      x = nx;
      A = chain(x);
      if (done) break;
    }
    for (let j = 0; j < n; j++) this.store(this.memoKey(f, 'E', j), A[j].a + A[j].b * x);
  }

  /** Evaluates a decision tree; choices are made by the shooter, comparing values at guess x. */
  private evalNode(node: Node, shooter: SideIdx, leafValue: (leaf: { enemy: number; rerolls: number }) => Affine, x: number): Affine {
    switch (node.t) {
      case 'leaf':
        return leafValue(node);
      case 'chance': {
        let a = 0;
        let b = 0;
        for (const br of node.branches) {
          const v = this.evalNode(br.node, shooter, leafValue, x);
          a += br.p * v.a;
          b += br.p * v.b;
        }
        return { a, b };
      }
      case 'choice': {
        let best: Affine | null = null;
        let bestVal = 0;
        for (const opt of node.options) {
          const v = this.evalNode(opt, shooter, leafValue, x);
          const val = v.a + v.b * x;
          if (!best || (shooter === 0 ? val > bestVal + 1e-15 : val < bestVal - 1e-15)) {
            best = v;
            bestVal = val;
          }
        }
        return best!;
      }
    }
  }

  // ---------- one activation as a decision tree (cached) ----------

  private tree(f: Full, g: number, kind: 'cannons' | 'missiles'): Node {
    const shooter = this.groups[g].side;
    const enemy = (1 - shooter) as SideIdx;
    const alive = this.aliveOf(f, g);
    const key = g + kind[0] + alive + ':' + f.s[enemy] + ':' + f.r[shooter];
    let t = this.trees.get(key);
    if (!t) {
      t = this.buildTree(g, kind, alive, f.s[enemy], f.r[shooter]);
      this.trees.set(key, t);
    }
    return t;
  }

  private buildTree(g: number, kind: 'cannons' | 'missiles', alive: number, enemyIdx: number, rerolls: number): Node {
    const group = this.groups[g];
    const shooter = group.side;
    const codec = this.codecs[1 - shooter];
    const enemyDmg = codec.decode(enemyIdx);
    const unchanged: Node = { t: 'leaf', enemy: enemyIdx, rerolls };
    const aliveTargets = codec.groups.map((_, i) => i).filter((i) => enemyDmg[i].length > 0);
    if (alive === 0 || aliveTargets.length === 0) return unchanged;

    const thresholds = [...new Set(aliveTargets.map((i) => codec.groups[i].profile.shield))].sort((a, b) => a - b);
    const dice = group.profile[kind];
    const colours = DIE_COLOURS.filter((c) => dice[c] > 0);
    const probs = categoryProbabilities(group.profile.computer, thresholds);
    const outcomes = cartesian(colours.map((c) => compositions(alive * dice[c], probs)));

    const ctx: AssignCtx = {
      codec,
      enemyDmg,
      thresholds,
      colours,
      neutral: this.sides[shooter].isNeutral,
      splitter: !!this.sides[shooter].antimatterSplitter,
      cache: new Map(),
    };
    return {
      t: 'chance',
      branches: outcomes.map(({ parts, p }) => {
        const counts = parts.map((x) => x.counts);
        const node =
          rerolls > 0 ? rerollChoice(ctx, counts, probs, rerolls) : assignment(ctx, counts, rerolls);
        return { p, node };
      }),
    };
  }

  // ---------- forward pass: distribution of final outcomes under optimal play ----------

  private forward(start: Full): SurvivorOutcome[] {
    interface Entry {
      f: Full;
      m: number[];
      e: number[];
    }
    const buckets = new Map<number, Map<number, Entry>>();
    const nm = this.missileOrder.length;
    const ne = this.engageOrder.length;
    const add = (f: Full, phase: 'M' | 'E', idx: number, mass: number) => {
      if (mass === 0) return;
      if (phase === 'M' && idx >= nm) {
        phase = 'E';
        idx = 0;
      }
      const p = this.progress(f);
      let b = buckets.get(p);
      if (!b) buckets.set(p, (b = new Map()));
      const k = this.num(f);
      let entry = b.get(k);
      if (!entry) b.set(k, (entry = { f, m: new Array(nm).fill(0), e: new Array(Math.max(ne, 1)).fill(0) }));
      (phase === 'M' ? entry.m : entry.e)[idx] += mass;
    };
    const outcomes = new Map<string, SurvivorOutcome>();
    const finish = (f: Full, mass: number, winner: 'attacker' | 'defender') => {
      const w: SideIdx = winner === 'attacker' ? 0 : 1;
      const survivors = this.sides[w].groups.map(() => 0);
      const dmg = this.codecs[w].decode(f.s[w]);
      this.codecs[w].groups.forEach((g, i) => (survivors[g.index] = dmg[i].length));
      const k = winner + ':' + survivors.join(',');
      const o = outcomes.get(k) ?? { winner, survivors, probability: 0 };
      o.probability += mass;
      outcomes.set(k, o);
    };

    /** Follows the optimal policy through a tree, emitting next states with probability. */
    const walk = (node: Node, shooter: SideIdx, mass: number, leafValue: (l: { enemy: number; rerolls: number }) => number, out: (l: { enemy: number; rerolls: number }, m: number) => void): void => {
      if (node.t === 'leaf') return out(node, mass);
      if (node.t === 'chance') {
        for (const br of node.branches) walk(br.node, shooter, mass * br.p, leafValue, out);
        return;
      }
      const lv = (l: { enemy: number; rerolls: number }) => ({ a: leafValue(l), b: 0 });
      let best: Node = node.options[0];
      let bestVal = this.evalNode(best, shooter, lv, 0).a;
      for (let i = 1; i < node.options.length; i++) {
        const v = this.evalNode(node.options[i], shooter, lv, 0).a;
        if (shooter === 0 ? v > bestVal + 1e-15 : v < bestVal - 1e-15) {
          best = node.options[i];
          bestVal = v;
        }
      }
      walk(best, shooter, mass, leafValue, out);
    };

    add(start, 'M', 0, 1);
    while (buckets.size > 0) {
      const p = Math.min(...buckets.keys());
      const bucket = buckets.get(p)!;
      buckets.delete(p);
      for (const { f, m, e } of bucket.values()) {
        const total = m.reduce((a, b) => a + b, 0) + e.reduce((a, b) => a + b, 0);
        const t = this.terminal(f);
        if (t !== null) {
          finish(f, total, t === 1 ? 'attacker' : 'defender');
          continue;
        }
        // Missile phase: no cycles.
        for (let k = 0; k < nm; k++) {
          if (m[k] === 0) continue;
          const g = this.missileOrder[k];
          walk(this.tree(f, g, 'missiles'), this.groups[g].side, m[k], (l) => this.value(this.after(f, g, l), 'M', k + 1), (l, mass) => {
            const nf = this.after(f, g, l);
            if (this.same(nf, f)) {
              if (k + 1 < nm) m[k + 1] += mass;
              else e[0] += mass;
            } else add(nf, 'M', k + 1, mass);
          });
        }
        if (e.every((v) => v === 0)) continue;
        if (this.stalemate(f)) {
          finish(f, e.reduce((a, b) => a + b, 0), 'defender');
          continue;
        }
        // Engagement: per unit of mass at activation j, the chance u[j] that nothing changes,
        // and where the rest goes. Then solve the round-start mass in closed form.
        const nextIdx = (j: number) => (j + 1 === ne ? 0 : j + 1);
        const u: number[] = [];
        const outs: { f: Full; idx: number; p: number }[][] = [];
        for (let j = 0; j < ne; j++) {
          const g = this.engageOrder[j];
          let stay = 0;
          const list: { f: Full; idx: number; p: number }[] = [];
          walk(this.tree(f, g, 'cannons'), this.groups[g].side, 1, (l) => this.value(this.after(f, g, l), 'E', nextIdx(j)), (l, mass) => {
            const nf = this.after(f, g, l);
            if (this.same(nf, f)) stay += mass;
            else list.push({ f: nf, idx: nextIdx(j), p: mass });
          });
          u.push(stay);
          outs.push(list);
        }
        let carry = e[0];
        for (let j = 1; j < ne; j++) {
          let prod = e[j];
          for (let k = j; k < ne; k++) prod *= u[k];
          carry += prod;
        }
        const loop = u.reduce((a, b) => a * b, 1);
        const M: number[] = new Array(ne);
        M[0] = carry / (1 - loop);
        for (let j = 1; j < ne; j++) M[j] = e[j] + M[j - 1] * u[j - 1];
        for (let j = 0; j < ne; j++) for (const o of outs[j]) add(o.f, 'E', o.idx, M[j] * o.p);
      }
    }
    return [...outcomes.values()].sort((a, b) => b.probability - a.probability);
  }
}

// ---------- hit assignment trees ----------

interface AssignCtx {
  codec: SideCodec;
  enemyDmg: GroupDamage[];
  thresholds: number[];
  colours: DieColour[];
  neutral: boolean;
  splitter: boolean;
  cache: Map<string, Node>;
}

/** Lyra: optionally reroll some own dice (one per reroll left) before assigning. */
function rerollChoice(ctx: AssignCtx, counts: number[][], probs: number[], rerolls: number): Node {
  const top = probs.length - 1; // category that beats every shield: never worth rerolling
  const options: Node[] = [assignment(ctx, counts, rerolls)];
  const slots: { c: number; k: number; max: number }[] = [];
  ctx.colours.forEach((_, c) => {
    for (let k = 0; k < top; k++) if (counts[c][k] > 0) slots.push({ c, k, max: counts[c][k] });
  });
  const pick = new Array(slots.length).fill(0);
  const rec = (i: number, used: number) => {
    if (i === slots.length) {
      if (used === 0) return;
      const kept = counts.map((row) => row.slice());
      const rerolled = ctx.colours.map(() => 0);
      slots.forEach((sl, j) => {
        kept[sl.c][sl.k] -= pick[j];
        rerolled[sl.c] += pick[j];
      });
      const results = cartesian(rerolled.map((n) => compositions(n, probs)));
      options.push({
        t: 'chance',
        branches: results.map(({ parts, p }) => ({
          p,
          node: assignment(ctx, kept.map((row, c) => row.map((v, k) => v + parts[c].counts[k])), rerolls - used),
        })),
      });
      return;
    }
    for (let n = 0; n <= slots[i].max && used + n <= rerolls; n++) {
      pick[i] = n;
      rec(i + 1, used + n);
    }
    pick[i] = 0;
  };
  rec(0, 0);
  return { t: 'choice', options };
}

/** Assign the hits of one roll. counts[colour][category+1]; index 0 = miss. */
function assignment(ctx: AssignCtx, counts: number[][], rerollsAfter: number): Node {
  const cacheKey = counts.map((r) => r.join(',')).join('/') + '|' + rerollsAfter;
  const cached = ctx.cache.get(cacheKey);
  if (cached) return cached;

  const hits: Hit[] = [];
  ctx.colours.forEach((colour, c) => {
    for (let k = 1; k < counts[c].length; k++) {
      for (let n = 0; n < counts[c][k]; n++) {
        if (colour === 'red' && ctx.splitter) {
          for (let q = 0; q < DIE_DAMAGE.red; q++) hits.push({ damage: 1, maxShield: ctx.thresholds[k - 1] });
        } else {
          hits.push({ damage: DIE_DAMAGE[colour], maxShield: ctx.thresholds[k - 1] });
        }
      }
    }
  });

  let node: Node;
  if (hits.length === 0) {
    node = { t: 'leaf', enemy: ctx.codec.encode(ctx.enemyDmg), rerolls: rerollsAfter };
  } else {
    const targets: TargetGroup[] = ctx.codec.groups.map((g) => ({
      hull: g.profile.hull,
      shield: g.profile.shield,
      size: g.profile.size,
    }));
    let results = enumerateAssignments(targets, ctx.enemyDmg, hits);
    if (ctx.neutral) results = neutralBest(targets, ctx.enemyDmg, results);
    const options: Node[] = results.map((r) => ({ t: 'leaf', enemy: ctx.codec.encode(r), rerolls: rerollsAfter }));
    node = options.length === 1 ? options[0] : { t: 'choice', options };
  }
  ctx.cache.set(cacheKey, node);
  return node;
}

function cartesian<T extends { p: number }>(lists: T[][]): { parts: T[]; p: number }[] {
  let acc: { parts: T[]; p: number }[] = [{ parts: [], p: 1 }];
  for (const list of lists) {
    const next: { parts: T[]; p: number }[] = [];
    for (const a of acc) for (const x of list) next.push({ parts: [...a.parts, x], p: a.p * x.p });
    acc = next;
  }
  return acc;
}

const sideName = (s: SideIdx) => (s === 0 ? 'Attacker' : 'Defender');
