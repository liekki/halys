// Precomputed side encodings, integer hit-transition tables, incremental hit trie,
// and compact flat activation trees (FastTree for no-reroll, RerollTree for Lyra).

import { applyDamage, type GroupDamage } from './assign';
import { categoryProbabilities, compositions } from './dice';
import { DIE_COLOURS, DIE_DAMAGE, type CombatProfile, type DiceCounts, type DieColour, type Side } from './types';

export type SideIdx = 0 | 1; // 0 = attacker, 1 = defender
export const sideName = (s: SideIdx) => (s === 0 ? 'Attacker' : 'Defender');

export interface FlatGroup {
  side: SideIdx;
  index: number; // index within its side's group list
  profile: CombatProfile;
  count: number;
  multisets: GroupDamage[]; // sorted by remaining HP ascending; rank 0 = [] (all dead)
  rank: Map<string, number>;
  rankAlive: Uint8Array;
  rankDmgSum: Uint16Array;
  /** hitTargets[dmg][r] = distinct next ranks after one hit of `dmg` on multiset rank `r`. */
  hitTargets: Int32Array[][];
  /** dom[a * M + b] = 1 iff multiset a is at least as damaged as multiset b (componentwise). */
  dom: Uint8Array;
}

/** Compact flat activation tree when rerolls === 0. Zero-allocation evaluation. */
export interface FastTree {
  pStay: number;
  forcedProb: Float64Array;
  forcedEnemy: Int32Array;
  choiceProb: Float64Array;
  choiceOffsets: Int32Array;
  choiceEnemies: Int32Array;
}

/** Chance node inside a Lyra reroll tree, at a strictly smaller rerollsAfter < rerolls. */
export interface RerollChance {
  rerollsAfter: number;
  forcedProb: Float64Array;
  forcedEnemy: Int32Array;
  choiceProb: Float64Array;
  choiceOffsets: Int32Array;
  choiceEnemies: Int32Array;
}

/** One >= 1-hit initial roll outcome when rerolls > 0. Every leaf strictly changes state. */
export interface RerollBranch {
  p: number;
  keepEnemies: Int32Array;
  rerollOptions: RerollChance[];
}

/** Compact activation tree when rerolls > 0. */
export interface RerollTree {
  pMiss: number;
  missRerollOptions: RerollChance[];
  hitBranches: RerollBranch[];
}

/**
 * A RerollTree with its repeats removed, for evaluating the whole tree at once. Many rolls lead to the
 * same gamble (same dice kept, same dice rerolled), and many gambles to the same enemy choices, so each
 * distinct choice set ("slot") and gamble is evaluated once per state.
 */
export interface FlatRerollTree {
  pMiss: number;
  /** Slot i: the best of slotEnemies[slotOff[i]..slotOff[i + 1]] with slotAfter[i] rerolls left. */
  slotAfter: Int32Array;
  slotOff: Int32Array;
  slotEnemies: Int32Array;
  /** Gamble i: the sum over chanceOff[i]..chanceOff[i + 1] of chanceProb * slot value. */
  chanceOff: Int32Array;
  chanceSlot: Int32Array;
  chanceProb: Float64Array;
  /** Gambles open after a roll without hits. */
  missChances: Int32Array;
  /** Hitting roll i: keep branchKeep[i] (a slot), or take a gamble in branchChances[branchOff[i]..]. */
  branchProb: Float64Array;
  branchKeep: Int32Array;
  branchOff: Int32Array;
  branchChances: Int32Array;
}

/** `rerolls`: rerolls the shooter has before this roll. */
export function flattenRerollTree(tree: RerollTree, rerolls: number): FlatRerollTree {
  const slotIds = new Map<string, number>();
  const slotAfter: number[] = [];
  const slotOff: number[] = [0];
  const slotEnemies: number[] = [];
  const slotOf = (after: number, enemies: Int32Array): number => {
    const key = after + ':' + enemies.join(',');
    let id = slotIds.get(key);
    if (id === undefined) {
      id = slotAfter.length;
      slotIds.set(key, id);
      slotAfter.push(after);
      for (let i = 0; i < enemies.length; i++) slotEnemies.push(enemies[i]);
      slotOff.push(slotEnemies.length);
    }
    return id;
  };

  // buildRerollTree shares one RerollChance object between all rolls that offer the same gamble.
  const chanceIds = new Map<RerollChance, number>();
  const chanceOff: number[] = [0];
  const chanceSlot: number[] = [];
  const chanceProb: number[] = [];
  const chanceOf = (c: RerollChance): number => {
    let id = chanceIds.get(c);
    if (id === undefined) {
      id = chanceIds.size;
      chanceIds.set(c, id);
      for (let i = 0; i < c.forcedProb.length; i++) {
        chanceSlot.push(slotOf(c.rerollsAfter, c.forcedEnemy.subarray(i, i + 1)));
        chanceProb.push(c.forcedProb[i]);
      }
      for (let i = 0; i < c.choiceProb.length; i++) {
        chanceSlot.push(slotOf(c.rerollsAfter, c.choiceEnemies.subarray(c.choiceOffsets[i], c.choiceOffsets[i + 1])));
        chanceProb.push(c.choiceProb[i]);
      }
      chanceOff.push(chanceSlot.length);
    }
    return id;
  };

  const missChances = tree.missRerollOptions.map(chanceOf);
  const branchKeep: number[] = [];
  const branchOff: number[] = [0];
  const branchChances: number[] = [];
  for (const br of tree.hitBranches) {
    branchKeep.push(slotOf(rerolls, br.keepEnemies));
    for (const c of br.rerollOptions) branchChances.push(chanceOf(c));
    branchOff.push(branchChances.length);
  }
  return {
    pMiss: tree.pMiss,
    slotAfter: Int32Array.from(slotAfter),
    slotOff: Int32Array.from(slotOff),
    slotEnemies: Int32Array.from(slotEnemies),
    chanceOff: Int32Array.from(chanceOff),
    chanceSlot: Int32Array.from(chanceSlot),
    chanceProb: Float64Array.from(chanceProb),
    missChances: Int32Array.from(missChances),
    branchProb: Float64Array.from(tree.hitBranches, (b) => b.p),
    branchKeep: Int32Array.from(branchKeep),
    branchOff: Int32Array.from(branchOff),
    branchChances: Int32Array.from(branchChances),
  };
}

const EMPTY_F64 = new Float64Array(0);
const EMPTY_I32 = new Int32Array(0);

export const UNCHANGED_FAST_TREE: FastTree = {
  pStay: 1,
  forcedProb: EMPTY_F64,
  forcedEnemy: EMPTY_I32,
  choiceProb: EMPTY_F64,
  choiceOffsets: EMPTY_I32,
  choiceEnemies: EMPTY_I32,
};

/**
 * Contiguous typed-array arena storing compiled FastTrees without per-tree object/TypedArray
 * allocations. Tree ID 0 is always UNCHANGED (pStay = 1, 0 forced, 0 choices).
 */
export class FastTreeArena {
  count = 1; // 0 = UNCHANGED
  pStay: Float64Array;
  fStart: Int32Array;
  fEnd: Int32Array;
  cStart: Int32Array;
  cEnd: Int32Array;

  forcedLen = 0;
  forcedProb: Float64Array;
  forcedEnemy: Int32Array;

  choiceLen = 0;
  choiceProb: Float64Array;
  choiceOff: Int32Array;

  choiceEnemyLen = 0;
  choiceEnemy: Int32Array;

  constructor(initTrees = 256) {
    this.pStay = new Float64Array(initTrees);
    this.fStart = new Int32Array(initTrees);
    this.fEnd = new Int32Array(initTrees);
    this.cStart = new Int32Array(initTrees);
    this.cEnd = new Int32Array(initTrees);
    this.pStay[0] = 1;

    this.forcedProb = new Float64Array(256);
    this.forcedEnemy = new Int32Array(256);
    this.choiceProb = new Float64Array(512);
    this.choiceOff = new Int32Array(513);
    this.choiceEnemy = new Int32Array(4096);
  }

  private growTrees(need: number) {
    if (need <= this.pStay.length) return;
    let cap = this.pStay.length;
    while (cap < need) cap *= 2;
    this.pStay = resizeF64(this.pStay, cap);
    this.fStart = resizeI32(this.fStart, cap);
    this.fEnd = resizeI32(this.fEnd, cap);
    this.cStart = resizeI32(this.cStart, cap);
    this.cEnd = resizeI32(this.cEnd, cap);
  }

  private growForced(need: number) {
    if (need <= this.forcedProb.length) return;
    let cap = this.forcedProb.length;
    while (cap < need) cap *= 2;
    this.forcedProb = resizeF64(this.forcedProb, cap);
    this.forcedEnemy = resizeI32(this.forcedEnemy, cap);
  }

  private growChoices(need: number) {
    if (need + 1 <= this.choiceOff.length) return;
    let cap = this.choiceProb.length;
    while (cap < need) cap *= 2;
    this.choiceProb = resizeF64(this.choiceProb, cap);
    this.choiceOff = resizeI32(this.choiceOff, cap + 1);
  }

  private growChoiceEnemy(need: number) {
    if (need <= this.choiceEnemy.length) return;
    let cap = this.choiceEnemy.length;
    while (cap < need) cap *= 2;
    this.choiceEnemy = resizeI32(this.choiceEnemy, cap);
  }

  addFromFastTree(t: FastTree): number {
    if (t === UNCHANGED_FAST_TREE) return 0;
    const id = this.count++;
    this.growTrees(this.count);
    this.pStay[id] = t.pStay;

    const nf = t.forcedProb.length;
    const fs = this.forcedLen;
    if (nf > 0) {
      this.growForced(fs + nf);
      this.forcedProb.set(t.forcedProb, fs);
      this.forcedEnemy.set(t.forcedEnemy, fs);
      this.forcedLen = fs + nf;
    }
    this.fStart[id] = fs;
    this.fEnd[id] = this.forcedLen;

    const nc = t.choiceProb.length;
    const cs = this.choiceLen;
    if (nc > 0) {
      this.growChoices(cs + nc);
      const ne = t.choiceEnemies.length;
      const es = this.choiceEnemyLen;
      this.growChoiceEnemy(es + ne);
      this.choiceProb.set(t.choiceProb, cs);
      this.choiceEnemy.set(t.choiceEnemies, es);
      const srcOff = t.choiceOffsets;
      for (let i = 0; i <= nc; i++) this.choiceOff[cs + i] = es + srcOff[i];
      this.choiceLen = cs + nc;
      this.choiceEnemyLen = es + ne;
    }
    this.cStart[id] = cs;
    this.cEnd[id] = this.choiceLen;
    return id;
  }

  addRaw(
    pStay: number,
    fEnemies: number[],
    fProbs: number[],
    cOpts: Int32Array[],
    cProbs: number[],
  ): number {
    const id = this.count++;
    this.growTrees(this.count);
    this.pStay[id] = pStay;

    const nf = fEnemies.length;
    const fs = this.forcedLen;
    if (nf > 0) {
      this.growForced(fs + nf);
      for (let i = 0; i < nf; i++) {
        this.forcedEnemy[fs + i] = fEnemies[i];
        this.forcedProb[fs + i] = fProbs[i];
      }
      this.forcedLen = fs + nf;
    }
    this.fStart[id] = fs;
    this.fEnd[id] = this.forcedLen;

    const nc = cOpts.length;
    const cs = this.choiceLen;
    if (nc > 0) {
      this.growChoices(cs + nc);
      let totalOpts = 0;
      for (let i = 0; i < nc; i++) totalOpts += cOpts[i].length;
      let es = this.choiceEnemyLen;
      this.growChoiceEnemy(es + totalOpts);
      for (let i = 0; i < nc; i++) {
        this.choiceProb[cs + i] = cProbs[i];
        this.choiceOff[cs + i] = es;
        this.choiceEnemy.set(cOpts[i], es);
        es += cOpts[i].length;
      }
      this.choiceOff[cs + nc] = es;
      this.choiceLen = cs + nc;
      this.choiceEnemyLen = es;
    }
    this.cStart[id] = cs;
    this.cEnd[id] = this.choiceLen;
    return id;
  }
}

export function resizeF64(src: Float64Array, newCap: number): Float64Array {
  const dst = new Float64Array(newCap);
  dst.set(src);
  return dst;
}

export function resizeI32(src: Int32Array, newCap: number): Int32Array {
  const dst = new Int32Array(newCap);
  dst.set(src);
  return dst;
}

/** Flat 1-hit neighbor graph for a side and a single hit damage value (all groups hittable). */
export interface OneHitGraph {
  nbrOff: Int32Array;
  nbrIdx: Int32Array;
}

export function buildOneHitGraph(codec: SideCodec, dmg: number): OneHitGraph {
  const S = codec.size;
  const nGroups = codec.nGroups;
  const radix = codec.radix;
  const ranks = codec.ranks;
  const groups = codec.groups;
  const nbrOff = new Int32Array(S + 1);

  // First pass: count total edges (each distinct (group, dmg-level) yields a distinct neighbor).
  let total = 0;
  for (let s = 1; s < S; s++) {
    const rBase = s * nGroups;
    for (let g = 0; g < nGroups; g++) {
      const r = ranks[rBase + g];
      if (r > 0) total += groups[g].hitTargets[dmg][r].length;
    }
    nbrOff[s + 1] = total;
  }

  // Second pass: fill flat neighbor array.
  const nbrIdx = new Int32Array(total);
  let pos = 0;
  for (let s = 1; s < S; s++) {
    const rBase = s * nGroups;
    for (let g = 0; g < nGroups; g++) {
      const r = ranks[rBase + g];
      if (r === 0) continue;
      const nextRanks = groups[g].hitTargets[dmg][r];
      const rad = radix[g];
      const base = s - r * rad;
      for (let k = 0; k < nextRanks.length; k++) {
        nbrIdx[pos++] = base + nextRanks[k] * rad;
      }
    }
  }
  return { nbrOff, nbrIdx };
}

/** Cached binomial hit probabilities P(h hits out of n dice) for hitFaces in 1..5. */
const binomGlobalCache = new Map<number, Float64Array>();
export function binomialHitProbs(n: number, hitFaces: number): Float64Array {
  const key = (n << 3) | hitFaces;
  let arr = binomGlobalCache.get(key);
  if (!arr) {
    arr = new Float64Array(n + 1);
    const probs = [(6 - hitFaces) / 6, hitFaces / 6];
    const comps = compositions(n, probs);
    for (let i = 0; i < comps.length; i++) arr[comps[i].counts[1]] += comps[i].p;
    binomGlobalCache.set(key, arr);
  }
  return arr;
}

export const UNCHANGED_REROLL_TREE: RerollTree = {
  pMiss: 1,
  missRerollOptions: [],
  hitBranches: [],
};

export const hasDice = (d: DiceCounts): boolean =>
  d.yellow > 0 || d.orange > 0 || d.blue > 0 || d.red > 0;

/** Collect distinct single-hit damage values (1..4) that a side can inflict on the enemy. */
export function sideHitDamages(side: Side, kind: 'all' | 'cannons'): number[] {
  const seen = new Set<number>();
  const splitter = !!side.antimatterSplitter;
  for (const g of side.groups) {
    if (g.count <= 0) continue;
    const addDice = (d: DiceCounts) => {
      for (const c of DIE_COLOURS) {
        if (d[c] <= 0) continue;
        seen.add(c === 'red' && splitter ? 1 : DIE_DAMAGE[c]);
      }
    };
    addDice(g.profile.cannons);
    if ((g.profile.rift ?? 0) > 0) {
      seen.add(1);
      seen.add(2);
      seen.add(3);
    }
    if (kind === 'all') addDice(g.profile.missiles);
  }
  return [...seen].sort((a, b) => a - b);
}

/** All damage values in 0..hull reachable by summing elements of `hitDamages`, and by repairs in between. */
export function reachableDamages(hull: number, hitDamages: number[], repair = 0): number[] {
  if (repair > 0) return repairedDamages(hull, hitDamages, repair);
  const ok = new Uint8Array(hull + 1);
  ok[0] = 1;
  for (const d of hitDamages) {
    for (let v = d; v <= hull; v++) {
      if (ok[v - d]) ok[v] = 1;
    }
  }
  const out: number[] = [];
  for (let v = 0; v <= hull; v++) if (ok[v]) out.push(v);
  return out;
}

function repairedDamages(hull: number, hitDamages: number[], repair: number): number[] {
  const seen = new Set([0]);
  for (const v of seen) {
    seen.add(Math.max(0, v - repair));
    for (const d of hitDamages) if (v + d <= hull) seen.add(v + d);
  }
  return [...seen].sort((a, b) => a - b);
}

/**
 * Every non-increasing array of length 0..count with values in `allowedDamages`,
 * sorted by ascending remaining HP so rank 0 is [] (all dead), rank M-1 is fresh,
 * and any positive damage strictly decreases rank.
 * If `allowedDamages` is null (enemy has no weapons), only [] and fresh are generated.
 * Those with more than `maxDamaged` damaged ships are left out.
 */
export function buildMultisets(
  count: number,
  hull: number,
  allowedDamages: number[] | null,
  maxDamaged = Infinity,
): GroupDamage[] {
  if (allowedDamages === null) {
    return [[], new Array(count).fill(0)];
  }
  const out: GroupDamage[] = [];
  const rec = (prefix: number[], maxIdx: number, damaged: number) => {
    out.push(prefix.slice());
    if (prefix.length === count) return;
    for (let i = maxIdx; i >= 0; i--) {
      const now = damaged + (allowedDamages[i] > 0 ? 1 : 0);
      if (now > maxDamaged) continue;
      prefix.push(allowedDamages[i]);
      rec(prefix, i, now);
      prefix.pop();
    }
  };
  rec([], allowedDamages.length - 1, 0);

  const hp = (m: GroupDamage): number => {
    let s = 0;
    for (let i = 0; i < m.length; i++) s += hull + 1 - m[i];
    return s;
  };
  out.sort((a, b) => {
    const d = hp(a) - hp(b);
    if (d !== 0) return d;
    if (a.length !== b.length) return a.length - b.length;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] - b[i];
    return 0;
  });
  return out;
}

/**
 * `maxDamaged` leaves out the states with more damaged ships than that. `withDominance` false skips the dominance
 * matrix, whose size is the square of the number of states.
 */
export function buildFlatGroup(
  side: SideIdx,
  index: number,
  profile: CombatProfile,
  count: number,
  enemyHitDamages: number[],
  repair = 0,
  maxDamaged = Infinity,
  withDominance = true,
): FlatGroup {
  const allowed = enemyHitDamages.length === 0 ? null : reachableDamages(profile.hull, enemyHitDamages, repair);
  const multisets = buildMultisets(count, profile.hull, allowed, maxDamaged);
  const M = multisets.length;
  const rank = new Map<string, number>();
  const rankAlive = new Uint8Array(M);
  const rankDmgSum = new Uint16Array(M);
  for (let r = 0; r < M; r++) {
    const m = multisets[r];
    rank.set(m.join(','), r);
    rankAlive[r] = m.length;
    let sum = 0;
    for (let i = 0; i < m.length; i++) sum += m[i];
    rankDmgSum[r] = sum;
  }

  // Precompute single-hit rank transitions for each damage value the opponent can inflict.
  const hitTargets: Int32Array[][] = [[], [], [], [], []];
  for (const dmg of enemyHitDamages) {
    const table: Int32Array[] = new Array(M);
    table[0] = EMPTY_I32;
    for (let r = 1; r < M; r++) {
      const ships = multisets[r];
      const nexts: number[] = [];
      let prev = -1;
      for (let s = 0; s < ships.length; s++) {
        if (ships[s] === prev) continue;
        prev = ships[s];
        const nextShips = applyDamage([ships], 0, s, dmg, profile.hull)[0];
        const nr = rank.get(nextShips.join(','));
        // Over the limit. Hitting a damaged ship again never is, so some target is always left.
        if (nr !== undefined) nexts.push(nr);
      }
      table[r] = Int32Array.from(nexts);
    }
    hitTargets[dmg] = table;
  }

  // Precompute Pareto dominance matrix: dom[a * M + b] = 1 iff a is at least as damaged as b.
  const dom = new Uint8Array(withDominance ? M * M : 0);
  for (let a = 0; withDominance && a < M; a++) {
    const ma = multisets[a];
    const la = ma.length;
    dom[a * M + a] = 1;
    for (let b = a + 1; b < M; b++) {
      const mb = multisets[b];
      const lb = mb.length;
      if (la > lb) continue;
      const off = lb - la;
      let ok = true;
      for (let k = 0; k < la; k++) {
        if (ma[k] < mb[off + k]) {
          ok = false;
          break;
        }
      }
      if (ok) dom[a * M + b] = 1;
    }
  }

  return { side, index, profile, count, multisets, rank, rankAlive, rankDmgSum, hitTargets, dom };
}

export interface GroupRankTrie {
  stride: number;
  next: Int32Array;
  rank: Int32Array;
}

/** Flat integer trie mapping sorted damage arrays -> FlatGroup multiset rank without string allocations. */
export function buildGroupRankTrie(fg: FlatGroup): GroupRankTrie {
  const stride = fg.profile.hull + 1;
  const M = fg.multisets.length;
  let cap = Math.max(16, M * 2);
  let next = new Int32Array(cap * stride).fill(-1);
  let rank = new Int32Array(cap).fill(-1);
  let nodes = 1;
  rank[0] = 0;

  for (let r = 1; r < M; r++) {
    const m = fg.multisets[r];
    let cur = 0;
    for (let i = 0; i < m.length; i++) {
      const d = m[i];
      let nxt = next[cur * stride + d];
      if (nxt === -1) {
        nxt = nodes++;
        if (nodes > cap) {
          cap *= 2;
          const nNext = new Int32Array(cap * stride).fill(-1);
          nNext.set(next);
          next = nNext;
          const nRank = new Int32Array(cap).fill(-1);
          nRank.set(rank);
          rank = nRank;
        }
        next[cur * stride + d] = nxt;
      }
      cur = nxt;
    }
    rank[cur] = r;
  }
  return { stride, next: next.subarray(0, nodes * stride), rank: rank.subarray(0, nodes) };
}

export function lookupGroupRank(trie: GroupRankTrie, ships: number[]): number {
  const stride = trie.stride;
  const next = trie.next;
  let cur = 0;
  for (let i = 0; i < ships.length; i++) {
    const d = ships[i];
    if (d < 0 || d >= stride) return -1;
    cur = next[cur * stride + d];
    if (cur === -1) return -1;
  }
  return trie.rank[cur];
}

export const FLAT_TABLE_MAX_SIDE = 500_000;

/** Integer encoding of one side's state: mixed radix over its groups' HP-sorted multiset ranks. */
export class SideCodec {
  readonly size: number;
  readonly fresh: number;
  readonly groups: FlatGroup[];
  readonly nGroups: number;
  readonly radix: Int32Array;
  readonly groupLens: Int32Array;
  readonly shields: Int32Array;
  readonly hasCannonGroup: Uint8Array;
  readonly hasFlatTables: boolean;

  // Flat lookup tables (present whenever size <= FLAT_TABLE_MAX_SIDE)
  readonly ranks: Int32Array;
  readonly aliveAt: Uint8Array;
  readonly hasCannon: Uint8Array;
  readonly progressTable: Int32Array;

  // Neutral targeting score table (lazy, allocated only if opponent is neutral)
  readonly neutralSizes: number[];
  readonly neutralStride: number;
  private neutralScores: Int32Array | null = null;
  private thresholdCache: (number[] | undefined)[];

  constructor(groups: FlatGroup[]) {
    this.groups = groups;
    const k = groups.length;
    this.nGroups = k;
    this.radix = new Int32Array(k);
    this.groupLens = new Int32Array(k);
    this.shields = new Int32Array(k);
    this.hasCannonGroup = new Uint8Array(k);
    let r = 1;
    for (let i = 0; i < k; i++) {
      const g = groups[i];
      this.radix[i] = r;
      this.groupLens[i] = g.multisets.length;
      this.shields[i] = g.profile.shield;
      this.hasCannonGroup[i] = hasDice(g.profile.cannons) || (g.profile.rift ?? 0) > 0 ? 1 : 0;
      r *= g.multisets.length;
    }
    this.size = r;
    this.fresh = r - 1;
    this.neutralSizes = [...new Set(groups.map((g) => g.profile.size))].sort((a, b) => b - a);
    this.neutralStride = this.neutralSizes.length * 2;
    this.hasFlatTables = r <= FLAT_TABLE_MAX_SIDE;
    this.thresholdCache = this.hasFlatTables ? new Array(r) : [];

    if (this.hasFlatTables) {
      const ranks = new Int32Array(r * k);
      const aliveAt = new Uint8Array(r * k);
      const hasCannon = new Uint8Array(r);
      const progressTable = new Int32Array(r);
      for (let idx = 0; idx < r; idx++) {
        let hc = 0;
        let prog = 0;
        const base = idx * k;
        for (let i = 0; i < k; i++) {
          const g = groups[i];
          const gr = Math.floor(idx / this.radix[i]) % this.groupLens[i];
          ranks[base + i] = gr;
          const al = g.rankAlive[gr];
          aliveAt[base + i] = al;
          if (al > 0 && this.hasCannonGroup[i]) hc = 1;
          prog += (g.count - al) * (g.profile.hull + 1) + g.rankDmgSum[gr];
        }
        hasCannon[idx] = hc;
        progressTable[idx] = prog;
      }
      this.ranks = ranks;
      this.aliveAt = aliveAt;
      this.hasCannon = hasCannon;
      this.progressTable = progressTable;
    } else {
      this.ranks = EMPTY_I32;
      this.aliveAt = new Uint8Array(0);
      this.hasCannon = new Uint8Array(0);
      this.progressTable = EMPTY_I32;
    }
  }

  rankOf(idx: number, g: number): number {
    if (this.hasFlatTables) return this.ranks[idx * this.nGroups + g];
    return Math.floor(idx / this.radix[g]) % this.groupLens[g];
  }

  aliveIn(idx: number, g: number): number {
    if (this.hasFlatTables) return this.aliveAt[idx * this.nGroups + g];
    return this.groups[g].rankAlive[this.rankOf(idx, g)];
  }

  hasLivingCannon(idx: number): boolean {
    if (this.hasFlatTables) return this.hasCannon[idx] !== 0;
    for (let i = 0; i < this.nGroups; i++) {
      if (this.hasCannonGroup[i] && this.aliveIn(idx, i) > 0) return true;
    }
    return false;
  }

  progressOf(idx: number): number {
    if (this.hasFlatTables) return this.progressTable[idx];
    let prog = 0;
    for (let i = 0; i < this.nGroups; i++) {
      const g = this.groups[i];
      const gr = this.rankOf(idx, i);
      prog += (g.count - g.rankAlive[gr]) * (g.profile.hull + 1) + g.rankDmgSum[gr];
    }
    return prog;
  }

  decode(idx: number): GroupDamage[] {
    const out: GroupDamage[] = new Array(this.nGroups);
    for (let i = 0; i < this.nGroups; i++) out[i] = this.groups[i].multisets[this.rankOf(idx, i)];
    return out;
  }

  /** Distinct shields of living groups in state `idx`, sorted ascending. */
  livingThresholds(idx: number): number[] {
    if (this.hasFlatTables) {
      let t = this.thresholdCache[idx];
      if (t !== undefined) return t;
      t = this.computeThresholds(idx);
      this.thresholdCache[idx] = t;
      return t;
    }
    return this.computeThresholds(idx);
  }

  private computeThresholds(idx: number): number[] {
    const out: number[] = [];
    for (let i = 0; i < this.nGroups; i++) {
      if (this.aliveIn(idx, i) === 0) continue;
      const sh = this.shields[i];
      if (!out.includes(sh)) out.push(sh);
    }
    if (out.length > 1) out.sort((a, b) => a - b);
    return out;
  }

  /** Returns true iff state `a` is at least as damaged as state `b` in every group (so `a` dominates `b`). */
  dominates(a: number, b: number): boolean {
    const k = this.nGroups;
    if (this.hasFlatTables) {
      const ranks = this.ranks;
      const ba = a * k;
      const bb = b * k;
      for (let i = 0; i < k; i++) {
        const ra = ranks[ba + i];
        const rb = ranks[bb + i];
        if (ra === rb) continue;
        if (ra > rb || this.groups[i].dom[ra * this.groupLens[i] + rb] === 0) return false;
      }
      return true;
    }
    for (let i = 0; i < k; i++) {
      const ra = this.rankOf(a, i);
      const rb = this.rankOf(b, i);
      if (ra === rb) continue;
      if (ra > rb || this.groups[i].dom[ra * this.groupLens[i] + rb] === 0) return false;
    }
    return true;
  }

  /** Precomputed neutral targeting score table: [-alive per size..., +damage per size...]. */
  getNeutralScores(): Int32Array {
    if (this.neutralScores) return this.neutralScores;
    const K = this.neutralSizes.length;
    const stride = K * 2;
    const scores = new Int32Array(this.size * stride);
    const sizeIdx = this.groups.map((g) => this.neutralSizes.indexOf(g.profile.size));
    for (let idx = 0; idx < this.size; idx++) {
      const base = idx * stride;
      for (let i = 0; i < this.nGroups; i++) {
        const si = sizeIdx[i];
        const gr = this.rankOf(idx, i);
        scores[base + si] -= this.groups[i].rankAlive[gr];
        scores[base + K + si] += this.groups[i].rankDmgSum[gr];
      }
    }
    this.neutralScores = scores;
    return scores;
  }

  /** Compare two enemy states under the neutral targeting rule (without flat table fallback). */
  compareNeutral(a: number, b: number): number {
    if (this.hasFlatTables) {
      const scores = this.getNeutralScores();
      const stride = this.neutralStride;
      const ba = a * stride;
      const bb = b * stride;
      for (let i = 0; i < stride; i++) {
        const d = scores[ba + i] - scores[bb + i];
        if (d !== 0) return d;
      }
      return 0;
    }
    const K = this.neutralSizes.length;
    for (let si = 0; si < K; si++) {
      const sz = this.neutralSizes[si];
      let dAlive = 0;
      for (let i = 0; i < this.nGroups; i++) {
        if (this.groups[i].profile.size !== sz) continue;
        dAlive += this.aliveIn(b, i) - this.aliveIn(a, i); // fewer alive = more kills
      }
      if (dAlive !== 0) return dAlive;
    }
    for (let si = 0; si < K; si++) {
      const sz = this.neutralSizes[si];
      let dDmg = 0;
      for (let i = 0; i < this.nGroups; i++) {
        if (this.groups[i].profile.size !== sz) continue;
        dDmg += this.groups[i].rankDmgSum[this.rankOf(a, i)] - this.groups[i].rankDmgSum[this.rankOf(b, i)];
      }
      if (dDmg !== 0) return dDmg;
    }
    return 0;
  }
}

interface TrieNode {
  raw: Int32Array;
  final: Int32Array | null;
  children: Map<number, TrieNode> | null;
}

export interface HitType {
  damage: number;
  maxShield: number;
  key: number;
}

/**
 * Shared hit-assignment engine for one enemy side.
 * Caches an incremental trie of hit steps per enemyIdx, shared across all shooting groups,
 * alive counts, weapon kinds (cannons/missiles), and reroll branches.
 */
export class HitEngine {
  private codec: SideCodec;
  /** Where hits are applied one by one: `codec` itself, or the same side without the limit on damaged ships. */
  private wide: SideCodec;
  /** Rank translations by group, when `wide` is another codec; -1 for ranks over the limit. */
  private toWide: Int32Array[] | null = null;
  private toNarrow: Int32Array[] | null = null;
  private neutral: boolean;
  private keepDominated: boolean;
  private seenStamp: Int32Array;
  private stamp = 0;
  private scratch: Int32Array;
  private roots: (TrieNode | undefined)[] | Map<number, TrieNode>;
  private compCache = new Map<string, { counts: number[]; p: number }[]>();
  private binomCache = new Map<number, Float64Array>();

  /**
   * `keepDominated`: also offer choices that another choice outdoes in damage everywhere. Those can be the best
   * against Rift weapons, whose damage to their own side must first destroy what it can.
   * `wide`: the same groups without the limit on damaged ships that `codec` has. The limit then only applies to what
   * a whole roll leaves, so two ships may be damaged on the way to destroying both.
   */
  constructor(codec: SideCodec, neutral: boolean, keepDominated = false, wide: SideCodec = codec) {
    this.codec = codec;
    this.wide = wide;
    if (wide !== codec) {
      const translate = (from: SideCodec, to: SideCodec) =>
        from.groups.map((g, i) => Int32Array.from(g.multisets, (m) => to.groups[i].rank.get(m.join(',')) ?? -1));
      this.toWide = translate(codec, wide);
      this.toNarrow = translate(wide, codec);
    }
    this.neutral = neutral;
    this.keepDominated = keepDominated;
    // `wide` has at least the states of `codec`, so its tables are big enough for both.
    this.seenStamp = wide.hasFlatTables ? new Int32Array(wide.size) : EMPTY_I32;
    this.scratch = wide.hasFlatTables ? new Int32Array(wide.size) : EMPTY_I32;
    this.roots = codec.hasFlatTables ? new Array(codec.size) : new Map();
  }

  private cachedBinom(n: number, hitFaces: number): Float64Array {
    const key = (n << 3) | hitFaces;
    let arr = this.binomCache.get(key);
    if (!arr) {
      arr = new Float64Array(n + 1);
      const probs = [(6 - hitFaces) / 6, hitFaces / 6];
      const comps = compositions(n, probs);
      for (let i = 0; i < comps.length; i++) arr[comps[i].counts[1]] += comps[i].p;
      this.binomCache.set(key, arr);
    }
    return arr;
  }

  private cachedCompositions(n: number, probs: number[]): { counts: number[]; p: number }[] {
    const key = n + ':' + probs.join(',');
    let c = this.compCache.get(key);
    if (!c) {
      c = compositions(n, probs);
      this.compCache.set(key, c);
    }
    return c;
  }

  private getRoot(enemyIdx: number): TrieNode {
    let node = Array.isArray(this.roots) ? this.roots[enemyIdx] : this.roots.get(enemyIdx);
    if (!node) {
      const final = Int32Array.of(enemyIdx);
      node = { raw: this.toWide ? Int32Array.of(this.widen(enemyIdx, this.toWide)) : final, final, children: null };
      if (Array.isArray(this.roots)) this.roots[enemyIdx] = node;
      else this.roots.set(enemyIdx, node);
    }
    return node;
  }

  /** The wide codec's index for a state. */
  private widen(idx: number, toWide: Int32Array[]): number {
    let out = 0;
    for (let g = 0; g < toWide.length; g++) out += toWide[g][this.codec.rankOf(idx, g)] * this.wide.radix[g];
    return out;
  }

  /** The given wide states that are within the limit on damaged ships, as this codec's indices (the order is kept). */
  private narrow(states: Int32Array, toNarrow: Int32Array[]): Int32Array {
    const out: number[] = [];
    next: for (let i = 0; i < states.length; i++) {
      let idx = 0;
      for (let g = 0; g < toNarrow.length; g++) {
        const r = toNarrow[g][this.wide.rankOf(states[i], g)];
        if (r < 0) continue next;
        idx += r * this.codec.radix[g];
      }
      out.push(idx);
    }
    return Int32Array.from(out);
  }

  private applyOneHit(states: Int32Array, damage: number, maxShield: number): Int32Array {
    if (states.length === 1 && states[0] === 0) return states;
    const codec = this.wide;
    const nGroups = codec.nGroups;
    const shields = codec.shields;
    const radix = codec.radix;
    const groups = codec.groups;

    if (codec.hasFlatTables) {
      let st = ++this.stamp;
      if (st === 0x7fffffff) {
        this.seenStamp.fill(0);
        st = this.stamp = 1;
      }
      const seenStamp = this.seenStamp;
      const scratch = this.scratch;
      const ranks = codec.ranks;
      let outLen = 0;
      let anyAssigned = false;

      for (let i = 0; i < states.length; i++) {
        const s = states[i];
        const rBase = s * nGroups;
        let assigned = false;
        for (let g = 0; g < nGroups; g++) {
          if (shields[g] > maxShield) continue;
          const r = ranks[rBase + g];
          if (r === 0) continue;
          assigned = true;
          anyAssigned = true;
          const nextRanks = groups[g].hitTargets[damage][r];
          const rad = radix[g];
          const base = s - r * rad;
          for (let k = 0; k < nextRanks.length; k++) {
            const ns = base + nextRanks[k] * rad;
            if (seenStamp[ns] !== st) {
              seenStamp[ns] = st;
              scratch[outLen++] = ns;
            }
          }
        }
        if (!assigned && seenStamp[s] !== st) {
          seenStamp[s] = st;
          scratch[outLen++] = s;
        }
      }
      if (!anyAssigned) return states;
      const out = scratch.slice(0, outLen);
      if (outLen > 1) out.sort();
      return out;
    }

    // Fallback for huge single-side state spaces
    const seen = new Set<number>();
    let anyAssigned = false;
    for (let i = 0; i < states.length; i++) {
      const s = states[i];
      let assigned = false;
      for (let g = 0; g < nGroups; g++) {
        if (shields[g] > maxShield) continue;
        const r = codec.rankOf(s, g);
        if (r === 0) continue;
        assigned = true;
        anyAssigned = true;
        const nextRanks = groups[g].hitTargets[damage][r];
        const rad = radix[g];
        const base = s - r * rad;
        for (let k = 0; k < nextRanks.length; k++) seen.add(base + nextRanks[k] * rad);
      }
      if (!assigned) seen.add(s);
    }
    if (!anyAssigned) return states;
    const out = Int32Array.from(seen);
    if (out.length > 1) out.sort();
    return out;
  }

  private finalize(states: Int32Array): Int32Array {
    if (this.toNarrow) states = this.narrow(states, this.toNarrow);
    const len = states.length;
    if (len <= 1) return states;
    const codec = this.codec;

    if (this.neutral) {
      let bestCount = 1;
      const bestArr = this.wide.hasFlatTables ? this.scratch : new Int32Array(len);
      bestArr[0] = states[0];
      let bestRef = states[0];
      for (let i = 1; i < len; i++) {
        const s = states[i];
        const cmp = codec.compareNeutral(s, bestRef);
        if (cmp > 0) {
          bestRef = s;
          bestArr[0] = s;
          bestCount = 1;
        } else if (cmp === 0) {
          bestArr[bestCount++] = s;
        }
      }
      return bestCount === len ? states : bestArr.slice(0, bestCount);
    }

    if (this.keepDominated) return states;

    // Player shooter: Pareto dominance pruning (states is sorted ascending by HP,
    // so only an earlier state can dominate a later state).
    const kept = this.wide.hasFlatTables ? this.scratch : new Int32Array(len);
    let keptLen = 0;
    for (let i = 0; i < len; i++) {
      const b = states[i];
      let dominated = false;
      for (let j = 0; j < keptLen; j++) {
        if (codec.dominates(kept[j], b)) {
          dominated = true;
          break;
        }
      }
      if (!dominated) kept[keptLen++] = b;
    }
    return keptLen === len ? states : kept.slice(0, keptLen);
  }

  /** Called with the number of states each newly applied hit leads to. */
  onHit: ((states: number) => void) | null = null;

  private stepNode(node: TrieNode, damage: number, maxShield: number, key: number): TrieNode {
    let next = node.children?.get(key);
    if (!next) {
      const nextRaw = this.applyOneHit(node.raw, damage, maxShield);
      this.onHit?.(nextRaw.length);
      if (nextRaw === node.raw) {
        if (!node.children) node.children = new Map();
        node.children.set(key, node);
        return node;
      }
      next = { raw: nextRaw, final: null, children: null };
      if (!node.children) node.children = new Map();
      node.children.set(key, next);
    }
    return next;
  }

  resolveHitCounts(enemyIdx: number, hitTypes: HitType[], hitCounts: Int32Array): Int32Array {
    let node = this.getRoot(enemyIdx);
    for (let t = 0; t < hitTypes.length; t++) {
      let c = hitCounts[t];
      if (c === 0) continue;
      const ht = hitTypes[t];
      const key = ht.key;
      while (c > 0) {
        const next = this.stepNode(node, ht.damage, ht.maxShield, key);
        if (next === node) break;
        node = next;
        c--;
      }
    }
    if (!node.final) node.final = this.finalize(node.raw);
    return node.final;
  }

  private prepareRollMapping(
    colours: DieColour[],
    thresholds: number[],
    splitter: boolean,
  ): { hitTypes: HitType[]; mapType: Int32Array; mapMult: Int32Array; nCats: number } {
    const nCats = thresholds.length;
    const hitTypes: HitType[] = [];
    const byKey = new Map<number, number>();

    for (let c = 0; c < colours.length; c++) {
      const col = colours[c];
      const dmg = col === 'red' && splitter ? 1 : DIE_DAMAGE[col];
      for (let k = 0; k < nCats; k++) {
        const ms = thresholds[k];
        const key = (dmg << 16) | (ms + 32768);
        if (!byKey.has(key)) {
          byKey.set(key, hitTypes.length);
          hitTypes.push({ damage: dmg, maxShield: ms, key });
        }
      }
    }
    // Sort hit types in canonical order: damage descending, maxShield ascending.
    hitTypes.sort((a, b) => b.damage - a.damage || a.maxShield - b.maxShield);
    byKey.clear();
    for (let i = 0; i < hitTypes.length; i++) byKey.set(hitTypes[i].key, i);

    const mapType = new Int32Array(colours.length * nCats);
    const mapMult = new Int32Array(colours.length * nCats);
    for (let c = 0; c < colours.length; c++) {
      const col = colours[c];
      const split = col === 'red' && splitter;
      const dmg = split ? 1 : DIE_DAMAGE[col];
      const mult = split ? DIE_DAMAGE.red : 1;
      for (let k = 0; k < nCats; k++) {
        const key = (dmg << 16) | (thresholds[k] + 32768);
        mapType[c * nCats + k] = byKey.get(key)!;
        mapMult[c * nCats + k] = mult;
      }
    }
    return { hitTypes, mapType, mapMult, nCats };
  }

  /** Build a FastTree directly into a FastTreeArena (zero per-tree TypedArray allocations on fast path). */
  buildFastTreeInArena(
    arena: FastTreeArena,
    group: FlatGroup,
    kind: 'cannons' | 'missiles',
    alive: number,
    enemyIdx: number,
    splitter: boolean,
  ): number {
    if (alive === 0 || enemyIdx === 0) return 0;
    const thresholds = this.codec.livingThresholds(enemyIdx);
    if (thresholds.length === 0) return 0;

    const dice = group.profile[kind];
    const colours = DIE_COLOURS.filter((c) => dice[c] > 0);

    if (colours.length === 1 && thresholds.length === 1) {
      const col = colours[0];
      const split = col === 'red' && splitter;
      const dmg = split ? 1 : DIE_DAMAGE[col];
      const mult = split ? DIE_DAMAGE.red : 1;
      const ms = thresholds[0];
      const key = (dmg << 16) | (ms + 32768);
      const nDice = alive * dice[col];
      const extra = group.profile.computer - ms;
      const hitFaces = Math.min(5, Math.max(1, 1 + extra));
      const hitProbs = binomialHitProbs(nDice, hitFaces);
      const pStay = hitProbs[0];

      let node = this.getRoot(enemyIdx);
      const fEnemies: number[] = [];
      const fProbs: number[] = [];
      const cOpts: Int32Array[] = [];
      const cProbs: number[] = [];

      for (let h = 1; h <= nDice; h++) {
        const p = hitProbs[h];
        if (p === 0) {
          for (let s = 0; s < mult; s++) {
            const next = this.stepNode(node, dmg, ms, key);
            if (next === node) break;
            node = next;
          }
          continue;
        }
        let saturated = false;
        for (let s = 0; s < mult; s++) {
          const next = this.stepNode(node, dmg, ms, key);
          if (next === node) {
            saturated = true;
            break;
          }
          node = next;
        }
        if (!node.final) node.final = this.finalize(node.raw);
        const res = node.final;

        let pSum = p;
        if (saturated) {
          for (let h2 = h + 1; h2 <= nDice; h2++) pSum += hitProbs[h2];
        }

        if (res.length === 1) {
          const e = res[0];
          const idx = fEnemies.indexOf(e);
          if (idx >= 0) fProbs[idx] += pSum;
          else {
            fEnemies.push(e);
            fProbs.push(pSum);
          }
        } else if (cOpts.length > 0 && cOpts[cOpts.length - 1] === res) {
          cProbs[cProbs.length - 1] += pSum;
        } else {
          cOpts.push(res);
          cProbs.push(pSum);
        }
        if (saturated) break;
      }

      return arena.addRaw(pStay, fEnemies, fProbs, cOpts, cProbs);
    }

    const t = this.buildFastTree(group, kind, alive, enemyIdx, splitter);
    return arena.addFromFastTree(t);
  }

  /** Build a compact FastTree (rerolls === 0) for (group, kind, alive, enemyIdx). */
  buildFastTree(
    group: FlatGroup,
    kind: 'cannons' | 'missiles',
    alive: number,
    enemyIdx: number,
    splitter: boolean,
  ): FastTree {
    if (alive === 0 || enemyIdx === 0) return UNCHANGED_FAST_TREE;
    const thresholds = this.codec.livingThresholds(enemyIdx);
    if (thresholds.length === 0) return UNCHANGED_FAST_TREE;

    const dice = group.profile[kind];
    const colours = DIE_COLOURS.filter((c) => dice[c] > 0);

    // Fast path: 1 colour & 1 shield threshold (zero Maps, zero strings, single trie walk).
    if (colours.length === 1 && thresholds.length === 1) {
      const col = colours[0];
      const split = col === 'red' && splitter;
      const dmg = split ? 1 : DIE_DAMAGE[col];
      const mult = split ? DIE_DAMAGE.red : 1;
      const ms = thresholds[0];
      const key = (dmg << 16) | (ms + 32768);
      const nDice = alive * dice[col];
      // Faces 2..5 hit when face + computer - ms >= 6; face 6 always hits; face 1 always misses.
      const extra = group.profile.computer - ms;
      const hitFaces = Math.min(5, Math.max(1, 1 + extra));
      const hitProbs = this.cachedBinom(nDice, hitFaces);
      const pStay = hitProbs[0];

      let node = this.getRoot(enemyIdx);
      const fEnemies: number[] = [];
      const fProbs: number[] = [];
      const cOpts: Int32Array[] = [];
      const cProbs: number[] = [];
      let totalChoiceOpts = 0;

      for (let h = 1; h <= nDice; h++) {
        const p = hitProbs[h];
        if (p === 0) {
          for (let s = 0; s < mult; s++) {
            const next = this.stepNode(node, dmg, ms, key);
            if (next === node) break;
            node = next;
          }
          continue;
        }
        let saturated = false;
        for (let s = 0; s < mult; s++) {
          const next = this.stepNode(node, dmg, ms, key);
          if (next === node) {
            saturated = true;
            break;
          }
          node = next;
        }
        if (!node.final) node.final = this.finalize(node.raw);
        const res = node.final;

        // If saturated, all remaining hit counts h..nDice land on this exact same node!
        let pSum = p;
        if (saturated) {
          for (let h2 = h + 1; h2 <= nDice; h2++) pSum += hitProbs[h2];
        }

        if (res.length === 1) {
          const e = res[0];
          const idx = fEnemies.indexOf(e);
          if (idx >= 0) fProbs[idx] += pSum;
          else {
            fEnemies.push(e);
            fProbs.push(pSum);
          }
        } else {
          // If saturated with previous node, merge with last choice if same ref
          if (cOpts.length > 0 && cOpts[cOpts.length - 1] === res) {
            cProbs[cProbs.length - 1] += pSum;
          } else {
            cOpts.push(res);
            cProbs.push(pSum);
            totalChoiceOpts += res.length;
          }
        }
        if (saturated) break;
      }

      const nForced = fEnemies.length;
      const forcedProb = nForced > 0 ? Float64Array.from(fProbs) : EMPTY_F64;
      const forcedEnemy = nForced > 0 ? Int32Array.from(fEnemies) : EMPTY_I32;
      const nChoice = cOpts.length;
      if (nChoice === 0) {
        return { pStay, forcedProb, forcedEnemy, choiceProb: EMPTY_F64, choiceOffsets: EMPTY_I32, choiceEnemies: EMPTY_I32 };
      }
      const choiceProb = Float64Array.from(cProbs);
      const choiceOffsets = new Int32Array(nChoice + 1);
      const choiceEnemies = new Int32Array(totalChoiceOpts);
      let off = 0;
      for (let i = 0; i < nChoice; i++) {
        choiceOffsets[i] = off;
        choiceEnemies.set(cOpts[i], off);
        off += cOpts[i].length;
      }
      choiceOffsets[nChoice] = off;
      return { pStay, forcedProb, forcedEnemy, choiceProb, choiceOffsets, choiceEnemies };
    }

    const probs = categoryProbabilities(group.profile.computer, thresholds);
    const { hitTypes, mapType, mapMult, nCats } = this.prepareRollMapping(colours, thresholds, splitter);
    const hitCounts = new Int32Array(hitTypes.length);

    let pStay = 0;
    const forcedMap = new Map<number, number>();
    const choiceByRef = new Map<Int32Array, number>();
    const choiceByKey = new Map<string, { opts: Int32Array; p: number }>();

    const lists = colours.map((c) => this.cachedCompositions(alive * dice[c], probs));
    const nCol = colours.length;
    const chosen: number[][] = new Array(nCol);

    const emit = (p: number) => {
      hitCounts.fill(0);
      let totalHits = 0;
      for (let c = 0; c < nCol; c++) {
        const row = chosen[c];
        const base = c * nCats;
        for (let k = 0; k < nCats; k++) {
          const cnt = row[k + 1];
          if (cnt > 0) {
            const h = cnt * mapMult[base + k];
            hitCounts[mapType[base + k]] += h;
            totalHits += h;
          }
        }
      }
      if (totalHits === 0) {
        pStay += p;
        return;
      }
      const res = this.resolveHitCounts(enemyIdx, hitTypes, hitCounts);
      if (res.length === 1) {
        const e = res[0];
        forcedMap.set(e, (forcedMap.get(e) ?? 0) + p);
      } else {
        choiceByRef.set(res, (choiceByRef.get(res) ?? 0) + p);
      }
    };

    const walkCartesian = (ci: number, pAcc: number) => {
      const list = lists[ci];
      if (ci === nCol - 1) {
        for (let i = 0; i < list.length; i++) {
          chosen[ci] = list[i].counts;
          emit(pAcc * list[i].p);
        }
        return;
      }
      for (let i = 0; i < list.length; i++) {
        chosen[ci] = list[i].counts;
        walkCartesian(ci + 1, pAcc * list[i].p);
      }
    };
    walkCartesian(0, 1);

    // Deduplicate choice arrays with identical contents from different trie nodes.
    for (const [opts, p] of choiceByRef) {
      const key = opts.join(',');
      const cur = choiceByKey.get(key);
      if (cur) cur.p += p;
      else choiceByKey.set(key, { opts, p });
    }

    return packFastTree(pStay, forcedMap, choiceByKey);
  }

  /** Build a compact RerollTree (rerolls > 0) for Lyra. */
  buildRerollTree(
    group: FlatGroup,
    kind: 'cannons' | 'missiles',
    alive: number,
    enemyIdx: number,
    rerolls: number,
    splitter: boolean,
  ): RerollTree {
    if (alive === 0 || enemyIdx === 0) return UNCHANGED_REROLL_TREE;
    const thresholds = this.codec.livingThresholds(enemyIdx);
    if (thresholds.length === 0) return UNCHANGED_REROLL_TREE;

    const dice = group.profile[kind];
    const colours = DIE_COLOURS.filter((c) => dice[c] > 0);
    const probs = categoryProbabilities(group.profile.computer, thresholds);
    const { hitTypes, mapType, mapMult, nCats } = this.prepareRollMapping(colours, thresholds, splitter);
    const hitCounts = new Int32Array(hitTypes.length);
    const nCol = colours.length;
    const top = probs.length - 1; // category that beats every shield: never worth rerolling

    const resolveCounts = (counts: number[][]): Int32Array => {
      hitCounts.fill(0);
      let totalHits = 0;
      for (let c = 0; c < nCol; c++) {
        const row = counts[c];
        const base = c * nCats;
        for (let k = 0; k < nCats; k++) {
          const cnt = row[k + 1];
          if (cnt > 0) {
            const h = cnt * mapMult[base + k];
            hitCounts[mapType[base + k]] += h;
            totalHits += h;
          }
        }
      }
      if (totalHits === 0) return Int32Array.of(enemyIdx);
      return this.resolveHitCounts(enemyIdx, hitTypes, hitCounts);
    };

    const compsByDice: { counts: number[]; p: number }[][] = [];
    const rollsOf = (n: number) => (compsByDice[n] ??= this.cachedCompositions(n, probs));

    // Gambles by (dice kept, dice rerolled), shared by every roll that offers them.
    const chances = new Map<string, RerollChance>();
    const buildRerollOptions = (counts: number[][]): RerollChance[] => {
      const options: RerollChance[] = [];
      const slots: { c: number; k: number; max: number }[] = [];
      for (let c = 0; c < nCol; c++) {
        for (let k = 0; k < top; k++) {
          if (counts[c][k] > 0) slots.push({ c, k, max: counts[c][k] });
        }
      }
      const pick = new Int32Array(slots.length);
      const rec = (i: number, used: number) => {
        if (i === slots.length) {
          if (used === 0) return;
          const kept = counts.map((row) => row.slice());
          const rerolled = new Int32Array(nCol);
          for (let j = 0; j < slots.length; j++) {
            const pj = pick[j];
            if (pj > 0) {
              kept[slots[j].c][slots[j].k] -= pj;
              rerolled[slots[j].c] += pj;
            }
          }
          const chanceKey = kept.join(';') + '|' + rerolled.join(',');
          const known = chances.get(chanceKey);
          if (known) {
            options.push(known);
            return;
          }
          const subLists = new Array<{ counts: number[]; p: number }[]>(nCol);
          for (let c = 0; c < nCol; c++) subLists[c] = rollsOf(rerolled[c]);

          const forcedMap = new Map<number, number>();
          const choiceByRef = new Map<Int32Array, number>();
          const combined = kept.map((row) => row.slice());

          const walkSub = (ci: number, pAcc: number) => {
            const list = subLists[ci];
            const kRow = kept[ci];
            const cRow = combined[ci];
            for (let idx = 0; idx < list.length; idx++) {
              const part = list[idx];
              const pCounts = part.counts;
              for (let k = 0; k <= nCats; k++) cRow[k] = kRow[k] + pCounts[k];
              if (ci === nCol - 1) {
                const p = pAcc * part.p;
                const res = resolveCounts(combined);
                if (res.length === 1) {
                  const e = res[0];
                  forcedMap.set(e, (forcedMap.get(e) ?? 0) + p);
                } else {
                  choiceByRef.set(res, (choiceByRef.get(res) ?? 0) + p);
                }
              } else {
                walkSub(ci + 1, pAcc * part.p);
              }
            }
          };
          walkSub(0, 1);

          const choiceByKey = new Map<string, { opts: Int32Array; p: number }>();
          for (const [opts, p] of choiceByRef) {
            const key = opts.join(',');
            const cur = choiceByKey.get(key);
            if (cur) cur.p += p;
            else choiceByKey.set(key, { opts, p });
          }
          const packed = packFastTree(0, forcedMap, choiceByKey);
          const chance: RerollChance = {
            rerollsAfter: rerolls - used,
            forcedProb: packed.forcedProb,
            forcedEnemy: packed.forcedEnemy,
            choiceProb: packed.choiceProb,
            choiceOffsets: packed.choiceOffsets,
            choiceEnemies: packed.choiceEnemies,
          };
          chances.set(chanceKey, chance);
          options.push(chance);
          return;
        }
        const maxN = Math.min(slots[i].max, rerolls - used);
        for (let n = 0; n <= maxN; n++) {
          pick[i] = n;
          rec(i + 1, used + n);
        }
        pick[i] = 0;
      };
      rec(0, 0);
      return options;
    };

    let pMiss = 0;
    let missRerollOptions: RerollChance[] = [];
    const hitBranches: RerollBranch[] = [];

    const lists = colours.map((c) => this.cachedCompositions(alive * dice[c], probs));
    const chosen: number[][] = new Array(nCol);

    const walkTop = (ci: number, pAcc: number) => {
      const list = lists[ci];
      for (let i = 0; i < list.length; i++) {
        chosen[ci] = list[i].counts;
        if (ci === nCol - 1) {
          const p = pAcc * list[i].p;
          let hasHit = false;
          for (let c = 0; c < nCol && !hasHit; c++) {
            for (let k = 1; k <= nCats; k++) {
              if (chosen[c][k] > 0) {
                hasHit = true;
                break;
              }
            }
          }
          if (!hasHit) {
            pMiss += p;
            missRerollOptions = buildRerollOptions(chosen);
          } else {
            hitBranches.push({
              p,
              keepEnemies: resolveCounts(chosen),
              rerollOptions: buildRerollOptions(chosen),
            });
          }
        } else {
          walkTop(ci + 1, pAcc * list[i].p);
        }
      }
    };
    walkTop(0, 1);

    return { pMiss, missRerollOptions, hitBranches };
  }
}

function packFastTree(
  pStay: number,
  forcedMap: Map<number, number>,
  choiceByKey: Map<string, { opts: Int32Array; p: number }>,
): FastTree {
  const nForced = forcedMap.size;
  const forcedProb = nForced > 0 ? new Float64Array(nForced) : EMPTY_F64;
  const forcedEnemy = nForced > 0 ? new Int32Array(nForced) : EMPTY_I32;
  let fi = 0;
  for (const [e, p] of forcedMap) {
    forcedEnemy[fi] = e;
    forcedProb[fi] = p;
    fi++;
  }

  const nChoice = choiceByKey.size;
  if (nChoice === 0) {
    return {
      pStay,
      forcedProb,
      forcedEnemy,
      choiceProb: EMPTY_F64,
      choiceOffsets: EMPTY_I32,
      choiceEnemies: EMPTY_I32,
    };
  }
  const choiceProb = new Float64Array(nChoice);
  const choiceOffsets = new Int32Array(nChoice + 1);
  let totalOpts = 0;
  for (const { opts } of choiceByKey.values()) totalOpts += opts.length;
  const choiceEnemies = new Int32Array(totalOpts);

  let ci = 0;
  let off = 0;
  for (const { opts, p } of choiceByKey.values()) {
    choiceProb[ci] = p;
    choiceOffsets[ci] = off;
    choiceEnemies.set(opts, off);
    off += opts.length;
    ci++;
  }
  choiceOffsets[nChoice] = off;

  return { pStay, forcedProb, forcedEnemy, choiceProb, choiceOffsets, choiceEnemies };
}
