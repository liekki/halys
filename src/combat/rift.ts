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
import {
  buildFlatGroup,
  hasDice,
  HitEngine,
  reachableDamages,
  SideCodec,
  sideHitDamages,
  type FlatGroup,
  type HitType,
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
/** Shield value no hit can beat / every Rift hit beats. */
const UNHITTABLE = 1e9;
const ALWAYS = UNHITTABLE - 1;

/** The five distinct Rift die results: [probability, damage to target, damage to self]. */
const RIFT_FACES: [number, number, number][] = [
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

const hasCannon = (p: CombatProfile) => riftDice(p) > 0 || hasDice(p.cannons);
const hasMissile = (p: CombatProfile) => hasDice(p.missiles);
const sideName = (s: SideIdx) => (s === 0 ? 'Attacker' : 'Defender');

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
class SelfTable {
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

function resizeF64(src: Float64Array, newCap: number): Float64Array {
  const dst = new Float64Array(newCap);
  dst.set(src);
  return dst;
}

function resizeI32(src: Int32Array, newCap: number): Int32Array {
  const dst = new Int32Array(newCap);
  dst.set(src);
  return dst;
}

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
class RiftTreeStore {
  readonly arena = new RiftArena();
  private groups: FlatGroup[];
  private codecs: [SideCodec, SideCodec];
  private engines: [HitEngine, HitEngine];
  private sides: [Side, Side];
  private cannonRows: ((Int32Array | Map<number, number> | null)[] | null)[];
  private missileRows: ((Int32Array | Map<number, number> | null)[] | null)[];
  private bySig = new Map<string, Int32Array | Map<number, number>>();
  private rollCache = new Map<string, CompiledRollSet>();

  constructor(groups: FlatGroup[], codecs: [SideCodec, SideCodec], engines: [HitEngine, HitEngine], sides: [Side, Side]) {
    this.groups = groups;
    this.codecs = codecs;
    this.engines = engines;
    this.sides = sides;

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
}

// ---------- Core Rift Solver ----------

class FastRiftSolver {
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
  private S0: number;
  private S1: number;
  private useDense: boolean;
  private limit: number;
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
    onProgress?: (states: number) => void,
  ) {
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
    this.S0 = codecs[0].size;
    this.S1 = codecs[1].size;
    this.limit = limit;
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
    return { val0: this.denseVal0!, val1: this.denseVal1!, prevShooter: this.prevShooter, states: this.states };
  }

  run(): BattleResult {
    const fresh0 = this.codecs[0].fresh;
    const fresh1 = this.codecs[1].fresh;

    if (this.useDense) this.solveEngagementDense();

    const v =
      this.missileOrder.length > 0
        ? this.missileValue(fresh0, fresh1, 0)
        : this.engageValue(fresh0, fresh1, 0);

    const outcomes = this.useDense ? this.forwardDense(fresh0, fresh1) : this.forwardSparse(fresh0, fresh1);

    return {
      attackerWin: v[0],
      defenderWin: v[1],
      outcomes,
      states: this.states,
      firingOrder: this.engageOrder.map((g) => sideName(this.groups[g].side) + ': ' + this.groups[g].profile.label),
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
    const val0: Float64Array[] = new Array(ne);
    const val1: Float64Array[] = new Array(ne);
    for (let j = 0; j < ne; j++) {
      const a0 = new Float64Array(S0 * S1);
      const a1 = new Float64Array(S0 * S1);
      // Terminal (0, 0) = (0, 0) draw; (0, s1 > 0) = (0, 1) def wins; (s0 > 0, 0) = (1, 0) att wins.
      if (this.prevShooter[j] === 0) {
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

    // Pre-build all cannon plans into RiftArena so arena arrays stay fixed during DP.
    const arenaRows: (Int32Array | null)[][] = new Array(ne);
    let maxDefCount = 0;
    for (let j = 0; j < ne; j++) {
      const g = this.engageOrder[j];
      arenaRows[j] = this.shared.ensureCannonGroup(g);
      if (this.engageSide[j] === 1 && this.groups[g].count > maxDefCount) maxDefCount = this.groups[g].count;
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
      const idx = this.prevShooter[pos] === 0 ? s0 * this.S1 + s1 : s1 * this.S0 + s0;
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
      const rowStride = side === 0 ? S1 : S0;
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
          let idx = bestO * rowStride + foe;
          let b0 = V0[idx];
          let b1 = V1[idx];
          for (let oi = 1; oi < owns.length; oi++) {
            const o = owns[oi];
            idx = o * rowStride + foe;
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
              const rowBase = enc * rowStride;
              let idx = rowBase + bestF;
              let b0 = V0[idx];
              let b1 = V1[idx];
              if (side === 0) {
                let b0Lim = b0 - 1e-15;
                let b0Hi = b0 + 1e-15;
                let b1Lo = b1 - 1e-15;
                for (let k = kStart + 1; k < kEnd; k++) {
                  const f = cf[k];
                  idx = rowBase + f;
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
                  idx = rowBase + f;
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
                const rowBase = o * rowStride;
                for (let k = kStart; k < kEnd; k++) {
                  const f = cf[k];
                  const idx = rowBase + f;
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

function multisetCount(count: number, numDamages: number): number {
  const n = count + numDamages;
  const k = Math.min(count, numDamages);
  let res = 1;
  for (let i = 1; i <= k; i++) res = (res * (n - k + i)) / i;
  return Math.round(res);
}

/** Collect damage values a specific group on `side` can receive (enemy weapons + 1 if Rift self-damage). */
function groupDamages(enemyDmg: number[], profile: CombatProfile): number[] {
  if (riftDice(profile) === 0) return enemyDmg;
  if (enemyDmg.includes(1)) return enemyDmg;
  return [1, ...enemyDmg].sort((a, b) => a - b);
}

export interface RiftEndgameTable {
  caps: [number[], number[]];
  states: number;
  /** Exact [attackerWin, defenderWin] if state fits in table, else null. */
  lookup(dmg0: number[][], dmg1: number[][], engageStep: number): [number, number] | null;
}

/** Pre-solves a capped dense Rift exact engagement table for Rao-Blackwellized hybrid MC. */
export function buildRiftEndgameTable(
  battle: Battle,
  caps: [number[], number[]],
  stateBudget: number,
): RiftEndgameTable | null {
  if ((battle.attacker.rerolls ?? 0) > 0 || (battle.defender.rerolls ?? 0) > 0) return null;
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
    new HitEngine(codecs[1], capped.attacker.isNeutral),
    new HitEngine(codecs[0], capped.defender.isNeutral),
  ];
  const shared = new RiftTreeStore(groups, codecs, engines, [capped.attacker, capped.defender]);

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
  const dense = solver.solveEngagementOnly();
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

  const encodeSide = (c: SideCodec, map: Int32Array, dmg: number[][], cap: number[]): number => {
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
      const r = c.groups[ci].rank.get(ships.join(','));
      if (r === undefined) return -1;
      idx += r * c.radix[ci];
    }
    return idx;
  };

  return {
    caps,
    states,
    lookup(dmg0, dmg1, engageStep) {
      const s0 = encodeSide(c0, map0, dmg0, caps[0]);
      if (s0 < 0) return null;
      const s1 = encodeSide(c1, map1, dmg1, caps[1]);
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

export interface RiftSolveOptions {
  stateLimit?: number;
  onProgress?: (states: number) => void;
}

export function solveRiftBattle(battle: Battle, opts: RiftSolveOptions = {}): BattleResult {
  if ((battle.attacker.rerolls ?? 0) > 0 || (battle.defender.rerolls ?? 0) > 0)
    throw new Error('Rerolls (Enlightened of Lyra) are not supported in battles with Rift weapons yet');

  const limit = opts.stateLimit ?? RIFT_STATE_LIMIT;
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
      const m = multisetCount(g.count, dAll);
      s0Total *= m;
      if (hasCannon(g.profile)) ne++;
      else s0NoCan *= m;
    }
    for (const g of battle.defender.groups) {
      if (g.count <= 0) continue;
      const dAll = reachableDamages(g.profile.hull, groupDamages(dmgTo1, g.profile)).length;
      const dCan = reachableDamages(g.profile.hull, groupDamages(cannonTo1, g.profile)).length;
      if (dAll !== dCan) canGenAll = false;
      const m = multisetCount(g.count, dAll);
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
  ([battle.attacker, battle.defender] as const).forEach((side, s) => {
    const enemyDmg = s === 0 ? dmgTo0 : dmgTo1;
    side.groups.forEach((g, orig) => {
      if (g.count <= 0) return;
      groups.push(buildFlatGroup(s as SideIdx, orig, g.profile, g.count, groupDamages(enemyDmg, g.profile)));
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
  const maxSelf = (s: SideIdx) =>
    codecs[s].groups.reduce((m, g) => Math.max(m, g.count * riftDice(g.profile)), 0);
  const selfTables: [SelfTable, SelfTable] = [
    new SelfTable(codecs[0], maxSelf(0)),
    new SelfTable(codecs[1], maxSelf(1)),
  ];
  const engines: [HitEngine, HitEngine] = [
    new HitEngine(codecs[1], battle.attacker.isNeutral),
    new HitEngine(codecs[0], battle.defender.isNeutral),
  ];
  const shared = new RiftTreeStore(groups, codecs, engines, [battle.attacker, battle.defender]);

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
          opts.onProgress,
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
