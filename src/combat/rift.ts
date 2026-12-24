// High-performance exact solver for battles with Rift weapons (Rift Cannon expansion rules).
//
// A Rift die ignores Computers and Shields. Faces: 1 damage; 2 damage; 3 damage plus 1 damage to one
// of your own Ships with Rift weapons; 1 damage to one of your own Ships with Rift weapons; two
// misses. Damage to your own Ships follows a fixed rule: destroy your Rift-armed Ships from largest to
// smallest if possible, otherwise inflict as much damage as possible, largest to smallest.
//
// Performance architecture:
// - Reuses HP-ordered topological integer SideCodecs: every hit on EITHER side strictly decreases
//   that side's integer index, so bottom-up 2D cache-tiled DP (s0 = 1..S0-1, s1 = 1..S1-1) satisfies
//   every joint self-damage + enemy-damage dependency in topological order.
// - Precomputes a flat SelfTable per side (1-damage neutral rule on Rift-armed ships).
// - Factors each activation (group, alive, enemyIdx) into a contiguous typed-array RiftArena
//   (merging regular top-shield hits with Rift ALWAYS hits, deduplicating identical (self, foeStates)
//   outcomes via HitEngine's incremental hit-step trie).
// - Stores (attWin, defWin) pairs interleaved in unit-stride Float64Arrays, followed by an
//   active-only max-heap reverse-topological forward pass.

import { enumerateAssignments, neutralBest, type GroupDamage, type Hit, type TargetGroup } from './assign';
import { categoryProbabilities, compositions } from './dice';
import { damagedLimits, limitedMultisetCount, Work, type FocusRule } from './focus';
import {
  binomialHitProbs,
  buildFlatGroup,
  buildGroupRankTrie,
  buildOneHitGraph,
  hasDice,
  HitEngine,
  lookupGroupRank,
  reachableDamages,
  resizeF64,
  resizeI32,
  SideCodec,
  sideHitDamages,
  sideName,
  type FlatGroup,
  type GroupRankTrie,
  type HitType,
  type OneHitGraph,
  type SideIdx,
} from './state';
import {
  DIE_COLOURS,
  DIE_DAMAGE,
  TooLargeError,
  type Battle,
  type BattleResult,
  type CombatProfile,
  type Side,
  type SurvivorOutcome,
} from './types';

export const RIFT_STATE_LIMIT = 2_000_000;
/** Max dense engagement activation slots (each slot is 2 doubles = 16 bytes -> 12M slots = 192 MB). */
const DENSE_MAX_SLOTS = 12_000_000;
/** Max total doubles allocated across push-based 1-hit preAcc buffers (~80 MB). */
const PREACC_MAX_DOUBLES = 10_000_000;
/** Max total doubles allocated across opposing-side single-damage 1-hit DP tables (~112 MB). */
const FOE_OH_MAX_DOUBLES = 14_000_000;
/** Max nodes in a 1-hit multi-damage DAG and max scratch doubles per group. */
const ONEHIT_MAX_NODES = 256;
const ONEHIT_MAX_SCRATCH = 1_500_000;
/** Shield value no hit can beat / every Rift hit beats. */
const UNHITTABLE = 1e9;
const ALWAYS = UNHITTABLE - 1;

/** The five distinct Rift die results: [probability, damage to target, damage to self]. */
export const RIFT_FACES: [number, number, number][] = [
  [2 / 6, 0, 0],
  [1 / 6, 0, 1],
  [1 / 6, 1, 0],
  [1 / 6, 2, 0],
  [1 / 6, 3, 1],
];
const RIFT_FACE_PROBS = RIFT_FACES.map((f) => f[0]);

export const riftDice = (p: CombatProfile) => p.rift ?? 0;
export const hasRift = (battle: Battle) =>
  [battle.attacker, battle.defender].some((s) => s.groups.some((g) => g.count > 0 && riftDice(g.profile) > 0));

export const hasCannon = (p: CombatProfile) => riftDice(p) > 0 || hasDice(p.cannons);
const hasMissile = (p: CombatProfile) => hasDice(p.missiles);

/** Applies `self` points of damage to the shooter's Rift-armed ships by the fixed rule. */
export function selfDamageOptions(targets: TargetGroup[], rift: boolean[], start: GroupDamage[], self: number): GroupDamage[][] {
  if (self === 0) return [start];
  const own = targets.map((t, g) => ({ ...t, shield: rift[g] ? 0 : UNHITTABLE }));
  const hits: Hit[] = Array.from({ length: self }, () => ({ damage: 1, maxShield: ALWAYS }));
  return neutralBest(own, start, enumerateAssignments(own, start, hits));
}

// ---------- Precomputed integer SelfTable ----------

/**
 * Maps (ownIdx, selfDamage) -> resulting own state(s) under the fixed Rift self-damage rule.
 * Fast path: single[ownIdx * stride + self] >= 0 is the unique resulting state integer.
 * Rare tie path (two distinct Rift groups of the exact same size): < 0 indexes `multi[-v - 1]`.
 */
export class SelfTable {
  readonly maxSelf: number;
  readonly stride: number;
  readonly single: Int32Array;
  readonly multi: Int32Array[] = [];
  private codec: SideCodec;
  private riftMask: Uint8Array;
  private lazyCache: Map<number, Int32Array> | null = null;

  constructor(codec: SideCodec, maxSelf: number) {
    this.codec = codec;
    this.maxSelf = maxSelf;
    this.stride = maxSelf + 1;
    const riftMask = new Uint8Array(codec.nGroups);
    for (let i = 0; i < codec.nGroups; i++) riftMask[i] = riftDice(codec.groups[i].profile) > 0 ? 1 : 0;
    this.riftMask = riftMask;

    if (maxSelf === 0 || !codec.hasFlatTables) {
      this.single = new Int32Array(0);
      if (maxSelf > 0) this.lazyCache = new Map();
      return;
    }

    const S = codec.size;
    const stride = this.stride;
    const single = new Int32Array(S * stride);
    const seenStamp = new Int32Array(S);
    const scratch = new Int32Array(S);
    const bestScratch = new Int32Array(S);
    let stamp = 0;

    const nGroups = codec.nGroups;
    const ranks = codec.ranks;
    const radix = codec.radix;
    const groups = codec.groups;

    for (let own = 0; own < S; own++) {
      const rowOff = own * stride;
      single[rowOff] = own;
      if (own === 0) {
        for (let k = 1; k <= maxSelf; k++) single[rowOff + k] = 0;
        continue;
      }

      let cur: Int32Array = Int32Array.of(own);
      let prevEncoded = own;

      for (let k = 1; k <= maxSelf; k++) {
        let st = ++stamp;
        if (st === 0x7fffffff) {
          seenStamp.fill(0);
          st = stamp = 1;
        }
        let outLen = 0;
        let anyAssigned = false;

        for (let i = 0; i < cur.length; i++) {
          const s = cur[i];
          const rBase = s * nGroups;
          let assigned = false;
          for (let g = 0; g < nGroups; g++) {
            if (riftMask[g] === 0) continue;
            const r = ranks[rBase + g];
            if (r === 0) continue;
            assigned = true;
            anyAssigned = true;
            const nextRanks = groups[g].hitTargets[1][r];
            const rad = radix[g];
            const base = s - r * rad;
            for (let m = 0; m < nextRanks.length; m++) {
              const ns = base + nextRanks[m] * rad;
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

        if (!anyAssigned) {
          // All Rift-armed ships already destroyed: remaining self-damage has no effect.
          for (let rem = k; rem <= maxSelf; rem++) single[rowOff + rem] = prevEncoded;
          break;
        }

        cur = scratch.slice(0, outLen);
        // Apply fixed neutral targeting rule (non-Rift groups are unchanged so global compareNeutral matches).
        if (outLen === 1) {
          prevEncoded = cur[0];
          single[rowOff + k] = prevEncoded;
        } else {
          let bestCount = 1;
          let bestRef = cur[0];
          bestScratch[0] = bestRef;
          for (let i = 1; i < outLen; i++) {
            const s = cur[i];
            const cmp = codec.compareNeutral(s, bestRef);
            if (cmp > 0) {
              bestRef = s;
              bestScratch[0] = s;
              bestCount = 1;
            } else if (cmp === 0) {
              bestScratch[bestCount++] = s;
            }
          }
          if (bestCount === 1) {
            prevEncoded = bestScratch[0];
            single[rowOff + k] = prevEncoded;
          } else {
            const tieArr = bestScratch.slice(0, bestCount);
            this.multi.push(tieArr);
            prevEncoded = -this.multi.length;
            single[rowOff + k] = prevEncoded;
          }
        }
      }
    }

    this.single = single;
  }

  /** Fallback lookup when the side is too huge for flat tables. */
  getLazy(own: number, self: number): Int32Array {
    if (self === 0 || own === 0) return Int32Array.of(own);
    const key = own * this.stride + self;
    const hit = this.lazyCache!.get(key);
    if (hit) return hit;

    let cur = new Set<number>([own]);
    const codec = this.codec;
    for (let k = 0; k < self; k++) {
      const next = new Set<number>();
      let any = false;
      for (const s of cur) {
        let assigned = false;
        for (let g = 0; g < codec.nGroups; g++) {
          if (this.riftMask[g] === 0) continue;
          const r = codec.rankOf(s, g);
          if (r === 0) continue;
          assigned = true;
          any = true;
          const nextRanks = codec.groups[g].hitTargets[1][r];
          const rad = codec.radix[g];
          const base = s - r * rad;
          for (let m = 0; m < nextRanks.length; m++) next.add(base + nextRanks[m] * rad);
        }
        if (!assigned) next.add(s);
      }
      if (!any) break;
      cur = next;
    }

    const arr = [...cur];
    let best: number[] = [arr[0]];
    for (let i = 1; i < arr.length; i++) {
      const cmp = codec.compareNeutral(arr[i], best[0]);
      if (cmp > 0) best = [arr[i]];
      else if (cmp === 0) best.push(arr[i]);
    }
    const res = Int32Array.from(best);
    this.lazyCache!.set(key, res);
    return res;
  }
}

// ---------- Flat RiftArena ----------

function resizeU16(src: Uint16Array, newCap: number): Uint16Array {
  const dst = new Uint16Array(newCap);
  dst.set(src);
  return dst;
}

/**
 * Contiguous typed-array arena storing compiled Rift activation plans.
 * Choices sharing the same `foeStates` slice (across multiple `self` values) are grouped so:
 * 1. `choiceFoe` stores each distinct foe option set ONCE per plan (~3-5x smaller, L2-resident).
 * 2. `(self, p)` entries within each group are sorted by `self` ascending; whenever consecutive
 *    `self` values map to the same own state `enc` (saturated Rift HP), the entire foe scan is skipped!
 * Plan ID 0 is always UNCHANGED (pStay = 1, 0 forced, 0 choices).
 */
class RiftArena {
  count = 1;
  pStay: Float64Array;
  fStart: Int32Array;
  fEnd: Int32Array;
  cgStart: Int32Array;
  cgEnd: Int32Array;

  forcedLen = 0;
  forcedProb: Float64Array;
  forcedSelf: Uint16Array;
  forcedFoe: Int32Array;

  // Choice groups: each group has one foe slice [cgFoeStart..cgFoeEnd) and a sorted list of (self, p) [cgSpStart..cgSpEnd).
  cgLen = 0;
  cgFoeStart: Int32Array;
  cgFoeEnd: Int32Array;
  cgSpStart: Int32Array;
  cgSpEnd: Int32Array;

  spLen = 0;
  spSelf: Uint16Array;
  spProb: Float64Array;

  choiceFoeLen = 0;
  choiceFoe: Int32Array;

  constructor(initPlans = 256) {
    this.pStay = new Float64Array(initPlans);
    this.fStart = new Int32Array(initPlans);
    this.fEnd = new Int32Array(initPlans);
    this.cgStart = new Int32Array(initPlans);
    this.cgEnd = new Int32Array(initPlans);
    this.pStay[0] = 1;

    this.forcedProb = new Float64Array(256);
    this.forcedSelf = new Uint16Array(256);
    this.forcedFoe = new Int32Array(256);

    this.cgFoeStart = new Int32Array(512);
    this.cgFoeEnd = new Int32Array(512);
    this.cgSpStart = new Int32Array(512);
    this.cgSpEnd = new Int32Array(512);

    this.spSelf = new Uint16Array(1024);
    this.spProb = new Float64Array(1024);

    this.choiceFoe = new Int32Array(4096);
  }

  private growPlans(need: number) {
    if (need <= this.pStay.length) return;
    let cap = this.pStay.length;
    while (cap < need) cap *= 2;
    this.pStay = resizeF64(this.pStay, cap);
    this.fStart = resizeI32(this.fStart, cap);
    this.fEnd = resizeI32(this.fEnd, cap);
    this.cgStart = resizeI32(this.cgStart, cap);
    this.cgEnd = resizeI32(this.cgEnd, cap);
  }

  private growForced(need: number) {
    if (need <= this.forcedProb.length) return;
    let cap = this.forcedProb.length;
    while (cap < need) cap *= 2;
    this.forcedProb = resizeF64(this.forcedProb, cap);
    this.forcedSelf = resizeU16(this.forcedSelf, cap);
    this.forcedFoe = resizeI32(this.forcedFoe, cap);
  }

  private growCg(need: number) {
    if (need <= this.cgFoeStart.length) return;
    let cap = this.cgFoeStart.length;
    while (cap < need) cap *= 2;
    this.cgFoeStart = resizeI32(this.cgFoeStart, cap);
    this.cgFoeEnd = resizeI32(this.cgFoeEnd, cap);
    this.cgSpStart = resizeI32(this.cgSpStart, cap);
    this.cgSpEnd = resizeI32(this.cgSpEnd, cap);
  }

  private growSp(need: number) {
    if (need <= this.spProb.length) return;
    let cap = this.spProb.length;
    while (cap < need) cap *= 2;
    this.spSelf = resizeU16(this.spSelf, cap);
    this.spProb = resizeF64(this.spProb, cap);
  }

  private growChoiceFoe(need: number) {
    if (need <= this.choiceFoe.length) return;
    let cap = this.choiceFoe.length;
    while (cap < need) cap *= 2;
    this.choiceFoe = resizeI32(this.choiceFoe, cap);
  }

  addPlan(
    pStay: number,
    forced: Map<number, number>,
    choiceGroups: Map<string, { opts: Int32Array; selfProbs: Map<number, number> }>,
    foeStride: number,
  ): number {
    const id = this.count++;
    this.growPlans(this.count);
    this.pStay[id] = pStay;

    const nf = forced.size;
    const fs = this.forcedLen;
    if (nf > 0) {
      this.growForced(fs + nf);
      // Sort forced entries by (self asc, foe asc) for L1 locality.
      const entries: { self: number; foe: number; p: number }[] = [];
      for (const [k, p] of forced) {
        const self = Math.floor(k / foeStride);
        entries.push({ self, foe: k - self * foeStride, p });
      }
      entries.sort((a, b) => a.self - b.self || a.foe - b.foe);
      for (let i = 0; i < nf; i++) {
        this.forcedProb[fs + i] = entries[i].p;
        this.forcedSelf[fs + i] = entries[i].self;
        this.forcedFoe[fs + i] = entries[i].foe;
      }
      this.forcedLen = fs + nf;
    }
    this.fStart[id] = fs;
    this.fEnd[id] = this.forcedLen;

    const ncg = choiceGroups.size;
    const cgs = this.cgLen;
    if (ncg > 0) {
      this.growCg(cgs + ncg);
      let totalOpts = 0;
      let totalSp = 0;
      for (const cg of choiceGroups.values()) {
        totalOpts += cg.opts.length;
        totalSp += cg.selfProbs.size;
      }
      let es = this.choiceFoeLen;
      this.growChoiceFoe(es + totalOpts);
      let sps = this.spLen;
      this.growSp(sps + totalSp);

      let cgi = cgs;
      for (const { opts, selfProbs } of choiceGroups.values()) {
        this.cgFoeStart[cgi] = es;
        this.choiceFoe.set(opts, es);
        es += opts.length;
        this.cgFoeEnd[cgi] = es;

        this.cgSpStart[cgi] = sps;
        const spEntries = [...selfProbs.entries()].sort((a, b) => a[0] - b[0]);
        for (let i = 0; i < spEntries.length; i++) {
          this.spSelf[sps] = spEntries[i][0];
          this.spProb[sps] = spEntries[i][1];
          sps++;
        }
        this.cgSpEnd[cgi] = sps;
        cgi++;
      }
      this.cgLen = cgs + ncg;
      this.spLen = sps;
      this.choiceFoeLen = es;
    }
    this.cgStart[id] = cgs;
    this.cgEnd[id] = this.cgLen;
    return id;
  }
}

interface CompiledRoll {
  p: number;
  self: number;
  hitCounts: Int32Array;
  totalHits: number;
}

interface CompiledRollSet {
  hitTypes: HitType[];
  rolls: CompiledRoll[];
}

/** Shared compiled roll distributions & RiftArena plan cache (reused across tie-order solves). */
/** Units of work (see Work), fitted to measured times. */
const WORK_PER_HIT_STATE = 80;
const WORK_PER_ROLL = 250;
const WORK_PER_OPTION = 5;
/** How much longer an option takes when states are looked up one by one. */
const SPARSE_WORK = 50;

export class RiftTreeStore {
  readonly arena = new RiftArena();
  /** Whether anyone has Rift weapons. */
  readonly rift: boolean;
  private groups: FlatGroup[];
  private codecs: [SideCodec, SideCodec];
  private engines: [HitEngine, HitEngine];
  private sides: [Side, Side];
  private cannonRows: ((Int32Array | Map<number, number> | null)[] | null)[];
  private missileRows: ((Int32Array | Map<number, number> | null)[] | null)[];
  private bySig = new Map<string, Int32Array | Map<number, number>>();
  private rollCache = new Map<string, CompiledRollSet>();
  private oneHitGraphs: [(OneHitGraph | undefined)[], (OneHitGraph | undefined)[]] = [[], []];

  readonly work: Work | null;

  constructor(groups: FlatGroup[], codecs: [SideCodec, SideCodec], engines: [HitEngine, HitEngine], sides: [Side, Side], work: Work | null = null) {
    this.work = work;
    if (work) for (const e of engines) e.onHit = (states) => work.add(states * WORK_PER_HIT_STATE);
    this.groups = groups;
    this.codecs = codecs;
    this.engines = engines;
    this.sides = sides;
    this.rift = groups.some((g) => riftDice(g.profile) > 0);

    const makeRows = (kind: 'cannons' | 'missiles') =>
      groups.map((g) => {
        const hasW = kind === 'cannons' ? hasCannon(g.profile) : hasMissile(g.profile);
        if (!hasW) return null;
        const ec = codecs[1 - g.side];
        const d = g.profile[kind];
        const rDice = kind === 'cannons' ? riftDice(g.profile) : 0;
        const rows: (Int32Array | Map<number, number> | null)[] = new Array(g.count + 1);
        rows[0] = null;
        for (let alive = 1; alive <= g.count; alive++) {
          const sig = `${g.side}|${g.profile.computer}|${alive * d.yellow},${alive * d.orange},${alive * d.blue},${alive * d.red}|${alive * rDice}`;
          let row = this.bySig.get(sig);
          if (!row) {
            if (ec.hasFlatTables) {
              row = new Int32Array(ec.size).fill(-1);
              row[0] = 0;
            } else {
              row = new Map();
            }
            this.bySig.set(sig, row);
          }
          rows[alive] = row;
        }
        return rows;
      });
    this.cannonRows = makeRows('cannons');
    this.missileRows = makeRows('missiles');
  }

  private getRollSet(
    group: FlatGroup,
    kind: 'cannons' | 'missiles',
    alive: number,
    thresholds: number[],
  ): CompiledRollSet {
    const d = group.profile[kind];
    const rCount = kind === 'cannons' ? alive * riftDice(group.profile) : 0;
    const splitter = !!this.sides[group.side].antimatterSplitter;
    const key = `${group.side}|${group.profile.computer}|${alive * d.yellow},${alive * d.orange},${alive * d.blue},${alive * d.red}|${rCount}|${thresholds.join(',')}`;
    const cached = this.rollCache.get(key);
    if (cached) return cached;

    const topShield = thresholds[thresholds.length - 1];
    // Collect unique canonical hit types (clamping Rift ALWAYS to topShield so top-category regular hits merge!).
    const hitTypes: HitType[] = [];
    const htMap = new Map<number, number>();
    const addType = (damage: number, maxShield: number) => {
      const k = (damage << 16) | (maxShield + 32768);
      if (!htMap.has(k)) {
        htMap.set(k, hitTypes.length);
        hitTypes.push({ damage, maxShield, key: k });
      }
    };

    const activeColours: { col: (typeof DIE_COLOURS)[number]; n: number; dmg: number; mult: number }[] = [];
    for (const col of DIE_COLOURS) {
      const n = alive * d[col];
      if (n <= 0) continue;
      const split = col === 'red' && splitter;
      const dmg = split ? 1 : DIE_DAMAGE[col];
      const mult = split ? DIE_DAMAGE.red : 1;
      activeColours.push({ col, n, dmg, mult });
      for (let k = 0; k < thresholds.length; k++) addType(dmg, thresholds[k]);
    }
    if (rCount > 0) {
      addType(3, topShield);
      addType(2, topShield);
      addType(1, topShield);
    }

    hitTypes.sort((a, b) => b.damage - a.damage || a.maxShield - b.maxShield);
    htMap.clear();
    for (let i = 0; i < hitTypes.length; i++) htMap.set(hitTypes[i].key, i);
    const T = hitTypes.length;

    interface SourcePart {
      p: number;
      self: number;
      hc: Int32Array;
      tot: number;
    }
    const sources: SourcePart[][] = [];

    if (activeColours.length > 0) {
      const probs = categoryProbabilities(group.profile.computer, thresholds);
      for (const { n, dmg, mult } of activeColours) {
        const catToIdx = new Int32Array(thresholds.length);
        for (let k = 0; k < thresholds.length; k++) {
          catToIdx[k] = htMap.get((dmg << 16) | (thresholds[k] + 32768))!;
        }
        const comps = compositions(n, probs);
        const list: SourcePart[] = new Array(comps.length);
        for (let i = 0; i < comps.length; i++) {
          const { counts, p } = comps[i];
          const hc = new Int32Array(T);
          let tot = 0;
          for (let k = 0; k < thresholds.length; k++) {
            const cnt = counts[k + 1];
            if (cnt > 0) {
              const h = cnt * mult;
              hc[catToIdx[k]] += h;
              tot += h;
            }
          }
          list[i] = { p, self: 0, hc, tot };
        }
        sources.push(list);
      }
    }

    if (rCount > 0) {
      const idx1 = htMap.get((1 << 16) | (topShield + 32768))!;
      const idx2 = htMap.get((2 << 16) | (topShield + 32768))!;
      const idx3 = htMap.get((3 << 16) | (topShield + 32768))!;
      const comps = compositions(rCount, RIFT_FACE_PROBS);
      const list: SourcePart[] = new Array(comps.length);
      for (let i = 0; i < comps.length; i++) {
        const { counts, p } = comps[i];
        // RIFT_FACES: 0=(0,0), 1=(0,self1), 2=(1,0), 3=(2,0), 4=(3,self1)
        const hc = new Int32Array(T);
        const c1 = counts[2];
        const c2 = counts[3];
        const c3 = counts[4];
        hc[idx1] = c1;
        hc[idx2] = c2;
        hc[idx3] = c3;
        list[i] = { p, self: counts[1] + c3, hc, tot: c1 + c2 + c3 };
      }
      sources.push(list);
    }

    // Merge sources across identical (self, hitCounts).
    let acc = new Map<string, CompiledRoll>([
      ['0:', { p: 1, self: 0, hitCounts: new Int32Array(T), totalHits: 0 }],
    ]);
    for (const src of sources) {
      this.work?.add(acc.size * src.length * WORK_PER_ROLL);
      const next = new Map<string, CompiledRoll>();
      for (const a of acc.values()) {
        for (const b of src) {
          const self = a.self + b.self;
          const hc = new Int32Array(T);
          for (let t = 0; t < T; t++) hc[t] = a.hitCounts[t] + b.hc[t];
          const k = self + ':' + hc.join(',');
          const prev = next.get(k);
          const pp = a.p * b.p;
          if (prev) prev.p += pp;
          else next.set(k, { p: pp, self, hitCounts: hc, totalHits: a.totalHits + b.tot });
        }
      }
      acc = next;
    }

    const res: CompiledRollSet = { hitTypes, rolls: [...acc.values()] };
    this.rollCache.set(key, res);
    return res;
  }

  private buildPlan(g: number, kind: 'cannons' | 'missiles', alive: number, foeIdx: number): number {
    if (alive === 0 || foeIdx === 0) return 0;
    const group = this.groups[g];
    const ec = this.codecs[1 - group.side];
    const thresholds = ec.livingThresholds(foeIdx);
    if (thresholds.length === 0) return 0;

    const { hitTypes, rolls } = this.getRollSet(group, kind, alive, thresholds);
    this.work?.add(rolls.length * WORK_PER_ROLL);
    const engine = this.engines[group.side];
    const foeStride = ec.size;

    let pStay = 0;
    const forced = new Map<number, number>();
    // First group by Int32Array reference (almost all same-hit rolls share the exact same trie node!),
    // then merge identical array contents across different trie nodes.
    const cgByRef = new Map<Int32Array, Map<number, number>>();

    for (let i = 0; i < rolls.length; i++) {
      const { p, self, hitCounts, totalHits } = rolls[i];
      if (totalHits === 0) {
        if (self === 0) {
          pStay += p;
        } else {
          const fk = self * foeStride + foeIdx;
          forced.set(fk, (forced.get(fk) ?? 0) + p);
        }
        continue;
      }
      const res = engine.resolveHitCounts(foeIdx, hitTypes, hitCounts);
      if (res.length === 1) {
        const fk = self * foeStride + res[0];
        forced.set(fk, (forced.get(fk) ?? 0) + p);
      } else {
        let sp = cgByRef.get(res);
        if (!sp) {
          sp = new Map();
          cgByRef.set(res, sp);
        }
        sp.set(self, (sp.get(self) ?? 0) + p);
      }
    }

    const choiceGroups = new Map<string, { opts: Int32Array; selfProbs: Map<number, number> }>();
    for (const [opts, sp] of cgByRef) {
      const ck = opts.join(',');
      const cur = choiceGroups.get(ck);
      if (cur) {
        for (const [s, p] of sp) cur.selfProbs.set(s, (cur.selfProbs.get(s) ?? 0) + p);
      } else {
        choiceGroups.set(ck, { opts, selfProbs: sp });
      }
    }

    return this.arena.addPlan(pStay, forced, choiceGroups, foeStride);
  }

  /** Counts the work of evaluating plan `id` as often as given. */
  countPlan(id: number, times: number) {
    if (!this.work) return;
    const { fStart, fEnd, cgStart, cgEnd, cgFoeStart, cgFoeEnd, cgSpStart, cgSpEnd } = this.arena;
    let options = 1 + fEnd[id] - fStart[id];
    for (let c = cgStart[id]; c < cgEnd[id]; c++) options += (cgFoeEnd[c] - cgFoeStart[c]) * (cgSpEnd[c] - cgSpStart[c]);
    this.work.add(options * times * WORK_PER_OPTION);
  }

  ensureCannonGroup(g: number): (Int32Array | null)[] {
    const rows = this.cannonRows[g]!;
    const group = this.groups[g];
    const ec = this.codecs[1 - group.side];
    const out: (Int32Array | null)[] = new Array(group.count + 1);
    out[0] = null;
    for (let alive = 1; alive <= group.count; alive++) {
      const row = rows[alive] as Int32Array;
      for (let e = 1; e < ec.size; e++) {
        if (row[e] === -1) row[e] = this.buildPlan(g, 'cannons', alive, e);
      }
      out[alive] = row;
    }
    return out;
  }

  getPlanId(g: number, kind: 'cannons' | 'missiles', alive: number, foeIdx: number): number {
    if (alive === 0 || foeIdx === 0) return 0;
    const row = (kind === 'cannons' ? this.cannonRows : this.missileRows)[g]![alive]!;
    if (row instanceof Int32Array) {
      let id = row[foeIdx];
      if (id === -1) {
        id = this.buildPlan(g, kind, alive, foeIdx);
        row[foeIdx] = id;
      }
      return id;
    }
    let id = row.get(foeIdx);
    if (id === undefined) {
      id = this.buildPlan(g, kind, alive, foeIdx);
      row.set(foeIdx, id);
    }
    return id;
  }

  getOneHitGraph(enemySide: SideIdx, dmg: number): OneHitGraph {
    let g = this.oneHitGraphs[enemySide][dmg];
    if (!g) {
      g = buildOneHitGraph(this.codecs[enemySide], dmg);
      // Sort each state's 1-hit neighbors ascending so state 0 (all dead) and lowest-HP targets are checked first.
      const { nbrOff, nbrIdx } = g;
      for (let e = 1; e < nbrOff.length - 1; e++) {
        const s = nbrOff[e];
        const end = nbrOff[e + 1];
        if (end - s > 1) nbrIdx.subarray(s, end).sort();
      }
      this.oneHitGraphs[enemySide][dmg] = g;
    }
    return g;
  }
}

// ---------- Push-Based Multi-Damage 1-Hit Incremental DP Plan ----------

interface HitDag {
  numNodes: number;
  parent: Int32Array;
  stepDmg: Uint8Array;
  nodeHits: Uint16Array;
  keyToIdx: Map<number, number>;
}

interface WeightedTerms {
  termT: Int32Array;
  termP: Float64Array;
}

interface S0DmgGroup {
  dmg: number;
  /** Nodes sorted by `hits` ascending so `hits >= hpF` is a contiguous suffix [cut..len). */
  nodeT: Int32Array;
  parentT: Int32Array;
  hits: Uint16Array;
}

interface S0AlivePlan {
  groups: S0DmgGroup[];
  termT: Int32Array;
  termP: Float64Array;
}

interface PushBucket {
  termT: Int32Array;
  termP: Float64Array;
  targets: Int32Array;
}

interface RiftOneHitPlan {
  hasSelf: boolean;
  pStay: Float64Array;
  s0Dag: HitDag;
  s0Alive: (S0AlivePlan | null)[];
  posDag: HitDag | null;
  /** pushByOwn[own] = push buckets targeting dst > own when selfTable[dst, self] === own. */
  pushByOwn: (PushBucket[] | null)[] | null;
  /** Distinct damage values (1..4) used by s0Dag and posDag. */
  usedDamages: number[];
}

interface FoeOneHitPlan {
  dmg: number;
  maxHits: number;
  pStay: Float64Array;
  /** hitProb[al][h] = P(h hits | al) for 1 <= h <= al * hitsPerShip. */
  hitProb: (Float64Array | null)[];
  /** Foe states with al > 0 sorted by al descending so al * hitsPerShip > h is a prefix [0..lenByH[h]). */
  perm: Int32Array;
  permAl: Uint8Array;
  lenByH: Int32Array;
}

const packHitTuple = (c4: number, c3: number, c2: number, c1: number) =>
  c4 * 16_777_216 + c3 * 65_536 + c2 * 256 + c1;

function buildHitDag(tuples: [number, number, number, number][], groupByDmg = false): HitDag | null {
  const byKey = new Map<number, [number, number, number, number]>();
  byKey.set(0, [0, 0, 0, 0]);
  for (let i = 0; i < tuples.length; i++) {
    let [a4, a3, a2, a1] = tuples[i];
    if (a4 >= 256 || a3 >= 256 || a2 >= 256 || a1 >= 256) return null;
    while (a4 + a3 + a2 + a1 > 0) {
      const k = packHitTuple(a4, a3, a2, a1);
      if (byKey.has(k)) break;
      byKey.set(k, [a4, a3, a2, a1]);
      if (byKey.size > ONEHIT_MAX_NODES) return null;
      if (a4 > 0) a4--;
      else if (a3 > 0) a3--;
      else if (a2 > 0) a2--;
      else a1--;
    }
  }
  const dmgOf = (t: [number, number, number, number]) =>
    t[0] > 0 ? 4 : t[1] > 0 ? 3 : t[2] > 0 ? 2 : t[3] > 0 ? 1 : 0;
  const nodes = [...byKey.values()];
  if (groupByDmg) {
    // Grouping by stepDmg ascending, then total hits ascending, keeps every damage group
    // contiguous in memory AND remains a valid topological order (parent always has <= stepDmg and fewer hits).
    nodes.sort(
      (a, b) =>
        dmgOf(a) - dmgOf(b) ||
        a[0] + a[1] + a[2] + a[3] - (b[0] + b[1] + b[2] + b[3]) ||
        a[0] - b[0] ||
        a[1] - b[1] ||
        a[2] - b[2] ||
        a[3] - b[3],
    );
  } else {
    nodes.sort(
      (a, b) =>
        a[0] + a[1] + a[2] + a[3] - (b[0] + b[1] + b[2] + b[3]) ||
        a[0] - b[0] ||
        a[1] - b[1] ||
        a[2] - b[2] ||
        a[3] - b[3],
    );
  }
  const N = nodes.length;
  const keyToIdx = new Map<number, number>();
  for (let i = 0; i < N; i++) {
    const [c4, c3, c2, c1] = nodes[i];
    keyToIdx.set(packHitTuple(c4, c3, c2, c1), i);
  }
  const parent = new Int32Array(N);
  const stepDmg = new Uint8Array(N);
  const nodeHits = new Uint16Array(N);
  for (let i = 1; i < N; i++) {
    const [c4, c3, c2, c1] = nodes[i];
    nodeHits[i] = c4 + c3 + c2 + c1;
    if (c4 > 0) {
      stepDmg[i] = 4;
      parent[i] = keyToIdx.get(packHitTuple(c4 - 1, c3, c2, c1))!;
    } else if (c3 > 0) {
      stepDmg[i] = 3;
      parent[i] = keyToIdx.get(packHitTuple(0, c3 - 1, c2, c1))!;
    } else if (c2 > 0) {
      stepDmg[i] = 2;
      parent[i] = keyToIdx.get(packHitTuple(0, 0, c2 - 1, c1))!;
    } else {
      stepDmg[i] = 1;
      parent[i] = keyToIdx.get(packHitTuple(0, 0, 0, c1 - 1))!;
    }
  }
  return { numNodes: N, parent, stepDmg, nodeHits, keyToIdx };
}

/**
 * Whether every group has hit tables for `dmg`. Groups of one side can differ: Rift-armed ones also have a table
 * for the 1 damage their own misfires do.
 */
const canTakeHits = (codec: SideCodec, dmg: number) => codec.groups.every((g) => g.hitTargets[dmg]?.length > 0);

// ---------- Core Rift Solver ----------

class FastRiftSolver {
  /** Whether each side (`[0, 1]`) has a limit on damaged ships (limiting shots aimed at that side). */
  private limitedSide: [boolean, boolean];
  private groups: FlatGroup[];
  private codecs: [SideCodec, SideCodec];
  private selfTables: [SelfTable, SelfTable];
  private shared: RiftTreeStore;
  private sides: [Side, Side];
  private local: Int32Array;
  private missileOrder: number[];
  private engageOrder: number[];
  private engageSide: Int8Array;
  private engageLocal: Int32Array;
  private engageHasRift: Uint8Array;
  private nextIdx: Int32Array;
  private prevShooter: Int8Array;
  /** Layout major side (0 = s0*S1+s1, 1 = s1*S0+s0) for denseVal0/1[j]. Defaults to prevShooter[j]. */
  private layoutMajor: Int8Array;
  private S0: number;
  private S1: number;
  private useDense: boolean;
  private limit: number;
  private oddsOnly: boolean;
  private onProgress?: (states: number) => void;

  private denseVal0: Float64Array[] | null = null;
  private denseVal1: Float64Array[] | null = null;
  private sparseEngage = new Map<number | string, Float64Array>();
  private missileMemo = new Map<number | string, [number, number]>();
  private safeKey: boolean;
  states = 0;
  private nextProgress = 20000;

  constructor(
    battle: Battle,
    groups: FlatGroup[],
    codecs: [SideCodec, SideCodec],
    selfTables: [SelfTable, SelfTable],
    shared: RiftTreeStore,
    missileOrder: number[],
    engageOrder: number[],
    cannonGeneratesAll: boolean,
    limit: number,
    oddsOnly = false,
    onProgress?: (states: number) => void,
    limitedSide: [boolean, boolean] = [false, false],
  ) {
    this.limitedSide = limitedSide;
    this.groups = groups;
    this.codecs = codecs;
    this.selfTables = selfTables;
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
    this.engageHasRift = new Uint8Array(ne);
    this.nextIdx = new Int32Array(ne);
    this.prevShooter = new Int8Array(ne);
    for (let j = 0; j < ne; j++) {
      const g = engageOrder[j];
      this.engageSide[j] = groups[g].side;
      this.engageLocal[j] = this.local[g];
      this.engageHasRift[j] = riftDice(groups[g].profile) > 0 ? 1 : 0;
      this.nextIdx[j] = j + 1 === ne ? 0 : j + 1;
    }
    for (let j = 0; j < ne; j++) {
      this.prevShooter[j] = this.engageSide[(j - 1 + ne) % ne];
    }
    this.layoutMajor = Int8Array.from(this.prevShooter);
    this.S0 = codecs[0].size;
    this.S1 = codecs[1].size;
    this.limit = limit;
    this.oddsOnly = oddsOnly;
    this.onProgress = onProgress;

    const maxAct = Math.max(ne, missileOrder.length, 1);
    this.safeKey = this.S0 * this.S1 * (maxAct + 1) < Number.MAX_SAFE_INTEGER / 2;

    // Decide whether to run dense bottom-up engagement DP.
    let useDense = false;
    if (ne > 0 && cannonGeneratesAll && codecs[0].hasFlatTables && codecs[1].hasFlatTables) {
      const totalSlots = this.S0 * this.S1 * ne;
      if (totalSlots <= DENSE_MAX_SLOTS) {
        let noC0 = 0;
        let noC1 = 0;
        const hc0 = codecs[0].hasCannon;
        const hc1 = codecs[1].hasCannon;
        for (let s0 = 1; s0 < this.S0; s0++) if (hc0[s0] === 0) noC0++;
        for (let s1 = 1; s1 < this.S1; s1++) if (hc1[s1] === 0) noC1++;
        const nonStalemate = (this.S0 - 1) * (this.S1 - 1) - noC0 * noC1;
        if (nonStalemate <= limit) useDense = true;
      }
    }
    this.useDense = useDense;
  }

  solveEngagementOnly(): { val0: Float64Array[]; val1: Float64Array[]; prevShooter: Int8Array; states: number } | null {
    if (!this.useDense) return null;
    this.solveEngagementDense();
    return { val0: this.denseVal0!, val1: this.denseVal1!, prevShooter: this.layoutMajor, states: this.states };
  }

  run(): BattleResult {
    const fresh0 = this.codecs[0].fresh;
    const fresh1 = this.codecs[1].fresh;

    if (this.useDense) this.solveEngagementDense();

    const v =
      this.missileOrder.length > 0
        ? this.missileValue(fresh0, fresh1, 0)
        : this.engageValue(fresh0, fresh1, 0);

    const outcomes = this.oddsOnly
      ? []
      : this.useDense
        ? this.forwardDense(fresh0, fresh1)
        : this.forwardSparse(fresh0, fresh1);

    return {
      attackerWin: v[0],
      defenderWin: v[1],
      outcomes,
      states: this.states,
      firingOrder: this.engageOrder.map((g) => sideName(this.groups[g].side) + ': ' + this.groups[g].profile.label),
      order: {
        missiles: this.missileOrder.map((g) => ({ side: this.groups[g].side, index: this.groups[g].index })),
        cannons: this.engageOrder.map((g) => ({ side: this.groups[g].side, index: this.groups[g].index })),
      },
    };
  }

  private countState(delta: number) {
    this.states += delta;
    if (this.states > this.limit) throw new TooLargeError(this.limit);
    if (this.onProgress && this.states >= this.nextProgress) {
      this.onProgress(this.states);
      this.nextProgress = this.states + 20000;
    }
  }

  private stateKey(s0: number, s1: number): number | string {
    return this.safeKey ? s0 + this.S0 * s1 : `${s0}:${s1}`;
  }

  private missileKey(s0: number, s1: number, idx: number): number | string {
    return this.safeKey ? (s0 + this.S0 * s1) * this.missileOrder.length + idx : `${s0}:${s1}:${idx}`;
  }

  // ---------- Dense 2D-tiled bottom-up engagement DP (split V0/V1 SoA for 2x cache density) ----------

  private solveEngagementDense() {
    const ne = this.engageOrder.length;
    const S0 = this.S0;
    const S1 = this.S1;

    // Dynamically choose which side (if any) uses push-based multi-damage 1-hit incremental DP,
    // and whether opposing-side single-damage groups also qualify for compact 1-hit DP.
    // When a target side has a limit on damaged ships, multi-damage 1-hit DAGs are skipped for shots at that side
    // (fixed damage order could miss an interleaved kill), while single-damage 1-hit DP stays exact.
    const cand0 = this.buildSideOneHitPlans(0);
    const cand1 = this.buildSideOneHitPlans(1);
    let ohSide: SideIdx | -1 = -1;
    let ohPlans: (RiftOneHitPlan | null)[] | null = null;
    let foePlans: (FoeOneHitPlan | null)[] | null = null;
    if (cand1.score > cand0.score && cand1.score > 0) {
      ohSide = 1;
      ohPlans = cand1.plans;
      foePlans = this.buildFoeOneHitPlans(0);
    } else if (cand0.score > 0) {
      ohSide = 0;
      ohPlans = cand0.plans;
      foePlans = this.buildFoeOneHitPlans(1);
    }

    // Flip layoutMajor[nextIdx[j]] to ohSide for foeOH groups so layer h=1 reads VA/VB sequentially.
    const layoutMajor = this.layoutMajor;
    if (ohSide !== -1 && foePlans) {
      for (let j = 0; j < ne; j++) {
        if (foePlans[j]) layoutMajor[this.nextIdx[j]] = ohSide;
      }
    }

    const val0: Float64Array[] = new Array(ne);
    const val1: Float64Array[] = new Array(ne);
    for (let j = 0; j < ne; j++) {
      const a0 = new Float64Array(S0 * S1);
      const a1 = new Float64Array(S0 * S1);
      // Terminal (0, 0) = (0, 0) draw; (0, s1 > 0) = (0, 1) def wins; (s0 > 0, 0) = (1, 0) att wins.
      if (layoutMajor[j] === 0) {
        // Row-major (s0, s1): idx = s0 * S1 + s1
        a1.fill(1, 1, S1); // s0 = 0, s1 > 0 -> def wins
        for (let s0 = 1; s0 < S0; s0++) a0[s0 * S1] = 1; // s0 > 0, s1 = 0 -> att wins
      } else {
        // Col-major (s1, s0): idx = s1 * S0 + s0
        a0.fill(1, 1, S0); // s1 = 0, s0 > 0 -> att wins
        for (let s1 = 1; s1 < S1; s1++) a1[s1 * S0] = 1; // s0 = 0, s1 > 0 -> def wins
      }
      val0[j] = a0;
      val1[j] = a1;
    }
    this.denseVal0 = val0;
    this.denseVal1 = val1;

    if (ohSide !== -1 && ohPlans) {
      this.solveDensePush(val0, val1, ohSide, ohPlans, foePlans!);
    } else {
      this.solveDenseArenaOnly(val0, val1);
    }
  }

  private buildSideOneHitPlans(side: SideIdx): { plans: (RiftOneHitPlan | null)[]; score: number } {
    const ne = this.engageOrder.length;
    const plans: (RiftOneHitPlan | null)[] = new Array(ne).fill(null);
    if (this.sides[side].isNeutral) return { plans, score: 0 };
    if (this.selfTables[side].multi.length > 0) return { plans, score: 0 };

    const enemySide = (1 - side) as SideIdx;
    const enemyLimited = this.limitedSide[enemySide];
    const enemyCodec = this.codecs[enemySide];
    const ownCodec = this.codecs[side];
    if (enemyCodec.nGroups === 0 || ownCodec.nGroups === 0) return { plans, score: 0 };

    const S_own = ownCodec.size;
    const S_foe = enemyCodec.size;
    const splitter = !!this.sides[side].antimatterSplitter;
    const selfTable = this.selfTables[side];
    const selfS = selfTable.single;
    const selfStr = selfTable.stride;
    const aliveOwn = ownCodec.aliveAt;
    const ngOwn = ownCodec.nGroups;

    // First score candidate groups so if preAcc memory is tight we prioritize the heaviest Rift groups.
    const candidates: { j: number; hasSelf: boolean; weight: number; hf: number }[] = [];
    for (let j = 0; j < ne; j++) {
      if (this.engageSide[j] !== side) continue;
      const grp = this.groups[this.engageOrder[j]];
      const cannons = grp.profile.cannons;
      const rDice = riftDice(grp.profile);
      if (enemyLimited) {
        // Under a damaged-ship limit on the target, only single-damage groups are exact in 1-hit DP.
        if (rDice > 0) continue;
        let nCols = 0;
        for (const c of DIE_COLOURS) if (cannons[c] > 0) nCols++;
        if (nCols !== 1) continue;
      }
      let hf = 0;
      if (hasDice(cannons)) {
        const comp = grp.profile.computer;
        hf = Math.min(5, Math.max(1, 1 + comp - enemyCodec.shields[0]));
        let uniform = true;
        for (let k = 1; k < enemyCodec.nGroups; k++) {
          if (Math.min(5, Math.max(1, 1 + comp - enemyCodec.shields[k])) !== hf) {
            uniform = false;
            break;
          }
        }
        if (!uniform) continue;
      }
      const maxRegHits =
        grp.count *
        (cannons.yellow + cannons.orange + cannons.blue + cannons.red * (splitter ? DIE_DAMAGE.red : 1));
      const maxHits = maxRegHits + grp.count * rDice;
      if (maxHits === 0 || maxHits >= 256) continue;
      const hasSelf = rDice > 0;
      const weight = hasSelf ? maxHits * maxHits * 4 : maxHits * maxHits;
      candidates.push({ j, hasSelf, weight, hf });
    }
    if (candidates.length === 0) return { plans, score: 0 };

    // Sort heaviest first so preAcc budget goes to the biggest Rift groups.
    candidates.sort((a, b) => b.weight - a.weight);

    const perRiftDoubles = 2 * S_own * S_foe;
    let usedPreAccDoubles = 0;
    let totalScore = 0;

    // Exact pigeonhole hit-count bounds: across the enemy fleet, at most sum_g(count_g * floor(HP_g / d))
    // hits of damage d can ever strike a ship with >= d HP remaining; excess d-damage hits are identical to (d-1).
    let maxEnemyHP = 1;
    let maxU4 = 0;
    let maxU3 = 0;
    let maxU2 = 0;
    for (let k = 0; k < enemyCodec.nGroups; k++) {
      const fg = enemyCodec.groups[k];
      const hp = fg.profile.hull + 1;
      if (hp > maxEnemyHP) maxEnemyHP = hp;
      maxU4 += fg.count * Math.floor(hp / 4);
      maxU3 += fg.count * Math.floor(hp / 3);
      maxU2 += fg.count * Math.floor(hp / 2);
    }
    const clampDmg = (d: number) => (d > maxEnemyHP && canTakeHits(enemyCodec, maxEnemyHP) ? maxEnemyHP : d);
    // Turning a wasted part of a hit into a smaller hit also offers doing less damage than the dice did. That
    // is never chosen without Rift weapons, but it can be with them (see HitEngine's keepDominated).
    const mayShrink = (d: number) => !this.shared.rift && canTakeHits(enemyCodec, d - 1);
    const shrink4 = mayShrink(4);
    const shrink3 = mayShrink(3);
    const shrink2 = mayShrink(2);

    for (const { j, hasSelf, weight, hf } of candidates) {
      if (hasSelf && usedPreAccDoubles + perRiftDoubles > PREACC_MAX_DOUBLES) continue;

      const grp = this.groups[this.engageOrder[j]];
      const cannons = grp.profile.cannons;
      const rDice = riftDice(grp.profile);
      const count = grp.count;
      const pStay = new Float64Array(count + 1);
      pStay[0] = 1;

      const s0Tuples: [number, number, number, number][] = [];
      const posTuples: [number, number, number, number][] = [];
      const s0Raw: ({ p: number; c4: number; c3: number; c2: number; c1: number }[] | null)[] = new Array(count + 1).fill(null);
      const posRaw: (Map<number, { p: number; c4: number; c3: number; c2: number; c1: number }[]> | null)[] = new Array(
        count + 1,
      ).fill(null);
      const usedDmgSet = new Set<number>();

      interface DistEntry {
        p: number;
        self: number;
        c4: number;
        c3: number;
        c2: number;
        c1: number;
      }

      const rd1 = clampDmg(1);
      const rd2 = clampDmg(2);
      const rd3 = clampDmg(3);

      for (let alive = 1; alive <= count; alive++) {
        let dist = new Map<string, DistEntry>([['0:0,0,0,0', { p: 1, self: 0, c4: 0, c3: 0, c2: 0, c1: 0 }]]);

        for (const col of DIE_COLOURS) {
          const n = alive * cannons[col];
          if (n <= 0) continue;
          const probs = binomialHitProbs(n, hf);
          const split = col === 'red' && splitter;
          const dmg = clampDmg(split ? 1 : DIE_DAMAGE[col]);
          const mult = split ? DIE_DAMAGE.red : 1;
          usedDmgSet.add(dmg);
          const next = new Map<string, DistEntry>();
          for (const a of dist.values()) {
            for (let h = 0; h <= n; h++) {
              const ph = probs[h];
              if (ph === 0) continue;
              const dh = h * mult;
              const c4 = a.c4 + (dmg === 4 ? dh : 0);
              const c3 = a.c3 + (dmg === 3 ? dh : 0);
              const c2 = a.c2 + (dmg === 2 ? dh : 0);
              const c1 = a.c1 + (dmg === 1 ? dh : 0);
              const k = `${a.self}:${c4},${c3},${c2},${c1}`;
              const pp = a.p * ph;
              const ex = next.get(k);
              if (ex) ex.p += pp;
              else next.set(k, { p: pp, self: a.self, c4, c3, c2, c1 });
            }
          }
          dist = next;
        }

        const rCount = alive * rDice;
        if (rCount > 0) {
          usedDmgSet.add(rd1);
          usedDmgSet.add(rd2);
          usedDmgSet.add(rd3);
          const comps = compositions(rCount, RIFT_FACE_PROBS);
          const next = new Map<string, DistEntry>();
          for (const a of dist.values()) {
            for (let ci = 0; ci < comps.length; ci++) {
              const { counts, p: cp } = comps[ci];
              const rc1 = counts[2];
              const rc2 = counts[3];
              const rc3 = counts[4];
              const self = a.self + counts[1] + rc3;
              const c4 = a.c4;
              const c3 = a.c3 + (rd3 === 3 ? rc3 : 0);
              const c2 = a.c2 + (rd3 === 2 ? rc3 : 0) + (rd2 === 2 ? rc2 : 0);
              const c1 = a.c1 + (rd3 === 1 ? rc3 : 0) + (rd2 === 1 ? rc2 : 0) + rc1;
              const k = `${self}:${c4},${c3},${c2},${c1}`;
              const pp = a.p * cp;
              const ex = next.get(k);
              if (ex) ex.p += pp;
              else next.set(k, { p: pp, self, c4, c3, c2, c1 });
            }
          }
          dist = next;
        }

        // Apply exact pigeonhole clamping (c4 <= maxU4, c3 <= maxU3, c2 <= maxU2) and merge duplicates.
        const clampedDist = new Map<string, DistEntry>();
        for (const e of dist.values()) {
          let c4 = e.c4;
          let c3 = e.c3;
          let c2 = e.c2;
          let c1 = e.c1;
          if (c4 > maxU4 && shrink4) {
            c3 += c4 - maxU4;
            c4 = maxU4;
            usedDmgSet.add(3);
          }
          if (c3 > maxU3 && shrink3) {
            c2 += c3 - maxU3;
            c3 = maxU3;
            usedDmgSet.add(2);
          }
          if (c2 > maxU2 && shrink2) {
            c1 += c2 - maxU2;
            c2 = maxU2;
            usedDmgSet.add(1);
          }
          const k = `${e.self}:${c4},${c3},${c2},${c1}`;
          const ex = clampedDist.get(k);
          if (ex) ex.p += e.p;
          else clampedDist.set(k, { p: e.p, self: e.self, c4, c3, c2, c1 });
        }

        const s0List: { p: number; c4: number; c3: number; c2: number; c1: number }[] = [];
        const posBySelf = hasSelf ? new Map<number, { p: number; c4: number; c3: number; c2: number; c1: number }[]>() : null;
        for (const e of clampedDist.values()) {
          if (e.self === 0) {
            if (e.c4 + e.c3 + e.c2 + e.c1 === 0) {
              pStay[alive] += e.p;
            } else {
              s0List.push({ p: e.p, c4: e.c4, c3: e.c3, c2: e.c2, c1: e.c1 });
              s0Tuples.push([e.c4, e.c3, e.c2, e.c1]);
            }
          } else if (posBySelf) {
            let bucket = posBySelf.get(e.self);
            if (!bucket) {
              bucket = [];
              posBySelf.set(e.self, bucket);
            }
            bucket.push({ p: e.p, c4: e.c4, c3: e.c3, c2: e.c2, c1: e.c1 });
            posTuples.push([e.c4, e.c3, e.c2, e.c1]);
          }
        }
        s0Raw[alive] = s0List;
        posRaw[alive] = posBySelf;
      }

      const s0Dag = buildHitDag(s0Tuples, true);
      if (!s0Dag || (s0Dag.numNodes - 1) * S_foe > ONEHIT_MAX_SCRATCH) continue;
      let posDag: HitDag | null = null;
      if (hasSelf) {
        posDag = buildHitDag(posTuples, false);
        if (!posDag || posDag.numNodes * S_foe > ONEHIT_MAX_SCRATCH) continue;
      }

      const s0Alive: (S0AlivePlan | null)[] = new Array(count + 1).fill(null);
      for (let alive = 1; alive <= count; alive++) {
        const list = s0Raw[alive]!;
        const termT = new Int32Array(list.length);
        const termP = new Float64Array(list.length);
        const needSet = new Set<number>();
        for (let i = 0; i < list.length; i++) {
          const e = list[i];
          const t = s0Dag.keyToIdx.get(packHitTuple(e.c4, e.c3, e.c2, e.c1))!;
          termT[i] = t;
          termP[i] = e.p;
          let cur = t;
          while (cur > 0 && !needSet.has(cur)) {
            needSet.add(cur);
            cur = s0Dag.parent[cur];
          }
        }
        const needSorted = [...needSet].sort((a, b) => a - b);
        const byDmg = new Map<number, number[]>();
        for (let i = 0; i < needSorted.length; i++) {
          const t = needSorted[i];
          const d = s0Dag.stepDmg[t];
          let arr = byDmg.get(d);
          if (!arr) {
            arr = [];
            byDmg.set(d, arr);
          }
          arr.push(t);
        }
        const groups: S0DmgGroup[] = [];
        for (const [d, arr] of byDmg) {
          arr.sort((a, b) => s0Dag.nodeHits[a] - s0Dag.nodeHits[b] || a - b);
          const nLen = arr.length;
          const nodeT = new Int32Array(nLen);
          const parentT = new Int32Array(nLen);
          const hits = new Uint16Array(nLen);
          for (let i = 0; i < nLen; i++) {
            const t = arr[i];
            nodeT[i] = t;
            parentT[i] = s0Dag.parent[t];
            hits[i] = s0Dag.nodeHits[t];
          }
          groups.push({ dmg: d, nodeT, parentT, hits });
        }
        s0Alive[alive] = { groups, termT, termP };
      }

      let pushByOwn: (PushBucket[] | null)[] | null = null;
      if (hasSelf && posDag) {
        const posTerms: (Map<number, WeightedTerms> | null)[] = new Array(count + 1).fill(null);
        for (let alive = 1; alive <= count; alive++) {
          const bySelf = posRaw[alive]!;
          const m = new Map<number, WeightedTerms>();
          for (const [self, list] of bySelf) {
            const termT = new Int32Array(list.length);
            const termP = new Float64Array(list.length);
            for (let i = 0; i < list.length; i++) {
              const e = list[i];
              termT[i] = posDag.keyToIdx.get(packHitTuple(e.c4, e.c3, e.c2, e.c1))!;
              termP[i] = e.p;
            }
            m.set(self, { termT, termP });
          }
          posTerms[alive] = m;
        }

        // Group all (dst, self) transitions by own = selfTable[dst, self] (< dst strictly).
        const loc = this.engageLocal[j];
        const byOwnMap: (Map<number, { terms: WeightedTerms; targets: number[] }> | null)[] = new Array(S_own).fill(null);
        for (let dst = 1; dst < S_own; dst++) {
          const al = aliveOwn[dst * ngOwn + loc];
          if (al === 0) continue;
          const termsForAl = posTerms[al]!;
          const dstSelfOff = dst * selfStr;
          const maxS = al * rDice;
          for (let self = 1; self <= maxS; self++) {
            const terms = termsForAl.get(self);
            if (!terms) continue;
            const own = selfS[dstSelfOff + self];
            let om = byOwnMap[own];
            if (!om) {
              om = new Map();
              byOwnMap[own] = om;
            }
            const bKey = (al << 10) | self;
            let b = om.get(bKey);
            if (!b) {
              b = { terms, targets: [] };
              om.set(bKey, b);
            }
            b.targets.push(dst);
          }
        }

        pushByOwn = new Array(S_own).fill(null);
        for (let own = 0; own < S_own; own++) {
          const om = byOwnMap[own];
          if (!om) continue;
          const list: PushBucket[] = [];
          for (const { terms, targets } of om.values()) {
            list.push({ termT: terms.termT, termP: terms.termP, targets: Int32Array.from(targets) });
          }
          pushByOwn[own] = list;
        }
        usedPreAccDoubles += perRiftDoubles;
      }

      plans[j] = {
        hasSelf,
        pStay,
        s0Dag,
        s0Alive,
        posDag,
        pushByOwn,
        usedDamages: [...usedDmgSet],
      };
      totalScore += weight;
    }

    return { plans, score: totalScore };
  }

  /**
   * Builds compact prefix-sorted single-damage 1-hit DP plans for eligible non-Rift groups on `foeSide`.
   * Runs sequentially per `sOwn` row before the `sFoe` loop so `foeSide` evaluation becomes a single array read.
   */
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

    let maxOwnHP = 1;
    for (let k = 0; k < cOwn.nGroups; k++) {
      const hp = cOwn.groups[k].profile.hull + 1;
      if (hp > maxOwnHP) maxOwnHP = hp;
    }
    const clampDmg = (d: number) =>
      d > maxOwnHP && canTakeHits(cOwn, maxOwnHP) ? maxOwnHP : d;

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
      if (riftDice(grp.profile) > 0) continue;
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
      const dmg = clampDmg(split ? 1 : DIE_DAMAGE[col]);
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

      // Count how many foe states have each alive count (1..count) to build prefix-sorted `perm`.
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
      for (let h = 1; h < maxHits; h++) needDoubles += 2 * S_own * lenByH[h];
      if (usedDoubles + needDoubles > FOE_OH_MAX_DOUBLES) continue;
      usedDoubles += needDoubles;

      const len0 = lenByH[0];
      const perm = new Int32Array(len0);
      const permAl = new Uint8Array(len0);
      // Place higher `al` first so every `al * hitsPerShip > h` is a contiguous prefix [0..lenByH[h]).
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
   * Push-based multi-damage 1-hit incremental DP along `ohSide` (0 = attacker, 1 = defender),
   * paired with compact prefix-sorted 1-hit DP for eligible opposing-side single-damage groups.
   * Coordinates `(valA, valB)` are oriented so `ohSide` maximizes `A` (tie-break minimize `B`)
   * and `1 - ohSide` maximizes `B` (tie-break minimize `A`).
   */
  private solveDensePush(
    val0: Float64Array[],
    val1: Float64Array[],
    ohSide: SideIdx,
    ohPlans: (RiftOneHitPlan | null)[],
    foePlans: (FoeOneHitPlan | null)[],
  ) {
    const ne = this.engageOrder.length;
    const foeSide = (1 - ohSide) as SideIdx;
    const valA = ohSide === 0 ? val0 : val1;
    const valB = ohSide === 0 ? val1 : val0;
    // Stalemates and zero-progress cycles ALWAYS award victory to Defender (side 1).
    const staleA = ohSide === 0 ? 0 : 1;
    const staleB = ohSide === 0 ? 1 : 0;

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

    const selfOwnS = this.selfTables[ohSide].single;
    const selfOwnM = this.selfTables[ohSide].multi;
    const selfOwnStr = this.selfTables[ohSide].stride;
    const selfFoeS = this.selfTables[foeSide].single;
    const selfFoeM = this.selfTables[foeSide].multi;
    const selfFoeStr = this.selfTables[foeSide].stride;

    // Pre-build RiftArena plans ONLY for groups not using 1-hit DP on either side.
    const arenaRows: ((Int32Array | null)[] | null)[] = new Array(ne).fill(null);
    let maxFoeCount = 0;
    const ohOff: (Int32Array | null)[] = [null, null, null, null, null];
    const ohIdx: (Int32Array | null)[] = [null, null, null, null, null];
    const ownOhOff: (Int32Array | null)[] = [null, null, null, null, null];
    const ownOhIdx: (Int32Array | null)[] = [null, null, null, null, null];

    const s0BufA: (Float64Array | null)[] = new Array(ne).fill(null);
    const s0BufB: (Float64Array | null)[] = new Array(ne).fill(null);
    const s0Strides = new Int32Array(ne);
    const ohActiveIndices: number[] = [];
    const preAccA: (Float64Array | null)[] = new Array(ne).fill(null);
    const preAccB: (Float64Array | null)[] = new Array(ne).fill(null);
    const riftOHIndices: number[] = [];
    let maxPosNodes = 0;

    // Opposing-side compact single-damage 1-hit DP state.
    const foeOHIndices: number[] = [];
    const foeLayerA: (Float64Array[] | null)[] = new Array(ne).fill(null);
    const foeLayerB: (Float64Array[] | null)[] = new Array(ne).fill(null);
    const foeOutA: (Float64Array | null)[] = new Array(ne).fill(null);
    const foeOutB: (Float64Array | null)[] = new Array(ne).fill(null);

    for (let j = 0; j < ne; j++) {
      const g = this.engageOrder[j];
      const plan = ohPlans[j];
      const fPlan = foePlans[j];
      if (plan) {
        for (const dmg of plan.usedDamages) {
          if (!ohOff[dmg]) {
            const gr = this.shared.getOneHitGraph(foeSide, dmg);
            ohOff[dmg] = gr.nbrOff;
            ohIdx[dmg] = gr.nbrIdx;
          }
        }
        // Transposed sFoe-major layout: S_foe * numNodes so all DAG nodes for a state sit in 1-4 cache lines.
        const T = plan.s0Dag.numNodes;
        s0BufA[j] = new Float64Array(S_foe * T);
        s0BufB[j] = new Float64Array(S_foe * T);
        s0Strides[j] = T;
        ohActiveIndices.push(j);
        if (plan.hasSelf && plan.posDag) {
          preAccA[j] = new Float64Array(S_own * S_foe);
          preAccB[j] = new Float64Array(S_own * S_foe);
          riftOHIndices.push(j);
          if (plan.posDag.numNodes > maxPosNodes) maxPosNodes = plan.posDag.numNodes;
        }
      } else if (fPlan) {
        if (!ownOhOff[fPlan.dmg]) {
          const gr = this.shared.getOneHitGraph(ohSide, fPlan.dmg);
          ownOhOff[fPlan.dmg] = gr.nbrOff;
          ownOhIdx[fPlan.dmg] = gr.nbrIdx;
        }
        const H = fPlan.maxHits;
        const lA: Float64Array[] = new Array(H);
        const lB: Float64Array[] = new Array(H);
        for (let h = 1; h < H; h++) {
          const len = fPlan.lenByH[h];
          lA[h] = new Float64Array(S_own * len);
          const b = new Float64Array(S_own * len);
          // Boundary sOwn === 0 (ohSide all dead): foeSide wins (A = 0, B = 1).
          b.fill(1, 0, len);
          lB[h] = b;
        }
        foeLayerA[j] = lA;
        foeLayerB[j] = lB;
        foeOutA[j] = new Float64Array(S_foe);
        foeOutB[j] = new Float64Array(S_foe);
        foeOHIndices.push(j);
      } else {
        arenaRows[j] = this.shared.ensureCannonGroup(g);
        if (this.engageSide[j] === foeSide && this.groups[g].count > maxFoeCount) {
          maxFoeCount = this.groups[g].count;
        }
      }
    }

    // Charge work for any groups that fell back to RiftArena inside solveDensePush, plus 1-hit DP work per row below.
    const work = this.shared.work;
    if (work) {
      for (let j = 0; j < ne; j++) {
        const rows = arenaRows[j];
        if (!rows) continue;
        const own = this.codecs[this.engageSide[j]];
        const counts = new Array<number>(this.groups[this.engageOrder[j]].count + 1).fill(0);
        for (let s = 1; s < own.size; s++) counts[own.aliveIn(s, this.engageLocal[j])]++;
        rows.forEach((ids, alive) => ids?.forEach((id) => this.shared.countPlan(id, counts[alive])));
      }
    }
    let oneHitRowWork = 0;
    if (work) {
      for (const j of ohActiveIndices) oneHitRowWork += s0Strides[j] * S_foe * 2;
      for (const j of foeOHIndices) {
        const fp = foePlans[j]!;
        for (let h = 0; h < fp.maxHits; h++) oneHitRowWork += fp.lenByH[h] * 2;
      }
    }

    const arena = this.shared.arena;
    const arPStay = arena.pStay;
    const arFStart = arena.fStart;
    const arFEnd = arena.fEnd;
    const arFP = arena.forcedProb;
    const arFSelf = arena.forcedSelf;
    const arFFoe = arena.forcedFoe;
    const arCgStart = arena.cgStart;
    const arCgEnd = arena.cgEnd;
    const arCgFoeS = arena.cgFoeStart;
    const arCgFoeE = arena.cgFoeEnd;
    const arCgSpS = arena.cgSpStart;
    const arCgSpE = arena.cgSpEnd;
    const arSpSelf = arena.spSelf;
    const arSpProb = arena.spProb;
    const arCFoe = arena.choiceFoe;

    const engageSide = this.engageSide;
    const engageLocal = this.engageLocal;
    const engageHasRift = this.engageHasRift;
    const nextIdx = this.nextIdx;
    const layoutMajor = this.layoutMajor;
    const onProgress = this.onProgress;

    const aaA = new Float64Array(ne);
    const aaB = new Float64Array(ne);
    const bb = new Float64Array(ne);
    const rowAl = new Int32Array(ne);
    const ownArenaRow: (Int32Array | null)[] = new Array(ne).fill(null);
    const foeStride = maxFoeCount + 1;
    const foePlanIds = new Int32Array(ne * foeStride);
    const foeTmpA = foeOHIndices.length > 0 ? new Float64Array(S_foe) : null;
    const foeTmpB = foeOHIndices.length > 0 ? new Float64Array(S_foe) : null;

    // Precompute total remaining HP per foe state and own state for guaranteed-kill short-circuits.
    const hpFoe = new Int32Array(S_foe);
    const foeRanks = cFoe.ranks;
    const foeGroups = cFoe.groups;
    for (let e = 1; e < S_foe; e++) {
      let hp = 0;
      const rBase = e * ngFoe;
      for (let g = 0; g < ngFoe; g++) {
        const r = foeRanks[rBase + g];
        if (r === 0) continue;
        const fg = foeGroups[g];
        hp += fg.rankAlive[r] * (fg.profile.hull + 1) - fg.rankDmgSum[r];
      }
      hpFoe[e] = hp;
    }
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

    // Shared Phase-B push buffers (reused across all Rift 1-hit groups and own rows).
    const pushGA = maxPosNodes > 0 ? new Float64Array(maxPosNodes * S_foe) : null;
    const pushGB = maxPosNodes > 0 ? new Float64Array(maxPosNodes * S_foe) : null;
    const pushDA = maxPosNodes > 0 ? new Float64Array(S_foe) : null;
    const pushDB = maxPosNodes > 0 ? new Float64Array(S_foe) : null;
    const needStamp = maxPosNodes > 0 ? new Int32Array(maxPosNodes) : null;
    let curStamp = 0;

    // Phase B helper: once row `own` is finalized, push all `self > 0` contributions into `preAcc[dst]` for `dst > own`.
    const pushFromOwn = (own: number) => {
      if (riftOHIndices.length === 0) return;
      const gA = pushGA!;
      const gB = pushGB!;
      const dA = pushDA!;
      const dB = pushDB!;
      const nStamp = needStamp!;
      const vBase = own * S_foe;

      for (let ri = 0; ri < riftOHIndices.length; ri++) {
        const j = riftOHIndices[ri];
        const plan = ohPlans[j]!;
        const buckets = plan.pushByOwn![own];
        if (!buckets) continue;

        const posDag = plan.posDag!;
        const parent = posDag.parent;
        const stepDmg = posDag.stepDmg;
        const nodeHits = posDag.nodeHits;

        // Mark only the DAG nodes actually needed by buckets at this `own` row.
        let st = ++curStamp;
        if (st === 0x7fffffff) {
          nStamp.fill(0);
          st = curStamp = 1;
        }
        let maxT = 0;
        for (let bi = 0; bi < buckets.length; bi++) {
          const termT = buckets[bi].termT;
          for (let ti = 0; ti < termT.length; ti++) {
            let cur = termT[ti];
            if (cur > maxT) maxT = cur;
            while (cur > 0 && nStamp[cur] !== st) {
              nStamp[cur] = st;
              cur = parent[cur];
            }
          }
        }

        const nj = nextIdx[j];
        const VA = valA[nj];
        const VB = valB[nj];

        if (own === 0) {
          // Special fast path when own === 0: VA is identically 0; minimize VB (0 = draw beats 1 = loss).
          gB[0] = 0;
          for (let e = 1; e < S_foe; e++) gB[e] = VB[vBase + e];
          for (let t = 1; t <= maxT; t++) {
            if (nStamp[t] !== st) continue;
            const pOff = parent[t] * S_foe;
            const tOff = t * S_foe;
            const nHits = nodeHits[t];
            const dmg = stepDmg[t];
            const gOff = ohOff[dmg]!;
            const gIdx = ohIdx[dmg]!;
            gB[tOff] = 0;
            for (let e = 1; e < S_foe; e++) {
              if (hpFoe[e] <= nHits) {
                gB[tOff + e] = 0;
                continue;
              }
              let k = gOff[e];
              const kEnd = gOff[e + 1];
              let bestB = gB[pOff + gIdx[k]];
              if (bestB > 0) {
                for (k++; k < kEnd; k++) {
                  const vb = gB[pOff + gIdx[k]];
                  if (vb < bestB) {
                    bestB = vb;
                    if (bestB === 0) break;
                  }
                }
              }
              gB[tOff + e] = bestB;
            }
          }
          const pB = preAccB[j]!;
          for (let bi = 0; bi < buckets.length; bi++) {
            const { termT, termP, targets } = buckets[bi];
            const tLen = termT.length;
            const p0 = termP[0];
            const gOff0 = termT[0] * S_foe;
            for (let e = 1; e < S_foe; e++) dB[e] = p0 * gB[gOff0 + e];
            for (let ti = 1; ti < tLen; ti++) {
              const p = termP[ti];
              const gOff = termT[ti] * S_foe;
              for (let e = 1; e < S_foe; e++) dB[e] += p * gB[gOff + e];
            }
            for (let di = 0; di < targets.length; di++) {
              const dstOff = targets[di] * S_foe;
              for (let e = 1; e < S_foe; e++) pB[dstOff + e] += dB[e];
            }
          }
          continue;
        }

        // Layer 0: finalized values for (own > 0, e = 0..S_foe-1).
        for (let e = 0; e < S_foe; e++) {
          gA[e] = VA[vBase + e];
          gB[e] = VB[vBase + e];
        }

        // Compute needed layers t = 1..maxT in topological order.
        if (work) {
          let activeNodes = 0;
          for (let t = 1; t <= maxT; t++) if (nStamp[t] === st) activeNodes++;
          work.add(activeNodes * S_foe * 2);
        }
        for (let t = 1; t <= maxT; t++) {
          if (nStamp[t] !== st) continue;
          const pOff = parent[t] * S_foe;
          const tOff = t * S_foe;
          const nHits = nodeHits[t];
          const dmg = stepDmg[t];
          const gOff = ohOff[dmg]!;
          const gIdx = ohIdx[dmg]!;
          gA[tOff] = 1;
          gB[tOff] = 0;
          for (let e = 1; e < S_foe; e++) {
            if (hpFoe[e] <= nHits) {
              gA[tOff + e] = 1;
              gB[tOff + e] = 0;
              continue;
            }
            let k = gOff[e];
            const kEnd = gOff[e + 1];
            let idx = pOff + gIdx[k];
            let bestA = gA[idx];
            let bestB = gB[idx];
            if (bestA < 1 || bestB > 0) {
              let bALim = bestA - 1e-15;
              let bAHi = bestA + 1e-15;
              let bBLo = bestB - 1e-15;
              for (k++; k < kEnd; k++) {
                idx = pOff + gIdx[k];
                const va = gA[idx];
                if (va >= bALim) {
                  const vb = gB[idx];
                  if (va > bAHi || vb < bBLo) {
                    bestA = va;
                    bestB = vb;
                    if (bestA === 1 && bestB === 0) break;
                    bALim = va - 1e-15;
                    bAHi = va + 1e-15;
                    bBLo = vb - 1e-15;
                  }
                }
              }
            }
            gA[tOff + e] = bestA;
            gB[tOff + e] = bestB;
          }
        }

        // Accumulate weighted sums into L1-resident dA/dB first, then scatter ONCE per target dst > own.
        const pA = preAccA[j]!;
        const pB = preAccB[j]!;
        for (let bi = 0; bi < buckets.length; bi++) {
          const { termT, termP, targets } = buckets[bi];
          const tLen = termT.length;
          if (tLen === 1 && targets.length === 1) {
            const p0 = termP[0];
            const gOff0 = termT[0] * S_foe;
            const dstOff = targets[0] * S_foe;
            for (let e = 1; e < S_foe; e++) {
              pA[dstOff + e] += p0 * gA[gOff0 + e];
              pB[dstOff + e] += p0 * gB[gOff0 + e];
            }
          } else {
            const p0 = termP[0];
            const gOff0 = termT[0] * S_foe;
            for (let e = 1; e < S_foe; e++) {
              dA[e] = p0 * gA[gOff0 + e];
              dB[e] = p0 * gB[gOff0 + e];
            }
            for (let ti = 1; ti < tLen; ti++) {
              const p = termP[ti];
              const gOff = termT[ti] * S_foe;
              for (let e = 1; e < S_foe; e++) {
                dA[e] += p * gA[gOff + e];
                dB[e] += p * gB[gOff + e];
              }
            }
            for (let di = 0; di < targets.length; di++) {
              const dstOff = targets[di] * S_foe;
              for (let e = 1; e < S_foe; e++) {
                pA[dstOff + e] += dA[e];
                pB[dstOff + e] += dB[e];
              }
            }
          }
        }
      }
    };

    // Push self-destruction outcomes from own = 0 before row 1 starts.
    pushFromOwn(0);

    for (let sOwn = 1; sOwn < S_own; sOwn++) {
      if (work && oneHitRowWork > 0) work.add(oneHitRowWork);
      const hcOwn = hasCOwn[sOwn];
      const ownBase = sOwn * S_foe;
      const ownSelfOff = sOwn * selfOwnStr;
      const aBaseOwn = sOwn * ngOwn;
      let rowSolved = 0;

      // Row setup: cache alive counts, initialize s0Buf boundary e = 0, preload foe plan IDs for fixed sOwn.
      for (let j = 0; j < ne; j++) {
        if (engageSide[j] === ohSide) {
          const al = aliveOwn[aBaseOwn + engageLocal[j]];
          rowAl[j] = al;
          const plan = ohPlans[j];
          if (plan) {
            if (al > 0) {
              const sbA = s0BufA[j]!;
              const sbB = s0BufB[j]!;
              const T = s0Strides[j];
              sbA.fill(1, 0, T);
              sbB.fill(0, 0, T);
            }
          } else {
            ownArenaRow[j] = al > 0 ? arenaRows[j]![al] : null;
          }
        } else if (!foePlans[j]) {
          const rows = arenaRows[j]!;
          const cnt = this.groups[this.engageOrder[j]].count;
          const fOff = j * foeStride;
          foePlanIds[fOff] = 0;
          for (let a = 1; a <= cnt; a++) foePlanIds[fOff + a] = rows[a]![sOwn];
        }
      }

      // Compute all foeOH single-damage 1-hit groups sequentially for the entire row `sOwn` before the `sFoe` loop.
      if (foeOHIndices.length > 0) {
        const tmpA = foeTmpA!;
        const tmpB = foeTmpB!;
        const hpO = hpOwn[sOwn];
        for (let fi = 0; fi < foeOHIndices.length; fi++) {
          const j = foeOHIndices[fi];
          const fPlan = foePlans[j]!;
          const outA = foeOutA[j]!;
          const outB = foeOutB[j]!;
          outA.fill(0);
          outB.fill(0);

          const gOff = ownOhOff[fPlan.dmg]!;
          const gIdx = ownOhIdx[fPlan.dmg]!;
          const kStart = gOff[sOwn];
          const kEnd = gOff[sOwn + 1];
          const perm = fPlan.perm;
          const permAl = fPlan.permAl;
          const hitProb = fPlan.hitProb;
          const lenByH = fPlan.lenByH;
          const lA = foeLayerA[j]!;
          const lB = foeLayerB[j]!;
          const H = fPlan.maxHits;

          // Layer h = 1 (reads VA[nj], VB[nj] sequentially at nb * S_foe + e).
          const len0 = lenByH[0];
          const len1 = lenByH[1];
          if (hpO <= 1) {
            for (let ci = 0; ci < len0; ci++) {
              const p = hitProb[permAl[ci]]![1];
              if (p > 0) outB[perm[ci]] += p;
            }
            if (len1 > 0) lB[1].fill(1, sOwn * len1, sOwn * len1 + len1);
          } else {
            const nj = nextIdx[j];
            const VA = valA[nj];
            const VB = valB[nj];
            const off0 = gIdx[kStart] * S_foe;
            for (let e = 1; e < S_foe; e++) {
              tmpA[e] = VA[off0 + e];
              tmpB[e] = VB[off0 + e];
            }
            for (let k = kStart + 1; k < kEnd; k++) {
              const off = gIdx[k] * S_foe;
              for (let e = 1; e < S_foe; e++) {
                const vb = VB[off + e];
                const curB = tmpB[e];
                if (vb >= curB - 1e-15) {
                  const va = VA[off + e];
                  if (vb > curB + 1e-15 || va < tmpA[e] - 1e-15) {
                    tmpB[e] = vb;
                    tmpA[e] = va;
                  }
                }
              }
            }
            for (let ci = 0; ci < len0; ci++) {
              const p = hitProb[permAl[ci]]![1];
              if (p > 0) {
                const e = perm[ci];
                outA[e] += p * tmpA[e];
                outB[e] += p * tmpB[e];
              }
            }
            if (len1 > 0) {
              const dstOff = sOwn * len1;
              const lA1 = lA[1];
              const lB1 = lB[1];
              for (let ci = 0; ci < len1; ci++) {
                const e = perm[ci];
                lA1[dstOff + ci] = tmpA[e];
                lB1[dstOff + ci] = tmpB[e];
              }
            }
          }

          // Layers h = 2 .. H (unit-stride prefix max on compact perm order).
          for (let h = 2; h <= H; h++) {
            const lenEval = lenByH[h - 1];
            const lenStore = lenByH[h];
            if (hpO <= h) {
              for (let ci = 0; ci < lenEval; ci++) {
                const p = hitProb[permAl[ci]]![h];
                if (p > 0) outB[perm[ci]] += p;
              }
              if (lenStore > 0) lB[h].fill(1, sOwn * lenStore, sOwn * lenStore + lenStore);
              continue;
            }
            const prevA = lA[h - 1];
            const prevB = lB[h - 1];
            const off0 = gIdx[kStart] * lenEval;
            for (let ci = 0; ci < lenEval; ci++) {
              tmpA[ci] = prevA[off0 + ci];
              tmpB[ci] = prevB[off0 + ci];
            }
            for (let k = kStart + 1; k < kEnd; k++) {
              const off = gIdx[k] * lenEval;
              for (let ci = 0; ci < lenEval; ci++) {
                const vb = prevB[off + ci];
                const curB = tmpB[ci];
                if (vb >= curB - 1e-15) {
                  const va = prevA[off + ci];
                  if (vb > curB + 1e-15 || va < tmpA[ci] - 1e-15) {
                    tmpB[ci] = vb;
                    tmpA[ci] = va;
                  }
                }
              }
            }
            for (let ci = 0; ci < lenEval; ci++) {
              const p = hitProb[permAl[ci]]![h];
              if (p > 0) {
                const e = perm[ci];
                outA[e] += p * tmpA[ci];
                outB[e] += p * tmpB[ci];
              }
            }
            if (lenStore > 0) {
              const dstOff = sOwn * lenStore;
              const lAh = lA[h];
              const lBh = lB[h];
              for (let ci = 0; ci < lenStore; ci++) {
                lAh[dstOff + ci] = tmpA[ci];
                lBh[dstOff + ci] = tmpB[ci];
              }
            }
          }
        }
      }

      for (let sFoe = 1; sFoe < S_foe; sFoe++) {
        const foeBase = sFoe * S_own;
        if ((hcOwn | hasCFoe[sFoe]) === 0) {
          const idxOwn = ownBase + sFoe;
          const idxFoe = foeBase + sOwn;
          for (let j = 0; j < ne; j++) {
            const idx = layoutMajor[j] === ohSide ? idxOwn : idxFoe;
            valA[j][idx] = staleA;
            valB[j][idx] = staleB;
          }
          continue;
        }

        const hpF = hpFoe[sFoe];
        const aBaseFoe = sFoe * ngFoe;
        const foeSelfOff = sFoe * selfFoeStr;
        let aANext = 0;
        let aBNext = 0;
        let bNext = 1;

        for (let j = ne - 1; j >= 0; j--) {
          const nj = nextIdx[j];
          const VA = valA[nj];
          const VB = valB[nj];

          if (engageSide[j] === ohSide) {
            const plan = ohPlans[j];
            if (plan) {
              const al = rowAl[j];
              if (al === 0) {
                aaA[j] = aANext;
                aaB[j] = aBNext;
                bb[j] = bNext;
                continue;
              }
              const pA = preAccA[j];
              let aA = pA ? pA[ownBase + sFoe] : 0;
              let aB = pA ? preAccB[j]![ownBase + sFoe] : 0;

              const sbA = s0BufA[j]!;
              const sbB = s0BufB[j]!;
              const T = s0Strides[j];
              const sbBase = sFoe * T;
              const s0Al = plan.s0Alive[al]!;
              const dmgGroups = s0Al.groups;

              // All nodes at sFoe only read nb < sFoe (already finalized), so group by damage and
              // put neighbor `k` on the outside to compute gIdx[k] * T ONCE per neighbor instead of per node.
              for (let gi = 0; gi < dmgGroups.length; gi++) {
                const dg = dmgGroups[gi];
                const nodeTArr = dg.nodeT;
                const parentTArr = dg.parentT;
                const hitsArr = dg.hits;
                const gLen = nodeTArr.length;
                let cut = gLen;
                while (cut > 0 && hitsArr[cut - 1] >= hpF) {
                  cut--;
                  const dstIdx = sbBase + nodeTArr[cut];
                  sbA[dstIdx] = 1;
                  sbB[dstIdx] = 0;
                }
                if (cut === 0) continue;

                const gOff = ohOff[dg.dmg]!;
                const gIdx = ohIdx[dg.dmg]!;
                const kStart = gOff[sFoe];
                const kEnd = gOff[sFoe + 1];
                const src0 = gIdx[kStart] * T;
                for (let ni = 0; ni < cut; ni++) {
                  const sIdx = src0 + parentTArr[ni];
                  const dIdx = sbBase + nodeTArr[ni];
                  sbA[dIdx] = sbA[sIdx];
                  sbB[dIdx] = sbB[sIdx];
                }
                for (let k = kStart + 1; k < kEnd; k++) {
                  const srcBase = gIdx[k] * T;
                  for (let ni = 0; ni < cut; ni++) {
                    const dIdx = sbBase + nodeTArr[ni];
                    const curA = sbA[dIdx];
                    const sIdx = srcBase + parentTArr[ni];
                    const va = sbA[sIdx];
                    if (va >= curA - 1e-15) {
                      const vb = sbB[sIdx];
                      if (va > curA + 1e-15 || vb < sbB[dIdx] - 1e-15) {
                        sbA[dIdx] = va;
                        sbB[dIdx] = vb;
                      }
                    }
                  }
                }
              }

              const termT = s0Al.termT;
              const termP = s0Al.termP;
              for (let ti = 0; ti < termT.length; ti++) {
                const idx = sbBase + termT[ti];
                const p = termP[ti];
                aA += p * sbA[idx];
                aB += p * sbB[idx];
              }

              const pStay = plan.pStay[al];
              aANext = aA + pStay * aANext;
              aBNext = aB + pStay * aBNext;
              bNext = pStay * bNext;
              aaA[j] = aANext;
              aaB[j] = aBNext;
              bb[j] = bNext;
            } else {
              // Arena fallback for a non-eligible ohSide group.
              const row = ownArenaRow[j];
              if (!row) {
                aaA[j] = aANext;
                aaB[j] = aBNext;
                bb[j] = bNext;
                continue;
              }
              const id = row[sFoe];
              let aA = 0;
              let aB = 0;

              if (engageHasRift[j] === 0) {
                for (let fi = arFStart[id], feEnd = arFEnd[id]; fi < feEnd; fi++) {
                  const p = arFP[fi];
                  const idx = ownBase + arFFoe[fi];
                  aA += p * VA[idx];
                  aB += p * VB[idx];
                }
                for (let cg = arCgStart[id], cgEnd = arCgEnd[id]; cg < cgEnd; cg++) {
                  let k = arCgFoeS[cg];
                  const end = arCgFoeE[cg];
                  let idx = ownBase + arCFoe[k];
                  let bestA = VA[idx];
                  let bestB = VB[idx];
                  let bALim = bestA - 1e-15;
                  let bAHi = bestA + 1e-15;
                  let bBLo = bestB - 1e-15;
                  for (k++; k < end; k++) {
                    idx = ownBase + arCFoe[k];
                    const va = VA[idx];
                    if (va >= bALim) {
                      const vb = VB[idx];
                      if (va > bAHi || vb < bBLo) {
                        bestA = va;
                        bestB = vb;
                        bALim = va - 1e-15;
                        bAHi = va + 1e-15;
                        bBLo = vb - 1e-15;
                      }
                    }
                  }
                  const p = arSpProb[arCgSpS[cg]];
                  aA += p * bestA;
                  aB += p * bestB;
                }
              } else {
                for (let fi = arFStart[id], feEnd = arFEnd[id]; fi < feEnd; fi++) {
                  const p = arFP[fi];
                  const self = arFSelf[fi];
                  const foe = arFFoe[fi];
                  const enc = self === 0 ? sOwn : selfOwnS[ownSelfOff + self];
                  if (enc >= 0) {
                    const idx = enc * S_foe + foe;
                    aA += p * VA[idx];
                    aB += p * VB[idx];
                  } else {
                    const owns = selfOwnM[-enc - 1];
                    let idx = owns[0] * S_foe + foe;
                    let bestA = VA[idx];
                    let bestB = VB[idx];
                    for (let oi = 1; oi < owns.length; oi++) {
                      idx = owns[oi] * S_foe + foe;
                      const va = VA[idx];
                      if (va >= bestA - 1e-15) {
                        const vb = VB[idx];
                        if (va > bestA + 1e-15 || vb < bestB - 1e-15) {
                          bestA = va;
                          bestB = vb;
                        }
                      }
                    }
                    aA += p * bestA;
                    aB += p * bestB;
                  }
                }
                for (let cg = arCgStart[id], cgEnd = arCgEnd[id]; cg < cgEnd; cg++) {
                  const kStart = arCgFoeS[cg];
                  const kEnd = arCgFoeE[cg];
                  let prevEnc = -2147483648;
                  let bestA = 0;
                  let bestB = 0;
                  for (let sp = arCgSpS[cg], spEnd = arCgSpE[cg]; sp < spEnd; sp++) {
                    const self = arSpSelf[sp];
                    const enc = self === 0 ? sOwn : selfOwnS[ownSelfOff + self];
                    if (enc !== prevEnc) {
                      prevEnc = enc;
                      if (enc >= 0) {
                        const rowBase = enc * S_foe;
                        let idx = rowBase + arCFoe[kStart];
                        bestA = VA[idx];
                        bestB = VB[idx];
                        let bALim = bestA - 1e-15;
                        let bAHi = bestA + 1e-15;
                        let bBLo = bestB - 1e-15;
                        for (let k = kStart + 1; k < kEnd; k++) {
                          idx = rowBase + arCFoe[k];
                          const va = VA[idx];
                          if (va >= bALim) {
                            const vb = VB[idx];
                            if (va > bAHi || vb < bBLo) {
                              bestA = va;
                              bestB = vb;
                              bALim = va - 1e-15;
                              bAHi = va + 1e-15;
                              bBLo = vb - 1e-15;
                            }
                          }
                        }
                      } else {
                        bestA = -1;
                        bestB = 2;
                        const owns = selfOwnM[-enc - 1];
                        for (let oi = 0; oi < owns.length; oi++) {
                          const rowBase = owns[oi] * S_foe;
                          for (let k = kStart; k < kEnd; k++) {
                            const idx = rowBase + arCFoe[k];
                            const va = VA[idx];
                            if (va >= bestA - 1e-15) {
                              const vb = VB[idx];
                              if (va > bestA + 1e-15 || vb < bestB - 1e-15) {
                                bestA = va;
                                bestB = vb;
                              }
                            }
                          }
                        }
                      }
                    }
                    const p = arSpProb[sp];
                    aA += p * bestA;
                    aB += p * bestB;
                  }
                }
              }

              const pStay = arPStay[id];
              aANext = aA + pStay * aANext;
              aBNext = aB + pStay * aBNext;
              bNext = pStay * bNext;
              aaA[j] = aANext;
              aaB[j] = aBNext;
              bb[j] = bNext;
            }
          } else {
            // Opposing side (`foeSide`): maximizes B, tie-breaks minimizing A.
            const al = aliveFoe[aBaseFoe + engageLocal[j]];
            if (al === 0) {
              aaA[j] = aANext;
              aaB[j] = aBNext;
              bb[j] = bNext;
              continue;
            }
            const fPlan = foePlans[j];
            if (fPlan) {
              const pStay = fPlan.pStay[al];
              aANext = foeOutA[j]![sFoe] + pStay * aANext;
              aBNext = foeOutB[j]![sFoe] + pStay * aBNext;
              bNext = pStay * bNext;
              aaA[j] = aANext;
              aaB[j] = aBNext;
              bb[j] = bNext;
              continue;
            }
            const id = foePlanIds[j * foeStride + al];
            let aA = 0;
            let aB = 0;

            if (engageHasRift[j] === 0) {
              for (let fi = arFStart[id], feEnd = arFEnd[id]; fi < feEnd; fi++) {
                const p = arFP[fi];
                const idx = foeBase + arFFoe[fi];
                aA += p * VA[idx];
                aB += p * VB[idx];
              }
              for (let cg = arCgStart[id], cgEnd = arCgEnd[id]; cg < cgEnd; cg++) {
                let k = arCgFoeS[cg];
                const end = arCgFoeE[cg];
                let idx = foeBase + arCFoe[k];
                let bestA = VA[idx];
                let bestB = VB[idx];
                if (bestB < 1 || bestA > 0) {
                  let bBLim = bestB - 1e-15;
                  let bBHi = bestB + 1e-15;
                  let bALo = bestA - 1e-15;
                  for (k++; k < end; k++) {
                    idx = foeBase + arCFoe[k];
                    const vb = VB[idx];
                    if (vb >= bBLim) {
                      const va = VA[idx];
                      if (vb > bBHi || va < bALo) {
                        bestA = va;
                        bestB = vb;
                        if (bestB === 1 && bestA === 0) break;
                        bBLim = vb - 1e-15;
                        bBHi = vb + 1e-15;
                        bALo = va - 1e-15;
                      }
                    }
                  }
                }
                const p = arSpProb[arCgSpS[cg]];
                aA += p * bestA;
                aB += p * bestB;
              }
            } else {
              for (let fi = arFStart[id], feEnd = arFEnd[id]; fi < feEnd; fi++) {
                const p = arFP[fi];
                const self = arFSelf[fi];
                const foe = arFFoe[fi];
                const enc = self === 0 ? sFoe : selfFoeS[foeSelfOff + self];
                if (enc >= 0) {
                  const idx = enc * S_own + foe;
                  aA += p * VA[idx];
                  aB += p * VB[idx];
                } else {
                  const owns = selfFoeM[-enc - 1];
                  let idx = owns[0] * S_own + foe;
                  let bestA = VA[idx];
                  let bestB = VB[idx];
                  for (let oi = 1; oi < owns.length; oi++) {
                    idx = owns[oi] * S_own + foe;
                    const vb = VB[idx];
                    if (vb >= bestB - 1e-15) {
                      const va = VA[idx];
                      if (vb > bestB + 1e-15 || va < bestA - 1e-15) {
                        bestA = va;
                        bestB = vb;
                      }
                    }
                  }
                  aA += p * bestA;
                  aB += p * bestB;
                }
              }
              for (let cg = arCgStart[id], cgEnd = arCgEnd[id]; cg < cgEnd; cg++) {
                const kStart = arCgFoeS[cg];
                const kEnd = arCgFoeE[cg];
                let prevEnc = -2147483648;
                let bestA = 0;
                let bestB = 0;
                for (let sp = arCgSpS[cg], spEnd = arCgSpE[cg]; sp < spEnd; sp++) {
                  const self = arSpSelf[sp];
                  const enc = self === 0 ? sFoe : selfFoeS[foeSelfOff + self];
                  if (enc !== prevEnc) {
                    prevEnc = enc;
                    if (enc >= 0) {
                      const rowBase = enc * S_own;
                      let idx = rowBase + arCFoe[kStart];
                      bestA = VA[idx];
                      bestB = VB[idx];
                      let bBLim = bestB - 1e-15;
                      let bBHi = bestB + 1e-15;
                      let bALo = bestA - 1e-15;
                      for (let k = kStart + 1; k < kEnd; k++) {
                        idx = rowBase + arCFoe[k];
                        const vb = VB[idx];
                        if (vb >= bBLim) {
                          const va = VA[idx];
                          if (vb > bBHi || va < bALo) {
                            bestA = va;
                            bestB = vb;
                            bBLim = vb - 1e-15;
                            bBHi = vb + 1e-15;
                            bALo = va - 1e-15;
                          }
                        }
                      }
                    } else {
                      bestA = 2;
                      bestB = -1;
                      const owns = selfFoeM[-enc - 1];
                      for (let oi = 0; oi < owns.length; oi++) {
                        const rowBase = owns[oi] * S_own;
                        for (let k = kStart; k < kEnd; k++) {
                          const idx = rowBase + arCFoe[k];
                          const vb = VB[idx];
                          if (vb >= bestB - 1e-15) {
                            const va = VA[idx];
                            if (vb > bestB + 1e-15 || va < bestA - 1e-15) {
                              bestA = va;
                              bestB = vb;
                            }
                          }
                        }
                      }
                    }
                  }
                  const p = arSpProb[sp];
                  aA += p * bestA;
                  aB += p * bestB;
                }
              }
            }

            const pStay = arPStay[id];
            aANext = aA + pStay * aANext;
            aBNext = aB + pStay * aBNext;
            bNext = pStay * bNext;
            aaA[j] = aANext;
            aaB[j] = aBNext;
            bb[j] = bNext;
          }
        }

        let xA: number;
        let xB: number;
        if (bNext >= 1 - 1e-12) {
          xA = staleA;
          xB = staleB;
        } else {
          const inv = 1 / (1 - bNext);
          xA = aANext * inv;
          xB = aBNext * inv;
        }
        const idxOwn = ownBase + sFoe;
        const idxFoe = foeBase + sOwn;
        for (let j = 0; j < ne; j++) {
          const idx = layoutMajor[j] === ohSide ? idxOwn : idxFoe;
          const bj = bb[j];
          valA[j][idx] = aaA[j] + bj * xA;
          valB[j][idx] = aaB[j] + bj * xB;
        }
        // Populate layer 0 of each active ohSide group's s0Buf for future sFoe' > sFoe in this row.
        for (let oi = 0; oi < ohActiveIndices.length; oi++) {
          const j = ohActiveIndices[oi];
          if (rowAl[j] === 0) continue;
          const nj = nextIdx[j];
          const off = sFoe * s0Strides[j];
          s0BufA[j]![off] = valA[nj][idxOwn];
          s0BufB[j]![off] = valB[nj][idxOwn];
        }
        rowSolved++;
      }

      this.states += rowSolved;
      if (onProgress && this.states >= this.nextProgress) {
        onProgress(this.states);
        this.nextProgress = this.states + 20000;
      }

      // Phase B: row `sOwn` is finalized -> push its `self > 0` contributions to future rows `dst > sOwn`.
      if (sOwn < S_own - 1) pushFromOwn(sOwn);
    }
  }

  private solveDenseArenaOnly(val0: Float64Array[], val1: Float64Array[]) {
    const ne = this.engageOrder.length;
    const S0 = this.S0;
    const S1 = this.S1;

    // Pre-build all cannon plans into RiftArena so arena arrays stay fixed during DP.
    const arenaRows: (Int32Array | null)[][] = new Array(ne);
    let maxDefCount = 0;
    for (let j = 0; j < ne; j++) {
      const g = this.engageOrder[j];
      arenaRows[j] = this.shared.ensureCannonGroup(g);
      if (this.engageSide[j] === 1 && this.groups[g].count > maxDefCount) maxDefCount = this.groups[g].count;
    }

    // What the loops below will do, so that too much of it is noticed before it starts.
    if (this.shared.work)
      for (let j = 0; j < ne; j++) {
        const own = this.codecs[this.engageSide[j]];
        const states = new Array<number>(this.groups[this.engageOrder[j]].count + 1).fill(0);
        for (let s = 1; s < own.size; s++) states[own.aliveIn(s, this.engageLocal[j])]++;
        arenaRows[j].forEach((ids, alive) => ids?.forEach((id) => this.shared.countPlan(id, states[alive])));
      }

    const arena = this.shared.arena;
    const arPStay = arena.pStay;
    const arFStart = arena.fStart;
    const arFEnd = arena.fEnd;
    const arFP = arena.forcedProb;
    const arFSelf = arena.forcedSelf;
    const arFFoe = arena.forcedFoe;
    const arCgStart = arena.cgStart;
    const arCgEnd = arena.cgEnd;
    const arCgFoeS = arena.cgFoeStart;
    const arCgFoeE = arena.cgFoeEnd;
    const arCgSpS = arena.cgSpStart;
    const arCgSpE = arena.cgSpEnd;
    const arSpSelf = arena.spSelf;
    const arSpProb = arena.spProb;
    const arCFoe = arena.choiceFoe;

    const c0 = this.codecs[0];
    const c1 = this.codecs[1];
    const hasC0 = c0.hasCannon;
    const hasC1 = c1.hasCannon;
    const alive0 = c0.aliveAt;
    const alive1 = c1.aliveAt;
    const ng0 = c0.nGroups;
    const ng1 = c1.nGroups;
    const engageSide = this.engageSide;
    const engageLocal = this.engageLocal;
    const engageHasRift = this.engageHasRift;
    const nextIdx = this.nextIdx;
    const prevShooter = this.prevShooter;
    const selfS0 = this.selfTables[0].single;
    const selfM0 = this.selfTables[0].multi;
    const selfStr0 = this.selfTables[0].stride;
    const selfS1 = this.selfTables[1].single;
    const selfM1 = this.selfTables[1].multi;
    const selfStr1 = this.selfTables[1].stride;
    const onProgress = this.onProgress;

    const TILE = 64;
    const aa0 = new Float64Array(ne);
    const aa1 = new Float64Array(ne);
    const bb = new Float64Array(ne);
    const defStride = maxDefCount + 1;
    const defStripIds = new Int32Array(TILE * ne * defStride);
    const attStripRows: (Int32Array | null)[] = new Array(TILE * ne);

    for (let b0 = 1; b0 < S0; b0 += TILE) {
      const e0 = Math.min(b0 + TILE, S0);
      const nRows = e0 - b0;

      for (let r = 0; r < nRows; r++) {
        const s0 = b0 + r;
        const aBase0 = s0 * ng0;
        const rNe = r * ne;
        for (let j = 0; j < ne; j++) {
          if (engageSide[j] === 0) {
            const al = alive0[aBase0 + engageLocal[j]];
            attStripRows[rNe + j] = al > 0 ? arenaRows[j][al] : null;
          } else {
            const rows = arenaRows[j];
            const cnt = this.groups[this.engageOrder[j]].count;
            const dOff = (rNe + j) * defStride;
            defStripIds[dOff] = 0;
            for (let a = 1; a <= cnt; a++) defStripIds[dOff + a] = rows[a]![s0];
          }
        }
      }

      for (let b1 = 1; b1 < S1; b1 += TILE) {
        const e1 = Math.min(b1 + TILE, S1);
        for (let r = 0; r < nRows; r++) {
          const s0 = b0 + r;
          const hc0 = hasC0[s0];
          const s0S1 = s0 * S1;
          const s0SelfOff = s0 * selfStr0;
          const rNe = r * ne;
          let rowSolved = 0;

          for (let s1 = b1; s1 < e1; s1++) {
            const s1S0 = s1 * S0;
            if ((hc0 | hasC1[s1]) === 0) {
              // Stalemate: defender wins (0, 1).
              const idx0 = s0S1 + s1;
              const idx1 = s1S0 + s0;
              for (let j = 0; j < ne; j++) {
                const idx = prevShooter[j] === 0 ? idx0 : idx1;
                val0[j][idx] = 0;
                val1[j][idx] = 1;
              }
              continue;
            }

            const aBase1 = s1 * ng1;
            const s1SelfOff = s1 * selfStr1;
            let a0Next = 0;
            let a1Next = 0;
            let bNext = 1;

            for (let j = ne - 1; j >= 0; j--) {
              const side = engageSide[j];
              const nj = nextIdx[j];
              const V0 = val0[nj];
              const V1 = val1[nj];

              if (side === 0) {
                const row = attStripRows[rNe + j];
                if (!row) {
                  aa0[j] = a0Next;
                  aa1[j] = a1Next;
                  bb[j] = bNext;
                  continue;
                }
                const id = row[s1];
                let a0 = 0;
                let a1 = 0;

                if (engageHasRift[j] === 0) {
                  // Fast path: non-Rift attacker (self === 0 always, fixed row s0S1).
                  for (let fi = arFStart[id], feEnd = arFEnd[id]; fi < feEnd; fi++) {
                    const p = arFP[fi];
                    const idx = s0S1 + arFFoe[fi];
                    a0 += p * V0[idx];
                    a1 += p * V1[idx];
                  }
                  for (let cg = arCgStart[id], cgEnd = arCgEnd[id]; cg < cgEnd; cg++) {
                    let k = arCgFoeS[cg];
                    const end = arCgFoeE[cg];
                    let idx = s0S1 + arCFoe[k];
                    let best0 = V0[idx];
                    let best1 = V1[idx];
                    let b0Lim = best0 - 1e-15;
                    let b0Hi = best0 + 1e-15;
                    let b1Lo = best1 - 1e-15;
                    for (k++; k < end; k++) {
                      idx = s0S1 + arCFoe[k];
                      const v0 = V0[idx];
                      if (v0 >= b0Lim) {
                        const v1 = V1[idx];
                        if (v0 > b0Hi || v1 < b1Lo) {
                          best0 = v0;
                          best1 = v1;
                          b0Lim = v0 - 1e-15;
                          b0Hi = v0 + 1e-15;
                          b1Lo = v1 - 1e-15;
                        }
                      }
                    }
                    const p = arSpProb[arCgSpS[cg]];
                    a0 += p * best0;
                    a1 += p * best1;
                  }
                } else {
                  // Rift attacker: self >= 0 may also change s0 -> own <= s0.
                  for (let fi = arFStart[id], feEnd = arFEnd[id]; fi < feEnd; fi++) {
                    const p = arFP[fi];
                    const self = arFSelf[fi];
                    const foe = arFFoe[fi];
                    const enc = self === 0 ? s0 : selfS0[s0SelfOff + self];
                    if (enc >= 0) {
                      const idx = enc * S1 + foe;
                      a0 += p * V0[idx];
                      a1 += p * V1[idx];
                    } else {
                      const owns = selfM0[-enc - 1];
                      let idx = owns[0] * S1 + foe;
                      let best0 = V0[idx];
                      let best1 = V1[idx];
                      for (let oi = 1; oi < owns.length; oi++) {
                        idx = owns[oi] * S1 + foe;
                        const v0 = V0[idx];
                        if (v0 >= best0 - 1e-15) {
                          const v1 = V1[idx];
                          if (v0 > best0 + 1e-15 || v1 < best1 - 1e-15) {
                            best0 = v0;
                            best1 = v1;
                          }
                        }
                      }
                      a0 += p * best0;
                      a1 += p * best1;
                    }
                  }
                  for (let cg = arCgStart[id], cgEnd = arCgEnd[id]; cg < cgEnd; cg++) {
                    const kStart = arCgFoeS[cg];
                    const kEnd = arCgFoeE[cg];
                    let prevEnc = -2147483648;
                    let best0 = 0;
                    let best1 = 0;
                    for (let sp = arCgSpS[cg], spEnd = arCgSpE[cg]; sp < spEnd; sp++) {
                      const self = arSpSelf[sp];
                      const enc = self === 0 ? s0 : selfS0[s0SelfOff + self];
                      if (enc !== prevEnc) {
                        prevEnc = enc;
                        if (enc >= 0) {
                          const rowBase = enc * S1;
                          let idx = rowBase + arCFoe[kStart];
                          best0 = V0[idx];
                          best1 = V1[idx];
                          let b0Lim = best0 - 1e-15;
                          let b0Hi = best0 + 1e-15;
                          let b1Lo = best1 - 1e-15;
                          for (let k = kStart + 1; k < kEnd; k++) {
                            idx = rowBase + arCFoe[k];
                            const v0 = V0[idx];
                            if (v0 >= b0Lim) {
                              const v1 = V1[idx];
                              if (v0 > b0Hi || v1 < b1Lo) {
                                best0 = v0;
                                best1 = v1;
                                b0Lim = v0 - 1e-15;
                                b0Hi = v0 + 1e-15;
                                b1Lo = v1 - 1e-15;
                              }
                            }
                          }
                        } else {
                          best0 = -1;
                          best1 = 2;
                          const owns = selfM0[-enc - 1];
                          for (let oi = 0; oi < owns.length; oi++) {
                            const rowBase = owns[oi] * S1;
                            for (let k = kStart; k < kEnd; k++) {
                              const idx = rowBase + arCFoe[k];
                              const v0 = V0[idx];
                              if (v0 >= best0 - 1e-15) {
                                const v1 = V1[idx];
                                if (v0 > best0 + 1e-15 || v1 < best1 - 1e-15) {
                                  best0 = v0;
                                  best1 = v1;
                                }
                              }
                            }
                          }
                        }
                      }
                      const p = arSpProb[sp];
                      a0 += p * best0;
                      a1 += p * best1;
                    }
                  }
                }

                const pStay = arPStay[id];
                a0Next = a0 + pStay * a0Next;
                a1Next = a1 + pStay * a1Next;
                bNext = pStay * bNext;
                aa0[j] = a0Next;
                aa1[j] = a1Next;
                bb[j] = bNext;
              } else {
                const al = alive1[aBase1 + engageLocal[j]];
                if (al === 0) {
                  aa0[j] = a0Next;
                  aa1[j] = a1Next;
                  bb[j] = bNext;
                  continue;
                }
                const id = defStripIds[(rNe + j) * defStride + al];
                let a0 = 0;
                let a1 = 0;

                if (engageHasRift[j] === 0) {
                  // Fast path: non-Rift defender (self === 0 always, fixed row s1S0).
                  for (let fi = arFStart[id], feEnd = arFEnd[id]; fi < feEnd; fi++) {
                    const p = arFP[fi];
                    const idx = s1S0 + arFFoe[fi];
                    a0 += p * V0[idx];
                    a1 += p * V1[idx];
                  }
                  for (let cg = arCgStart[id], cgEnd = arCgEnd[id]; cg < cgEnd; cg++) {
                    let k = arCgFoeS[cg];
                    const end = arCgFoeE[cg];
                    let idx = s1S0 + arCFoe[k];
                    let best0 = V0[idx];
                    let best1 = V1[idx];
                    let b1Lim = best1 - 1e-15;
                    let b1Hi = best1 + 1e-15;
                    let b0Lo = best0 - 1e-15;
                    for (k++; k < end; k++) {
                      idx = s1S0 + arCFoe[k];
                      const v1 = V1[idx];
                      if (v1 >= b1Lim) {
                        const v0 = V0[idx];
                        if (v1 > b1Hi || v0 < b0Lo) {
                          best0 = v0;
                          best1 = v1;
                          b1Lim = v1 - 1e-15;
                          b1Hi = v1 + 1e-15;
                          b0Lo = v0 - 1e-15;
                        }
                      }
                    }
                    const p = arSpProb[arCgSpS[cg]];
                    a0 += p * best0;
                    a1 += p * best1;
                  }
                } else {
                  // Rift defender: self >= 0 may also change s1 -> own <= s1.
                  for (let fi = arFStart[id], feEnd = arFEnd[id]; fi < feEnd; fi++) {
                    const p = arFP[fi];
                    const self = arFSelf[fi];
                    const foe = arFFoe[fi];
                    const enc = self === 0 ? s1 : selfS1[s1SelfOff + self];
                    if (enc >= 0) {
                      const idx = enc * S0 + foe;
                      a0 += p * V0[idx];
                      a1 += p * V1[idx];
                    } else {
                      const owns = selfM1[-enc - 1];
                      let idx = owns[0] * S0 + foe;
                      let best0 = V0[idx];
                      let best1 = V1[idx];
                      for (let oi = 1; oi < owns.length; oi++) {
                        idx = owns[oi] * S0 + foe;
                        const v1 = V1[idx];
                        if (v1 >= best1 - 1e-15) {
                          const v0 = V0[idx];
                          if (v1 > best1 + 1e-15 || v0 < best0 - 1e-15) {
                            best0 = v0;
                            best1 = v1;
                          }
                        }
                      }
                      a0 += p * best0;
                      a1 += p * best1;
                    }
                  }
                  for (let cg = arCgStart[id], cgEnd = arCgEnd[id]; cg < cgEnd; cg++) {
                    const kStart = arCgFoeS[cg];
                    const kEnd = arCgFoeE[cg];
                    let prevEnc = -2147483648;
                    let best0 = 0;
                    let best1 = 0;
                    for (let sp = arCgSpS[cg], spEnd = arCgSpE[cg]; sp < spEnd; sp++) {
                      const self = arSpSelf[sp];
                      const enc = self === 0 ? s1 : selfS1[s1SelfOff + self];
                      if (enc !== prevEnc) {
                        prevEnc = enc;
                        if (enc >= 0) {
                          const rowBase = enc * S0;
                          let idx = rowBase + arCFoe[kStart];
                          best0 = V0[idx];
                          best1 = V1[idx];
                          let b1Lim = best1 - 1e-15;
                          let b1Hi = best1 + 1e-15;
                          let b0Lo = best0 - 1e-15;
                          for (let k = kStart + 1; k < kEnd; k++) {
                            idx = rowBase + arCFoe[k];
                            const v1 = V1[idx];
                            if (v1 >= b1Lim) {
                              const v0 = V0[idx];
                              if (v1 > b1Hi || v0 < b0Lo) {
                                best0 = v0;
                                best1 = v1;
                                b1Lim = v1 - 1e-15;
                                b1Hi = v1 + 1e-15;
                                b0Lo = v0 - 1e-15;
                              }
                            }
                          }
                        } else {
                          best0 = 2;
                          best1 = -1;
                          const owns = selfM1[-enc - 1];
                          for (let oi = 0; oi < owns.length; oi++) {
                            const rowBase = owns[oi] * S0;
                            for (let k = kStart; k < kEnd; k++) {
                              const idx = rowBase + arCFoe[k];
                              const v1 = V1[idx];
                              if (v1 >= best1 - 1e-15) {
                                const v0 = V0[idx];
                                if (v1 > best1 + 1e-15 || v0 < best0 - 1e-15) {
                                  best0 = v0;
                                  best1 = v1;
                                }
                              }
                            }
                          }
                        }
                      }
                      const p = arSpProb[sp];
                      a0 += p * best0;
                      a1 += p * best1;
                    }
                  }
                }

                const pStay = arPStay[id];
                a0Next = a0 + pStay * a0Next;
                a1Next = a1 + pStay * a1Next;
                bNext = pStay * bNext;
                aa0[j] = a0Next;
                aa1[j] = a1Next;
                bb[j] = bNext;
              }
            }

            let x0: number;
            let x1: number;
            if (bNext >= 1 - 1e-12) {
              x0 = 0;
              x1 = 1;
            } else {
              const inv = 1 / (1 - bNext);
              x0 = a0Next * inv;
              x1 = a1Next * inv;
            }
            const idx0 = s0S1 + s1;
            const idx1 = s1S0 + s0;
            for (let j = 0; j < ne; j++) {
              const idx = prevShooter[j] === 0 ? idx0 : idx1;
              const bj = bb[j];
              val0[j][idx] = aa0[j] + bj * x0;
              val1[j][idx] = aa1[j] + bj * x1;
            }
            rowSolved++;
          }

          this.states += rowSolved;
          if (onProgress && this.states >= this.nextProgress) {
            onProgress(this.states);
            this.nextProgress = this.states + 20000;
          }
        }
      }
    }
  }

  // ---------- Value lookups (missiles & sparse engagement fallback) ----------

  private engageValue(s0: number, s1: number, pos: number): [number, number] {
    if (s0 === 0 && s1 === 0) return [0, 0];
    if (s0 === 0) return [0, 1];
    if (s1 === 0) return [1, 0];
    if (this.engageOrder.length === 0 || (!this.codecs[0].hasLivingCannon(s0) && !this.codecs[1].hasLivingCannon(s1))) {
      return [0, 1];
    }

    if (this.denseVal0) {
      const idx = this.layoutMajor[pos] === 0 ? s0 * this.S1 + s1 : s1 * this.S0 + s0;
      return [this.denseVal0[pos][idx], this.denseVal1![pos][idx]];
    }

    const k = this.stateKey(s0, s1);
    let arr = this.sparseEngage.get(k);
    if (!arr) {
      arr = this.solveRoundSparse(s0, s1);
      this.sparseEngage.set(k, arr);
    }
    return [arr[pos * 2], arr[pos * 2 + 1]];
  }

  private getSelfList(side: SideIdx, own: number, self: number): Int32Array | number {
    if (self === 0 || own === 0) return own;
    const st = this.selfTables[side];
    if (st.single.length > 0) {
      const enc = st.single[own * st.stride + self];
      return enc >= 0 ? enc : st.multi[-enc - 1];
    }
    return st.getLazy(own, self);
  }

  private evalPlanSparse(
    id: number,
    side: SideIdx,
    own: number,
    valOf: (o: number, f: number) => [number, number],
  ): [number, number] {
    if (id === 0) return [0, 0];
    this.shared.countPlan(id, SPARSE_WORK);
    const arena = this.shared.arena;
    let a0 = 0;
    let a1 = 0;
    const better = (v0: number, v1: number, b0: number, b1: number) =>
      side === 0
        ? v0 > b0 + 1e-15 || (v0 >= b0 - 1e-15 && v1 < b1 - 1e-15)
        : v1 > b1 + 1e-15 || (v1 >= b1 - 1e-15 && v0 < b0 - 1e-15);

    for (let fi = arena.fStart[id], feEnd = arena.fEnd[id]; fi < feEnd; fi++) {
      const p = arena.forcedProb[fi];
      const self = arena.forcedSelf[fi];
      const foe = arena.forcedFoe[fi];
      const sl = this.getSelfList(side, own, self);
      if (typeof sl === 'number') {
        const v = valOf(sl, foe);
        a0 += p * v[0];
        a1 += p * v[1];
      } else {
        let best = valOf(sl[0], foe);
        for (let i = 1; i < sl.length; i++) {
          const v = valOf(sl[i], foe);
          if (better(v[0], v[1], best[0], best[1])) best = v;
        }
        a0 += p * best[0];
        a1 += p * best[1];
      }
    }

    for (let cg = arena.cgStart[id], cgEnd = arena.cgEnd[id]; cg < cgEnd; cg++) {
      const kStart = arena.cgFoeStart[cg];
      const kEnd = arena.cgFoeEnd[cg];
      for (let sp = arena.cgSpStart[cg], spEnd = arena.cgSpEnd[cg]; sp < spEnd; sp++) {
        const p = arena.spProb[sp];
        const self = arena.spSelf[sp];
        const sl = this.getSelfList(side, own, self);
        let b0 = side === 0 ? -1 : 2;
        let b1 = side === 0 ? 2 : -1;
        if (typeof sl === 'number') {
          for (let k = kStart; k < kEnd; k++) {
            const v = valOf(sl, arena.choiceFoe[k]);
            if (better(v[0], v[1], b0, b1)) {
              b0 = v[0];
              b1 = v[1];
            }
          }
        } else {
          for (let oi = 0; oi < sl.length; oi++) {
            const o = sl[oi];
            for (let k = kStart; k < kEnd; k++) {
              const v = valOf(o, arena.choiceFoe[k]);
              if (better(v[0], v[1], b0, b1)) {
                b0 = v[0];
                b1 = v[1];
              }
            }
          }
        }
        a0 += p * b0;
        a1 += p * b1;
      }
    }

    return [a0, a1];
  }

  private solveRoundSparse(s0: number, s1: number): Float64Array {
    this.countState(1);
    const ne = this.engageOrder.length;
    const aa0 = new Float64Array(ne);
    const aa1 = new Float64Array(ne);
    const bb = new Float64Array(ne);
    let a0Next = 0;
    let a1Next = 0;
    let bNext = 1;

    for (let j = ne - 1; j >= 0; j--) {
      const g = this.engageOrder[j];
      const side = this.engageSide[j] as SideIdx;
      const alive = this.codecs[side].aliveIn(side === 0 ? s0 : s1, this.engageLocal[j]);
      if (alive === 0) {
        aa0[j] = a0Next;
        aa1[j] = a1Next;
        bb[j] = bNext;
        continue;
      }
      const nj = this.nextIdx[j];
      const id = this.shared.getPlanId(g, 'cannons', alive, side === 0 ? s1 : s0);
      const pStay = this.shared.arena.pStay[id];
      const [a0, a1] = this.evalPlanSparse(id, side, side === 0 ? s0 : s1, (o, f) =>
        side === 0 ? this.engageValue(o, f, nj) : this.engageValue(f, o, nj),
      );
      a0Next = a0 + pStay * a0Next;
      a1Next = a1 + pStay * a1Next;
      bNext = pStay * bNext;
      aa0[j] = a0Next;
      aa1[j] = a1Next;
      bb[j] = bNext;
    }

    const x0 = bNext >= 1 - 1e-12 ? 0 : a0Next / (1 - bNext);
    const x1 = bNext >= 1 - 1e-12 ? 1 : a1Next / (1 - bNext);
    const out = new Float64Array(ne * 2);
    for (let j = 0; j < ne; j++) {
      out[j * 2] = aa0[j] + bb[j] * x0;
      out[j * 2 + 1] = aa1[j] + bb[j] * x1;
    }
    return out;
  }

  private missileValue(s0: number, s1: number, idx: number): [number, number] {
    if (s0 === 0 && s1 === 0) return [0, 0];
    if (s0 === 0) return [0, 1];
    if (s1 === 0) return [1, 0];
    if (idx >= this.missileOrder.length) return this.engageValue(s0, s1, 0);

    const k = this.missileKey(s0, s1, idx);
    const cached = this.missileMemo.get(k);
    if (cached) return cached;
    this.countState(1);

    const g = this.missileOrder[idx];
    const side = this.groups[g].side;
    const alive = this.codecs[side].aliveIn(side === 0 ? s0 : s1, this.local[g]);
    let v: [number, number];
    if (alive === 0) {
      v = this.missileValue(s0, s1, idx + 1);
    } else {
      const id = this.shared.getPlanId(g, 'missiles', alive, side === 0 ? s1 : s0);
      const pStay = this.shared.arena.pStay[id];
      const [a0, a1] = this.evalPlanSparse(id, side, side === 0 ? s0 : s1, (o, f) =>
        side === 0 ? this.missileValue(o, f, idx + 1) : this.missileValue(f, o, idx + 1),
      );
      if (pStay > 0) {
        const sv = this.missileValue(s0, s1, idx + 1);
        v = [a0 + pStay * sv[0], a1 + pStay * sv[1]];
      } else {
        v = [a0, a1];
      }
    }
    this.missileMemo.set(k, v);
    return v;
  }

  // ---------- Forward pass: missile phase (shared) ----------

  private forwardMissiles(
    fresh0: number,
    fresh1: number,
    onTerminal: (s0: number, s1: number, m: number) => void,
    onEngage: (s0: number, s1: number, m: number) => void,
  ) {
    const nm = this.missileOrder.length;
    if (nm === 0) {
      if (fresh0 === 0 || fresh1 === 0) onTerminal(fresh0, fresh1, 1);
      else onEngage(fresh0, fresh1, 1);
      return;
    }

    let cur = new Map<number | string, { s0: number; s1: number; m: number }>();
    const addTo = (map: typeof cur, s0: number, s1: number, m: number) => {
      if (m <= 0) return;
      if (s0 === 0 || s1 === 0) {
        onTerminal(s0, s1, m);
        return;
      }
      const k = this.stateKey(s0, s1);
      const ex = map.get(k);
      if (ex) ex.m += m;
      else map.set(k, { s0, s1, m });
    };
    addTo(cur, fresh0, fresh1, 1);

    for (let idx = 0; idx < nm; idx++) {
      const next = new Map<number | string, { s0: number; s1: number; m: number }>();
      const g = this.missileOrder[idx];
      const side = this.groups[g].side;
      const loc = this.local[g];

      for (const { s0, s1, m } of cur.values()) {
        const alive = this.codecs[side].aliveIn(side === 0 ? s0 : s1, loc);
        if (alive === 0) {
          addTo(next, s0, s1, m);
          continue;
        }
        const id = this.shared.getPlanId(g, 'missiles', alive, side === 0 ? s1 : s0);
        const arena = this.shared.arena;
        if (arena.pStay[id] > 0) addTo(next, s0, s1, m * arena.pStay[id]);
        this.pushPlanFn(
          id,
          m,
          side,
          side === 0 ? s0 : s1,
          (o, f) => (side === 0 ? this.missileValue(o, f, idx + 1) : this.missileValue(f, o, idx + 1)),
          (o, f, dm) => {
            if (side === 0) addTo(next, o, f, dm);
            else addTo(next, f, o, dm);
          },
        );
      }
      cur = next;
    }

    for (const { s0, s1, m } of cur.values()) onEngage(s0, s1, m);
  }

  private pushPlanFn(
    id: number,
    scale: number,
    side: SideIdx,
    own: number,
    valOf: (o: number, f: number) => [number, number],
    emit: (o: number, f: number, dm: number) => void,
  ) {
    if (id === 0) return;
    const arena = this.shared.arena;
    const better = (v0: number, v1: number, b0: number, b1: number) =>
      side === 0
        ? v0 > b0 + 1e-15 || (v0 >= b0 - 1e-15 && v1 < b1 - 1e-15)
        : v1 > b1 + 1e-15 || (v1 >= b1 - 1e-15 && v0 < b0 - 1e-15);

    for (let fi = arena.fStart[id], feEnd = arena.fEnd[id]; fi < feEnd; fi++) {
      const dm = scale * arena.forcedProb[fi];
      const self = arena.forcedSelf[fi];
      const foe = arena.forcedFoe[fi];
      const sl = this.getSelfList(side, own, self);
      if (typeof sl === 'number') {
        emit(sl, foe, dm);
      } else {
        let bestO = sl[0];
        let bestV = valOf(bestO, foe);
        for (let i = 1; i < sl.length; i++) {
          const v = valOf(sl[i], foe);
          if (better(v[0], v[1], bestV[0], bestV[1])) {
            bestV = v;
            bestO = sl[i];
          }
        }
        emit(bestO, foe, dm);
      }
    }

    for (let cg = arena.cgStart[id], cgEnd = arena.cgEnd[id]; cg < cgEnd; cg++) {
      const kStart = arena.cgFoeStart[cg];
      const kEnd = arena.cgFoeEnd[cg];
      for (let sp = arena.cgSpStart[cg], spEnd = arena.cgSpEnd[cg]; sp < spEnd; sp++) {
        const dm = scale * arena.spProb[sp];
        const self = arena.spSelf[sp];
        const sl = this.getSelfList(side, own, self);
        let bestO = typeof sl === 'number' ? sl : sl[0];
        let bestF = arena.choiceFoe[kStart];
        let bestV = valOf(bestO, bestF);
        if (typeof sl === 'number') {
          for (let k = kStart + 1; k < kEnd; k++) {
            const f = arena.choiceFoe[k];
            const v = valOf(sl, f);
            if (better(v[0], v[1], bestV[0], bestV[1])) {
              bestV = v;
              bestF = f;
            }
          }
        } else {
          for (let oi = 0; oi < sl.length; oi++) {
            const o = sl[oi];
            for (let k = kStart; k < kEnd; k++) {
              const f = arena.choiceFoe[k];
              const v = valOf(o, f);
              if (better(v[0], v[1], bestV[0], bestV[1])) {
                bestV = v;
                bestO = o;
                bestF = f;
              }
            }
          }
        }
        emit(bestO, bestF, dm);
      }
    }
  }

  // ---------- Active-only reverse-topological forward pass ----------

  private forwardDense(fresh0: number, fresh1: number): SurvivorOutcome[] {
    const ne = this.engageOrder.length;
    const S0 = this.S0;
    const S1 = this.S1;
    const val0 = this.denseVal0!;
    const val1 = this.denseVal1!;
    const attWin = new Float64Array(S0);
    const defWin = new Float64Array(S1);
    let drawMass = 0;

    const activeRows: (Map<number, Float64Array> | undefined)[] = new Array(S0);
    const heap = new Int32Array(S1 + 1);
    let heapLen = 0;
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

    const addMass = (s0: number, s1: number, slot: number, dm: number) => {
      if (dm <= 0) return;
      if (s0 === 0 && s1 === 0) {
        drawMass += dm;
        return;
      }
      if (s0 === 0) {
        defWin[s1] += dm;
        return;
      }
      if (s1 === 0) {
        attWin[s0] += dm;
        return;
      }
      if (s0 === curS0) {
        let arr = curRow!.get(s1);
        if (!arr) {
          arr = new Float64Array(ne);
          curRow!.set(s1, arr);
          heapPush(s1);
        }
        arr[slot] += dm;
        return;
      }
      let row = activeRows[s0];
      if (!row) {
        row = new Map();
        activeRows[s0] = row;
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
        if (s0 === 0 && s1 === 0) drawMass += m;
        else if (s0 === 0) defWin[s1] += m;
        else attWin[s0] += m;
      },
      (s0, s1, m) => addMass(s0, s1, 0, m),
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
    const shared = this.shared;
    const arena = shared.arena;

    const u = new Float64Array(ne);
    const M = new Float64Array(ne);
    const planIds = new Int32Array(ne);
    const selfS0 = this.selfTables[0].single;
    const selfM0 = this.selfTables[0].multi;
    const selfStr0 = this.selfTables[0].stride;
    const selfS1 = this.selfTables[1].single;
    const selfM1 = this.selfTables[1].multi;
    const selfStr1 = this.selfTables[1].stride;

    const pushPlanDense = (
      id: number,
      scale: number,
      side: SideIdx,
      own: number,
      V0: Float64Array,
      V1: Float64Array,
      nj: number,
    ) => {
      const ownMajor = this.layoutMajor[nj] === side;
      const ownStride = ownMajor ? (side === 0 ? S1 : S0) : 1;
      const foeStride = ownMajor ? 1 : side === 0 ? S0 : S1;
      const selfS = side === 0 ? selfS0 : selfS1;
      const selfM = side === 0 ? selfM0 : selfM1;
      const ownSelfOff = own * (side === 0 ? selfStr0 : selfStr1);

      const fEnd = arena.fEnd[id];
      for (let fi = arena.fStart[id]; fi < fEnd; fi++) {
        const dm = scale * arena.forcedProb[fi];
        const self = arena.forcedSelf[fi];
        const foe = arena.forcedFoe[fi];
        const enc = self === 0 ? own : selfS[ownSelfOff + self];
        let bestO: number;
        if (enc >= 0) {
          bestO = enc;
        } else {
          const owns = selfM[-enc - 1];
          bestO = owns[0];
          const foeOff = foe * foeStride;
          let idx = bestO * ownStride + foeOff;
          let b0 = V0[idx];
          let b1 = V1[idx];
          for (let oi = 1; oi < owns.length; oi++) {
            const o = owns[oi];
            idx = o * ownStride + foeOff;
            const v0 = V0[idx];
            const v1 = V1[idx];
            const better =
              side === 0
                ? v0 > b0 + 1e-15 || (v0 >= b0 - 1e-15 && v1 < b1 - 1e-15)
                : v1 > b1 + 1e-15 || (v1 >= b1 - 1e-15 && v0 < b0 - 1e-15);
            if (better) {
              b0 = v0;
              b1 = v1;
              bestO = o;
            }
          }
        }
        if (side === 0) addMass(bestO, foe, nj, dm);
        else addMass(foe, bestO, nj, dm);
      }

      const cgEnd = arena.cgEnd[id];
      const cf = arena.choiceFoe;
      for (let cg = arena.cgStart[id]; cg < cgEnd; cg++) {
        const kStart = arena.cgFoeStart[cg];
        const kEnd = arena.cgFoeEnd[cg];
        let prevEnc = -2147483648;
        let bestO = own;
        let bestF = cf[kStart];
        const spEnd = arena.cgSpEnd[cg];
        for (let sp = arena.cgSpStart[cg]; sp < spEnd; sp++) {
          const self = arena.spSelf[sp];
          const enc = self === 0 ? own : selfS[ownSelfOff + self];
          if (enc !== prevEnc) {
            prevEnc = enc;
            if (enc >= 0) {
              bestO = enc;
              bestF = cf[kStart];
              const rowBase = enc * ownStride;
              let idx = rowBase + bestF * foeStride;
              let b0 = V0[idx];
              let b1 = V1[idx];
              if (side === 0) {
                let b0Lim = b0 - 1e-15;
                let b0Hi = b0 + 1e-15;
                let b1Lo = b1 - 1e-15;
                for (let k = kStart + 1; k < kEnd; k++) {
                  const f = cf[k];
                  idx = rowBase + f * foeStride;
                  const v0 = V0[idx];
                  if (v0 >= b0Lim) {
                    const v1 = V1[idx];
                    if (v0 > b0Hi || v1 < b1Lo) {
                      b0 = v0;
                      b1 = v1;
                      b0Lim = v0 - 1e-15;
                      b0Hi = v0 + 1e-15;
                      b1Lo = v1 - 1e-15;
                      bestF = f;
                    }
                  }
                }
              } else {
                let b1Lim = b1 - 1e-15;
                let b1Hi = b1 + 1e-15;
                let b0Lo = b0 - 1e-15;
                for (let k = kStart + 1; k < kEnd; k++) {
                  const f = cf[k];
                  idx = rowBase + f * foeStride;
                  const v1 = V1[idx];
                  if (v1 >= b1Lim) {
                    const v0 = V0[idx];
                    if (v1 > b1Hi || v0 < b0Lo) {
                      b0 = v0;
                      b1 = v1;
                      b1Lim = v1 - 1e-15;
                      b1Hi = v1 + 1e-15;
                      b0Lo = v0 - 1e-15;
                      bestF = f;
                    }
                  }
                }
              }
            } else {
              const owns = selfM[-enc - 1];
              bestO = owns[0];
              bestF = cf[kStart];
              let b0 = side === 0 ? -1 : 2;
              let b1 = side === 0 ? 2 : -1;
              for (let oi = 0; oi < owns.length; oi++) {
                const o = owns[oi];
                const rowBase = o * ownStride;
                for (let k = kStart; k < kEnd; k++) {
                  const f = cf[k];
                  const idx = rowBase + f * foeStride;
                  const v0 = V0[idx];
                  const v1 = V1[idx];
                  const better =
                    side === 0
                      ? v0 > b0 + 1e-15 || (v0 >= b0 - 1e-15 && v1 < b1 - 1e-15)
                      : v1 > b1 + 1e-15 || (v1 >= b1 - 1e-15 && v0 < b0 - 1e-15);
                  if (better) {
                    b0 = v0;
                    b1 = v1;
                    bestO = o;
                    bestF = f;
                  }
                }
              }
            }
          }
          const dm = scale * arena.spProb[sp];
          if (side === 0) addMass(bestO, bestF, nj, dm);
          else addMass(bestF, bestO, nj, dm);
        }
      }
    };

    for (let s0 = S0 - 1; s0 >= 1; s0--) {
      const row = activeRows[s0];
      if (!row) continue;
      activeRows[s0] = undefined;
      curS0 = s0;
      curRow = row;
      heapLen = 0;
      for (const s1 of row.keys()) heapPush(s1);

      const hc0 = hasC0[s0];
      const aBase0 = s0 * ng0;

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

        for (let j = 0; j < ne; j++) {
          const side = engageSide[j];
          const alive = side === 0 ? alive0[aBase0 + engageLocal[j]] : alive1[aBase1 + engageLocal[j]];
          if (alive === 0) {
            planIds[j] = 0;
            u[j] = 1;
          } else {
            const id = shared.getPlanId(engageOrder[j], 'cannons', alive, side === 0 ? s1 : s0);
            planIds[j] = id;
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
        if (loop >= 1 - 1e-12) {
          defWin[s1] += sumE;
          continue;
        }
        M[0] = carry / (1 - loop);
        for (let j = 1; j < ne; j++) M[j] = eIn[j] + M[j - 1] * u[j - 1];

        for (let j = 0; j < ne; j++) {
          const mj = M[j];
          if (mj === 0) continue;
          const id = planIds[j];
          if (id === 0) continue;
          const side = engageSide[j] as SideIdx;
          const nj = nextIdx[j];
          pushPlanDense(id, mj, side, side === 0 ? s0 : s1, val0[nj], val1[nj], nj);
        }
      }
      curRow = null;
    }

    return this.collectOutcomes(attWin, defWin, drawMass);
  }

  // ---------- Sparse forward pass (fallback) ----------

  private forwardSparse(fresh0: number, fresh1: number): SurvivorOutcome[] {
    const ends = new Map<string, SurvivorOutcome>();
    const record = (winner: SurvivorOutcome['winner'], sideIdx: number, m: number) => {
      if (m <= 0) return;
      let survivors: number[] = [];
      if (winner !== 'draw') {
        const w: SideIdx = winner === 'attacker' ? 0 : 1;
        survivors = this.sides[w].groups.map(() => 0);
        const codec = this.codecs[w];
        for (let i = 0; i < codec.nGroups; i++) survivors[codec.groups[i].index] = codec.aliveIn(sideIdx, i);
      }
      const k = winner + ':' + survivors.join(',');
      const ex = ends.get(k);
      if (ex) ex.probability += m;
      else ends.set(k, { winner, survivors, probability: m });
    };

    const ne = this.engageOrder.length;
    const buckets = new Map<number, Map<number | string, { s0: number; s1: number; e: Float64Array }>>();
    const enter = (s0: number, s1: number, pos: number, m: number) => {
      if (m <= 0) return;
      if (s0 === 0 && s1 === 0) {
        record('draw', 0, m);
        return;
      }
      if (s0 === 0) {
        record('defender', s1, m);
        return;
      }
      if (s1 === 0) {
        record('attacker', s0, m);
        return;
      }
      if (ne === 0) {
        record('defender', s1, m);
        return;
      }
      const p = this.codecs[0].progressOf(s0) + this.codecs[1].progressOf(s1);
      let b = buckets.get(p);
      if (!b) buckets.set(p, (b = new Map()));
      const k = this.stateKey(s0, s1);
      let entry = b.get(k);
      if (!entry) {
        entry = { s0, s1, e: new Float64Array(ne) };
        b.set(k, entry);
      }
      entry.e[pos] += m;
    };

    this.forwardMissiles(
      fresh0,
      fresh1,
      (s0, s1, m) => {
        if (s0 === 0 && s1 === 0) record('draw', 0, m);
        else if (s0 === 0) record('defender', s1, m);
        else record('attacker', s0, m);
      },
      (s0, s1, m) => enter(s0, s1, 0, m),
    );

    const u = new Float64Array(ne);
    const M = new Float64Array(ne);
    const planIds = new Int32Array(ne);

    while (buckets.size > 0) {
      let minP = Infinity;
      for (const p of buckets.keys()) if (p < minP) minP = p;
      const bucket = buckets.get(minP)!;
      buckets.delete(minP);

      for (const { s0, s1, e } of bucket.values()) {
        let sumE = 0;
        for (let j = 0; j < ne; j++) sumE += e[j];
        if (sumE === 0) continue;
        if (!this.codecs[0].hasLivingCannon(s0) && !this.codecs[1].hasLivingCannon(s1)) {
          record('defender', s1, sumE);
          continue;
        }
        for (let j = 0; j < ne; j++) {
          const g = this.engageOrder[j];
          const side = this.engageSide[j] as SideIdx;
          const alive = this.codecs[side].aliveIn(side === 0 ? s0 : s1, this.engageLocal[j]);
          if (alive === 0) {
            planIds[j] = 0;
            u[j] = 1;
          } else {
            const id = this.shared.getPlanId(g, 'cannons', alive, side === 0 ? s1 : s0);
            planIds[j] = id;
            u[j] = this.shared.arena.pStay[id];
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
        if (loop >= 1 - 1e-12) {
          record('defender', s1, sumE);
          continue;
        }
        M[0] = carry / (1 - loop);
        for (let j = 1; j < ne; j++) M[j] = e[j] + M[j - 1] * u[j - 1];

        for (let j = 0; j < ne; j++) {
          const mj = M[j];
          if (mj === 0 || planIds[j] === 0) continue;
          const side = this.engageSide[j] as SideIdx;
          const nj = this.nextIdx[j];
          this.pushPlanFn(
            planIds[j],
            mj,
            side,
            side === 0 ? s0 : s1,
            (o, f) => (side === 0 ? this.engageValue(o, f, nj) : this.engageValue(f, o, nj)),
            (o, f, dm) => {
              if (side === 0) enter(o, f, nj, dm);
              else enter(f, o, nj, dm);
            },
          );
        }
      }
    }

    return [...ends.values()].sort((a, b) => b.probability - a.probability);
  }

  private collectOutcomes(attWin: Float64Array, defWin: Float64Array, drawMass: number): SurvivorOutcome[] {
    const outcomes = new Map<string, SurvivorOutcome>();
    const addSide = (w: SideIdx, arr: Float64Array) => {
      const winner = w === 0 ? 'attacker' : 'defender';
      const codec = this.codecs[w];
      const nSideGroups = this.sides[w].groups.length;
      for (let idx = 1; idx < arr.length; idx++) {
        const m = arr[idx];
        if (m <= 0) continue;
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
    if (drawMass > 0) outcomes.set('draw:', { winner: 'draw', survivors: [], probability: drawMass });
    return [...outcomes.values()].sort((a, b) => b.probability - a.probability);
  }
}

// ---------- Tie-order helpers & public entrypoints ----------

function tieOrders(groups: FlatGroup[], side: SideIdx, neutral: boolean): number[][] {
  const mine = groups.map((g, i) => ({ g, i })).filter((x) => x.g.side === side);
  mine.sort((a, b) => b.g.profile.initiative - a.g.profile.initiative || a.i - b.i);
  if (neutral) return [mine.map((x) => x.i)];
  let orders: number[][] = [[]];
  let k = 0;
  while (k < mine.length) {
    let e = k;
    while (e < mine.length && mine[e].g.profile.initiative === mine[k].g.profile.initiative) e++;
    const perms = permutations(mine.slice(k, e).map((x) => x.i));
    orders = orders.flatMap((o) => perms.map((p) => [...o, ...p]));
    k = e;
  }
  return orders;
}

function permutations<T>(xs: T[]): T[][] {
  if (xs.length <= 1) return [xs];
  return xs.flatMap((x, i) => permutations([...xs.slice(0, i), ...xs.slice(i + 1)]).map((p) => [x, ...p]));
}

function mergeOrders(groups: FlatGroup[], a: number[], d: number[]): number[] {
  const out: number[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < d.length) {
    if (j >= d.length) out.push(a[i++]);
    else if (i >= a.length) out.push(d[j++]);
    else if (groups[a[i]].profile.initiative > groups[d[j]].profile.initiative) out.push(a[i++]);
    else out.push(d[j++]);
  }
  return out;
}

/** Collect damage values a specific group on `side` can receive (enemy weapons + 1 if Rift self-damage). */
export function groupDamages(enemyDmg: number[], profile: CombatProfile): number[] {
  if (riftDice(profile) === 0) return enemyDmg;
  if (enemyDmg.includes(1)) return enemyDmg;
  return [1, ...enemyDmg].sort((a, b) => a - b);
}

export interface RiftEndgameTable {
  caps: [number[], number[]];
  states: number;
  /** Exact [attackerWin, defenderWin] if state fits in table, else null. r0 and r1: rerolls left. */
  lookup(dmg0: number[][], dmg1: number[][], engageStep: number, r0: number, r1: number): [number, number] | null;
}

/** Pre-solves a capped dense Rift exact engagement table for Rao-Blackwellized hybrid MC. */
export function buildRiftEndgameTable(
  battle: Battle,
  caps: [number[], number[]],
  stateBudget: number,
  workLimit: number,
): RiftEndgameTable | null {
  if (battle.attacker.rerolls || battle.defender.rerolls) throw new Error('Rerolls (Enlightened of Lyra) are not supported in battles with Rift weapons yet');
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

  const dmgTo0 = sideHitDamages(battle.defender, 'all');
  const dmgTo1 = sideHitDamages(battle.attacker, 'all');

  const groups: FlatGroup[] = [];
  ([capped.attacker, capped.defender] as const).forEach((side, s) => {
    const enemyDmg = s === 0 ? dmgTo0 : dmgTo1;
    side.groups.forEach((g, i) => {
      if (g.count <= 0) return;
      groups.push(buildFlatGroup(s as SideIdx, i, g.profile, g.count, groupDamages(enemyDmg, g.profile)));
    });
  });

  const codecs: [SideCodec, SideCodec] = [
    new SideCodec(groups.filter((g) => g.side === 0)),
    new SideCodec(groups.filter((g) => g.side === 1)),
  ];
  const maxSelf = (s: SideIdx) =>
    codecs[s].groups.reduce((m, g) => Math.max(m, g.count * riftDice(g.profile)), 0);
  const selfTables: [SelfTable, SelfTable] = [
    new SelfTable(codecs[0], maxSelf(0)),
    new SelfTable(codecs[1], maxSelf(1)),
  ];
  const engines: [HitEngine, HitEngine] = [
    new HitEngine(codecs[1], capped.attacker.isNeutral, hasRift(capped)),
    new HitEngine(codecs[0], capped.defender.isNeutral, hasRift(capped)),
  ];
  const shared = new RiftTreeStore(groups, codecs, engines, [capped.attacker, capped.defender], new Work(workLimit));

  const aOrder = groups
    .map((g, i) => ({ g, i }))
    .filter((x) => x.g.side === 0)
    .sort((a, b) => b.g.profile.initiative - a.g.profile.initiative || a.i - b.i)
    .map((x) => x.i);
  const dOrder = groups
    .map((g, i) => ({ g, i }))
    .filter((x) => x.g.side === 1)
    .sort((a, b) => b.g.profile.initiative - a.g.profile.initiative || a.i - b.i)
    .map((x) => x.i);
  const order = mergeOrders(groups, aOrder, dOrder);
  const eOrd = order.filter((g) => hasCannon(groups[g].profile));
  if (eOrd.length === 0) return null;

  const solver = new FastRiftSolver(capped, groups, codecs, selfTables, shared, [], eOrd, true, stateBudget);
  let dense: ReturnType<FastRiftSolver['solveEngagementOnly']>;
  try {
    dense = solver.solveEngagementOnly();
  } catch (err) {
    if (err instanceof TooLargeError) return null;
    throw err;
  }
  if (!dense) return null;

  const { val0, val1, prevShooter, states } = dense;
  const c0 = codecs[0];
  const c1 = codecs[1];
  const S0 = c0.size;
  const S1 = c1.size;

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
    states,
    lookup(dmg0, dmg1, engageStep) {
      const s0 = encodeSide(c0, map0, tries0, dmg0, caps[0]);
      if (s0 < 0) return null;
      const s1 = encodeSide(c1, map1, tries1, dmg1, caps[1]);
      if (s1 < 0) return null;
      if (s0 === 0 && s1 === 0) return [0, 0];
      if (s0 === 0) return [0, 1];
      if (s1 === 0) return [1, 0];
      if ((c0.hasCannon[s0] | c1.hasCannon[s1]) === 0) return [0, 1];
      const idx = prevShooter[engageStep] === 0 ? s0 * S1 + s1 : s1 * S0 + s0;
      return [val0[engageStep][idx], val1[engageStep][idx]];
    },
  };
}

export interface RiftSolveOptions extends FocusRule {
  stateLimit?: number;
  onProgress?: (states: number) => void;
  /** Skip the forward survivor-distribution pass and return `outcomes: []`. */
  oddsOnly?: boolean;
}

export function solveRiftBattle(battle: Battle, opts: RiftSolveOptions = {}): BattleResult {
  if ((battle.attacker.rerolls ?? 0) > 0 || (battle.defender.rerolls ?? 0) > 0)
    throw new Error('Rerolls (Enlightened of Lyra) are not supported in battles with Rift weapons yet');

  const limit = opts.stateLimit ?? RIFT_STATE_LIMIT;
  const limits = damagedLimits(battle, opts);
  const dmgTo0 = sideHitDamages(battle.defender, 'all');
  const dmgTo1 = sideHitDamages(battle.attacker, 'all');
  const cannonTo0 = sideHitDamages(battle.defender, 'cannons');
  const cannonTo1 = sideHitDamages(battle.attacker, 'cannons');

  // Fast pre-check before enumerating multisets.
  if (cannonTo0.length > 0 && cannonTo1.length > 0) {
    let canGenAll = true;
    let s0Total = 1;
    let s0NoCan = 1;
    let s1Total = 1;
    let s1NoCan = 1;
    let ne = 0;
    for (const g of battle.attacker.groups) {
      if (g.count <= 0) continue;
      const dAll = reachableDamages(g.profile.hull, groupDamages(dmgTo0, g.profile)).length;
      const dCan = reachableDamages(g.profile.hull, groupDamages(cannonTo0, g.profile)).length;
      if (dAll !== dCan) canGenAll = false;
      const m = limitedMultisetCount(g.count, dAll, limits[0]);
      s0Total *= m;
      if (hasCannon(g.profile)) ne++;
      else s0NoCan *= m;
    }
    for (const g of battle.defender.groups) {
      if (g.count <= 0) continue;
      const dAll = reachableDamages(g.profile.hull, groupDamages(dmgTo1, g.profile)).length;
      const dCan = reachableDamages(g.profile.hull, groupDamages(cannonTo1, g.profile)).length;
      if (dAll !== dCan) canGenAll = false;
      const m = limitedMultisetCount(g.count, dAll, limits[1]);
      s1Total *= m;
      if (hasCannon(g.profile)) ne++;
      else s1NoCan *= m;
    }
    if (canGenAll && ne > 0) {
      const minReachable = (s0Total - s0NoCan) * (s1Total - s1NoCan);
      if (minReachable > limit) throw new TooLargeError(limit);
    }
  }

  const groups: FlatGroup[] = [];
  /** The same without the limit on damaged ships. */
  const wide: FlatGroup[] = [];
  ([battle.attacker, battle.defender] as const).forEach((side, s) => {
    const enemyDmg = s === 0 ? dmgTo0 : dmgTo1;
    side.groups.forEach((g, orig) => {
      if (g.count <= 0) return;
      const damages = groupDamages(enemyDmg, g.profile);
      const group = buildFlatGroup(s as SideIdx, orig, g.profile, g.count, damages, 0, limits[s]);
      groups.push(group);
      const rAll = damages.length === 0 ? 1 : reachableDamages(g.profile.hull, damages).length;
      wide.push(rAll <= 1 || g.count <= limits[s] ? group : buildFlatGroup(s as SideIdx, orig, g.profile, g.count, damages, 0, Infinity, false));
    });
  });

  let cannonGeneratesAll = true;
  for (const g of groups) {
    const allDmg = groupDamages(g.side === 0 ? dmgTo0 : dmgTo1, g.profile);
    const canDmg = groupDamages(g.side === 0 ? cannonTo0 : cannonTo1, g.profile);
    if (allDmg.length === 0) continue;
    if (canDmg.length === 0) {
      cannonGeneratesAll = false;
      break;
    }
    if (reachableDamages(g.profile.hull, allDmg).length !== reachableDamages(g.profile.hull, canDmg).length) {
      cannonGeneratesAll = false;
      break;
    }
  }

  const codecs: [SideCodec, SideCodec] = [
    new SideCodec(groups.filter((g) => g.side === 0)),
    new SideCodec(groups.filter((g) => g.side === 1)),
  ];
  const wideCodec = (s: SideIdx) => {
    const mine = wide.filter((g) => g.side === s);
    return mine.every((g, i) => g === codecs[s].groups[i]) ? codecs[s] : new SideCodec(mine);
  };
  const maxSelf = (s: SideIdx) =>
    codecs[s].groups.reduce((m, g) => Math.max(m, g.count * riftDice(g.profile)), 0);
  const selfTables: [SelfTable, SelfTable] = [
    new SelfTable(codecs[0], maxSelf(0)),
    new SelfTable(codecs[1], maxSelf(1)),
  ];
  const engines: [HitEngine, HitEngine] = [
    new HitEngine(codecs[1], battle.attacker.isNeutral, hasRift(battle), wideCodec(1)),
    new HitEngine(codecs[0], battle.defender.isNeutral, hasRift(battle), wideCodec(0)),
  ];
  const shared = new RiftTreeStore(groups, codecs, engines, [battle.attacker, battle.defender], opts.workLimit ? new Work(opts.workLimit) : null);

  const aOrders = tieOrders(groups, 0, battle.attacker.isNeutral);
  const dOrders = tieOrders(groups, 1, battle.defender.isNeutral);
  const tooMany = aOrders.length * dOrders.length > 24;

  // Defender commits to a tie order first; attacker responds.
  const orderCache = new Map<string, BattleResult>();
  let best: BattleResult | null = null;
  let totalStates = 0;

  for (const dOrder of tooMany ? dOrders.slice(0, 1) : dOrders) {
    let reply: BattleResult | null = null;
    for (const aOrder of tooMany ? aOrders.slice(0, 1) : aOrders) {
      const order = mergeOrders(groups, aOrder, dOrder);
      const mOrd = order.filter((g) => hasMissile(groups[g].profile));
      const eOrd = order.filter((g) => hasCannon(groups[g].profile));
      const key = mOrd.join(',') + '|' + eOrd.join(',');
      let r = orderCache.get(key);
      if (!r) {
        r = new FastRiftSolver(
          battle,
          groups,
          codecs,
          selfTables,
          shared,
          mOrd,
          eOrd,
          cannonGeneratesAll,
          limit - totalStates,
          !!opts.oddsOnly,
          opts.onProgress,
          [wide.some((g, i) => g.side === 0 && g !== groups[i]), wide.some((g, i) => g.side === 1 && g !== groups[i])],
        ).run();
        totalStates += r.states;
        orderCache.set(key, r);
      }
      if (
        !reply ||
        r.attackerWin > reply.attackerWin + 1e-15 ||
        (Math.abs(r.attackerWin - reply.attackerWin) <= 1e-15 && r.defenderWin < reply.defenderWin)
      ) {
        reply = r;
      }
    }
    if (
      !best ||
      reply!.defenderWin > best.defenderWin + 1e-15 ||
      (Math.abs(reply!.defenderWin - best.defenderWin) <= 1e-15 && reply!.attackerWin < best.attackerWin)
    ) {
      best = reply;
    }
  }

  return { ...best!, states: totalStates };
}
