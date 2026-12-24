// Rerolls (Enlightened of Lyra): one die at a time, seeing each result before deciding on the next.
//
// A roll is known by how many dice of each kind show each result. Because the roll-to-gamble transition graph
// is identical across every reroll count `after = 1..R` and every enemy state with the same shield thresholds,
// we build ONE factored single-layer RerollTemplate per (weapon signature, thresholds), and bind it to each
// enemyIdx once via a tiny RerollTree holding only `roll -> outcome` mappings.
//
// Evaluating a reroll layer then factors across die kinds: each kind sweeps a tiny L1-resident kept-state
// buffer (or a direct 2-tap filter when a die has 2 faces), with zero per-state allocations.
import { categoryProbabilities } from './dice';
import { RIFT_FACES, riftDice, type SelfTable } from './rift';
import type { FlatGroup, HitEngine, HitTrieNode, HitType, SideCodec, SideIdx } from './state';
import { DIE_DAMAGE, type DieColour, type Side } from './types';

/** Colours ordered by descending damage so trie walks match HitEngine's canonical (damage desc, maxShield asc) order. */
const CANONICAL_COLOURS: readonly DieColour[] = ['red', 'blue', 'orange', 'yellow'];

interface Result {
  p: number;
  damage: number;
  maxShield: number;
  /** Hits this one die gives. */
  hits: number;
  self: number;
}

export interface DieKind {
  count: number;
  nFaces: number;
  faceP: Float64Array;
  faceDamage: Int32Array;
  faceMaxShield: Int32Array;
  faceHits: Int32Array;
  faceHitKey: Int32Array;
  faceHitType: Int32Array;
  faceSelf: Int32Array;
  nComp: number;
  nKept: number;
  stride: number;
  outer: number;
  compProb: Float64Array;
  compSelf: Int32Array;
  compCounts: Uint8Array;
  /** For kept composition gk (0..nKept-1) and face f (0..nFaces-1): composition index in 0..nComp-1. */
  addFace: Int32Array;
  /** When !anyDie: unique kept composition index when rerolling worst non-top die, or -1 if all top. */
  dropOne: Int32Array;
  /** When anyDie: kept composition indices obtainable by dropping 1 die from composition c. */
  dropOff: Int32Array;
  dropList: Int32Array;
}

/** Shared single-layer roll/gamble structure for one (weapon signature, thresholds, anyDie). */
export interface RerollTemplate {
  readonly anyDie: boolean;
  readonly hasMissRoll: boolean;
  readonly canonicalTrie: boolean;
  readonly kinds: DieKind[];
  readonly hitTypes: HitType[];
  readonly nRolls: number;
  readonly rollProb: Float64Array;
  readonly pMiss: number;
  /** Approximate operations per single layer evaluation (for Work accounting). */
  readonly layerWork: number;
}

/** Outcome binding of a RerollTemplate for one enemy position, shared across all reroll counts 1..maxR. */
export interface RerollTree {
  readonly template: RerollTemplate;
  readonly enemyIdx: number;
  /** Probability of a first roll that does nothing (0 when anyDie). */
  readonly pMiss: number;
  /** Outcome index in 0..nOutcomes-1 for each roll r in 0..nRolls-1. */
  readonly rollOutcome: Int32Array;
  readonly nOutcomes: number;
  readonly outcomeSelf: Int32Array;
  readonly outcomeOff: Int32Array;
  readonly outcomeEnemies: Int32Array;
}

const logFactCache: number[] = [0];
function logFact(n: number): number[] {
  while (logFactCache.length <= n) {
    const i = logFactCache.length;
    logFactCache.push(logFactCache[i - 1] + Math.log(i));
  }
  return logFactCache;
}

function buildDieKind(
  count: number,
  faces: Result[],
  hitTypeOf: (r: Result) => number,
  anyDie: boolean,
): DieKind {
  const F = faces.length;
  const faceP = new Float64Array(F);
  const faceDamage = new Int32Array(F);
  const faceMaxShield = new Int32Array(F);
  const faceHits = new Int32Array(F);
  const faceHitKey = new Int32Array(F);
  const faceHitType = new Int32Array(F);
  const faceSelf = new Int32Array(F);
  const logFaceP = new Float64Array(F);
  for (let f = 0; f < F; f++) {
    const r = faces[f];
    faceP[f] = r.p;
    logFaceP[f] = Math.log(r.p);
    faceDamage[f] = r.damage;
    faceMaxShield[f] = r.maxShield;
    faceHits[f] = r.hits;
    faceHitKey[f] = (r.damage << 16) | (r.maxShield + 32768);
    faceHitType[f] = r.hits > 0 ? hitTypeOf(r) : -1;
    faceSelf[f] = r.self;
  }

  const lf = logFact(count);
  const base = count + 1;
  const useIntKey = F <= 1 || base ** (F - 1) < 1e15;
  const keyOf = (arr: number[]): number | string => {
    if (!useIntKey) return arr.join(',');
    let k = 0;
    for (let f = 0; f < F - 1; f++) k = k * base + arr[f];
    return k;
  };

  // Enumerate compositions with face 0 descending so [count, 0, ..., 0] is ALWAYS index 0.
  const enumerate = (total: number) => {
    const comps: number[][] = [];
    const probs: number[] = [];
    const map = new Map<number | string, number>();
    const cur = new Array<number>(F).fill(0);
    const rec = (f: number, left: number, lp: number) => {
      if (f === F - 1) {
        cur[f] = left;
        const idx = comps.length;
        comps.push(cur.slice());
        probs.push(Math.exp(lp + left * logFaceP[f] - lf[left]));
        map.set(keyOf(cur), idx);
        return;
      }
      const lpf = logFaceP[f];
      for (let n = left; n >= 0; n--) {
        cur[f] = n;
        rec(f + 1, left - n, lp + n * lpf - lf[n]);
      }
    };
    rec(0, total, lf[total]);
    return { comps, probs, map };
  };

  const full = enumerate(count);
  const kept = enumerate(count - 1);
  const nComp = full.comps.length;
  const nKept = kept.comps.length;

  const compProb = Float64Array.from(full.probs);
  const compSelf = new Int32Array(nComp);
  const compCounts = new Uint8Array(nComp * F);
  for (let c = 0; c < nComp; c++) {
    const row = full.comps[c];
    let s = 0;
    const off = c * F;
    for (let f = 0; f < F; f++) {
      compCounts[off + f] = row[f];
      s += row[f] * faceSelf[f];
    }
    compSelf[c] = s;
  }

  const addFace = new Int32Array(nKept * F);
  const tmp = new Array<number>(F);
  for (let g = 0; g < nKept; g++) {
    const row = kept.comps[g];
    for (let f = 0; f < F; f++) tmp[f] = row[f];
    const off = g * F;
    for (let f = 0; f < F; f++) {
      tmp[f]++;
      addFace[off + f] = full.map.get(keyOf(tmp))!;
      tmp[f]--;
    }
  }

  const dropOne = new Int32Array(nComp).fill(-1);
  const dropOff = new Int32Array(nComp + 1);
  const dropListArr: number[] = [];
  for (let c = 0; c < nComp; c++) {
    const row = full.comps[c];
    for (let f = 0; f < F; f++) tmp[f] = row[f];
    if (!anyDie) {
      for (let f = 0; f < F - 1; f++) {
        if (tmp[f] > 0) {
          tmp[f]--;
          dropOne[c] = kept.map.get(keyOf(tmp))!;
          tmp[f]++;
          break;
        }
      }
    } else {
      for (let f = 0; f < F; f++) {
        if (tmp[f] > 0) {
          tmp[f]--;
          dropListArr.push(kept.map.get(keyOf(tmp))!);
          tmp[f]++;
        }
      }
    }
    dropOff[c + 1] = dropListArr.length;
  }

  return {
    count,
    nFaces: F,
    faceP,
    faceDamage,
    faceMaxShield,
    faceHits,
    faceHitKey,
    faceHitType,
    faceSelf,
    nComp,
    nKept,
    stride: 1,
    outer: 1,
    compProb,
    compSelf,
    compCounts,
    addFace,
    dropOne,
    dropOff,
    dropList: Int32Array.from(dropListArr),
  };
}

function buildTemplate(
  thresholds: number[],
  group: FlatGroup,
  kind: 'cannons' | 'missiles',
  alive: number,
  splitter: boolean,
  anyDie: boolean,
): RerollTemplate {
  const probs = categoryProbabilities(group.profile.computer, thresholds);
  const top = thresholds[thresholds.length - 1];

  const rawKinds: { count: number; faces: Result[]; isRift: boolean; colour?: DieColour }[] = [];
  for (const colour of CANONICAL_COLOURS) {
    const count = alive * group.profile[kind][colour];
    if (count === 0) continue;
    const split = colour === 'red' && splitter;
    const faces: Result[] = [];
    for (let k = 0; k < probs.length; k++) {
      if (probs[k] <= 0) continue;
      faces.push({
        p: probs[k],
        damage: k === 0 ? 0 : split ? 1 : DIE_DAMAGE[colour],
        maxShield: k === 0 ? 0 : thresholds[k - 1],
        hits: k === 0 ? 0 : split ? DIE_DAMAGE.red : 1,
        self: 0,
      });
    }
    rawKinds.push({ count, faces, isRift: false, colour });
  }
  const nRift = kind === 'cannons' ? alive * riftDice(group.profile) : 0;
  if (nRift > 0) {
    rawKinds.push({
      count: nRift,
      faces: RIFT_FACES.map(([p, damage, self]) => ({ p, damage, maxShield: top, hits: damage > 0 ? 1 : 0, self })),
      isRift: true,
    });
  }

  const hitTypes: HitType[] = [];
  const keyOf = (r: Result) => (r.damage << 16) | (r.maxShield + 32768);
  for (const rk of rawKinds) {
    for (const r of rk.faces) {
      if (r.hits > 0 && !hitTypes.some((t) => t.key === keyOf(r))) {
        hitTypes.push({ damage: r.damage, maxShield: r.maxShield, key: keyOf(r) });
      }
    }
  }
  hitTypes.sort((a, b) => b.damage - a.damage || a.maxShield - b.maxShield);
  const hitTypeOf = (r: Result) => hitTypes.findIndex((t) => t.key === keyOf(r));

  const kinds = rawKinds.map((rk) => buildDieKind(rk.count, rk.faces, hitTypeOf, anyDie));
  let stride = 1;
  for (let k = kinds.length - 1; k >= 0; k--) {
    kinds[k].stride = stride;
    stride *= kinds[k].nComp;
  }
  const nRolls = stride;
  for (let k = 0; k < kinds.length; k++) {
    kinds[k].outer = nRolls / (kinds[k].nComp * kinds[k].stride);
  }

  const rollProb = new Float64Array(nRolls);
  const fillProbs = (k: number, off: number, p: number) => {
    const d = kinds[k];
    const cp = d.compProb;
    if (k === kinds.length - 1) {
      for (let c = 0; c < d.nComp; c++) rollProb[off + c] = p * cp[c];
      return;
    }
    const st = d.stride;
    for (let c = 0; c < d.nComp; c++) fillProbs(k + 1, off + c * st, p * cp[c]);
  };
  if (kinds.length > 0) fillProbs(0, 0, 1);

  const hasMissRoll = !anyDie && kinds.length > 0 && kinds.every((d) => d.faceHits[0] === 0);
  const pMiss = hasMissRoll ? rollProb[0] : 0;

  // Canonical trie walk applies kinds in order red -> blue -> orange -> yellow, matching HitEngine's
  // (damage desc, maxShield asc) order whenever no Rift dice are present and splitter doesn't collide red with yellow.
  const hasRed = rawKinds.some((rk) => rk.colour === 'red');
  const hasYellow = rawKinds.some((rk) => rk.colour === 'yellow');
  const canonicalTrie = nRift === 0 && !(splitter && hasRed && hasYellow);

  let layerWork = nRolls;
  for (const d of kinds) {
    layerWork += d.outer * d.stride * (d.nKept * d.nFaces + d.nComp);
  }

  return { anyDie, hasMissRoll, canonicalTrie, kinds, hitTypes, nRolls, rollProb, pMiss, layerWork };
}

function buildOutcomeTree(engine: HitEngine, template: RerollTemplate, enemyIdx: number): RerollTree {
  const { kinds, hitTypes, nRolls, hasMissRoll, canonicalTrie } = template;
  const K = kinds.length;
  const rollOutcome = new Int32Array(nRolls);
  const outcomeSelf: number[] = [];
  const outcomeOff = [0];
  const outcomeEnemies: number[] = [];

  // Deduplicate outcomes: first by Int32Array reference (almost all hits share trie node refs),
  // then by content key only for newly seen Int32Array refs.
  const keyByRef = new Map<Int32Array, string>();
  const idByKey = new Map<string, number>();
  const idByRefZeroSelf = new Map<Int32Array, number>();
  let wipedZeroId = -1;

  const outcomeId = (self: number, enemies: Int32Array): number => {
    if (self === 0) {
      const fast = idByRefZeroSelf.get(enemies);
      if (fast !== undefined) return fast;
    }
    let eKey = keyByRef.get(enemies);
    if (eKey === undefined) {
      eKey = enemies.length === 1 ? String(enemies[0]) : enemies.join(',');
      keyByRef.set(enemies, eKey);
    }
    const fullKey = self === 0 ? eKey : self + ':' + eKey;
    let id = idByKey.get(fullKey);
    if (id === undefined) {
      id = outcomeSelf.length;
      idByKey.set(fullKey, id);
      outcomeSelf.push(self);
      for (let i = 0; i < enemies.length; i++) outcomeEnemies.push(enemies[i]);
      outcomeOff.push(outcomeEnemies.length);
    }
    if (self === 0) idByRefZeroSelf.set(enemies, id);
    return id;
  };

  if (canonicalTrie) {
    // Direct incremental HitEngine trie walk: steps each die kind once and short-circuits on enemy wipeout [0].
    const root = engine.rootNode(enemyIdx);
    const walk = (k: number, off: number, node: HitTrieNode) => {
      const d = kinds[k];
      const F = d.nFaces;
      const counts = d.compCounts;
      const dmg = d.faceDamage;
      const ms = d.faceMaxShield;
      const hKey = d.faceHitKey;
      const hMult = d.faceHits;
      const isLast = k === K - 1;
      const st = d.stride;

      for (let c = 0; c < d.nComp; c++) {
        let cur = node;
        const cOff = c * F;
        for (let f = 0; f < F; f++) {
          const hm = hMult[f];
          if (hm === 0) continue;
          const cnt = counts[cOff + f];
          if (cnt === 0) continue;
          cur = engine.stepHit(cur, dmg[f], ms[f], hKey[f], cnt * hm);
          if (cur.raw.length === 1 && cur.raw[0] === 0) break;
        }
        const childOff = off + c * st;
        if (cur.raw.length === 1 && cur.raw[0] === 0) {
          if (wipedZeroId < 0) wipedZeroId = outcomeId(0, engine.finalizeNode(cur));
          if (isLast) rollOutcome[childOff] = wipedZeroId;
          else rollOutcome.fill(wipedZeroId, childOff, childOff + st);
          continue;
        }
        if (isLast) {
          rollOutcome[childOff] = outcomeId(0, engine.finalizeNode(cur));
        } else {
          walk(k + 1, childOff, cur);
        }
      }
    };
    walk(0, 0, root);
  } else {
    const hitCounts = new Int32Array(hitTypes.length);
    const rootFinal = engine.finalizeNode(engine.rootNode(enemyIdx));
    const walk = (k: number, off: number, selfAcc: number, totalHits: number) => {
      const d = kinds[k];
      const F = d.nFaces;
      const counts = d.compCounts;
      const hType = d.faceHitType;
      const hMult = d.faceHits;
      const cSelf = d.compSelf;
      const isLast = k === K - 1;
      const st = d.stride;

      for (let c = 0; c < d.nComp; c++) {
        const cOff = c * F;
        let added = 0;
        for (let f = 0; f < F; f++) {
          const ht = hType[f];
          if (ht < 0) continue;
          const cnt = counts[cOff + f];
          if (cnt === 0) continue;
          const h = cnt * hMult[f];
          hitCounts[ht] += h;
          added += h;
        }
        const nextSelf = selfAcc + cSelf[c];
        const nextHits = totalHits + added;
        if (isLast) {
          const enemies = nextHits === 0 ? rootFinal : engine.resolveHitCounts(enemyIdx, hitTypes, hitCounts);
          rollOutcome[off + c] = outcomeId(nextSelf, enemies);
        } else {
          walk(k + 1, off + c * st, nextSelf, nextHits);
        }
        if (added > 0) {
          for (let f = 0; f < F; f++) {
            const ht = hType[f];
            if (ht < 0) continue;
            const cnt = counts[cOff + f];
            if (cnt > 0) hitCounts[ht] -= cnt * hMult[f];
          }
        }
      }
    };
    walk(0, 0, 0, 0);
  }

  // Guarantee outcome 0 is exclusively roll 0's miss outcome when hasMissRoll is true.
  // Since walk visits c = 0 first for all kinds, rollOutcome[0] is already 0.
  if (hasMissRoll && rollOutcome[0] !== 0) {
    throw new Error('Invariant violated: miss roll must map to outcome 0');
  }

  return {
    template,
    enemyIdx,
    pMiss: template.pMiss,
    rollOutcome,
    nOutcomes: outcomeSelf.length,
    outcomeSelf: Int32Array.from(outcomeSelf),
    outcomeOff: Int32Array.from(outcomeOff),
    outcomeEnemies: Int32Array.from(outcomeEnemies),
  };
}

/** Reroll templates and enemy outcome bindings for one battle, built lazily and shared across all reroll counts. */
export class RerollTrees {
  private templates = new Map<string, RerollTemplate>();
  private rowsBySig = new Map<string, (RerollTree | undefined)[] | Map<number, RerollTree>>();
  private cannonRows: (((RerollTree | undefined)[] | Map<number, RerollTree>)[] | null)[];
  private missileRows: (((RerollTree | undefined)[] | Map<number, RerollTree>)[] | null)[];
  private groups: FlatGroup[];
  private codecs: [SideCodec, SideCodec];
  private engines: [HitEngine, HitEngine];
  private sides: [Side, Side];
  private rift: boolean;
  /** Told the number of rolls in each newly bound tree (and template build). */
  private onBuild?: (size: number) => void;

  constructor(
    groups: FlatGroup[],
    codecs: [SideCodec, SideCodec],
    engines: [HitEngine, HitEngine],
    sides: [Side, Side],
    onBuild?: (size: number) => void,
  ) {
    this.groups = groups;
    this.codecs = codecs;
    this.engines = engines;
    this.sides = sides;
    this.rift = groups.some((g) => riftDice(g.profile) > 0);
    this.onBuild = onBuild;

    const makeRows = (kind: 'cannons' | 'missiles') =>
      groups.map((g) => {
        const d = g.profile[kind];
        const r = kind === 'cannons' ? riftDice(g.profile) : 0;
        if (d.yellow === 0 && d.orange === 0 && d.blue === 0 && d.red === 0 && r === 0) return null;
        const ec = codecs[1 - g.side];
        const rows: ((RerollTree | undefined)[] | Map<number, RerollTree>)[] = new Array(g.count + 1);
        for (let alive = 1; alive <= g.count; alive++) {
          const sig = `${g.side}|${kind[0]}|${g.profile.computer}|${alive * d.yellow},${alive * d.orange},${alive * d.blue},${alive * d.red},${alive * r}`;
          let row = this.rowsBySig.get(sig);
          if (!row) {
            row = ec.hasFlatTables ? new Array(ec.size) : new Map();
            this.rowsBySig.set(sig, row);
          }
          rows[alive] = row;
        }
        return rows;
      });
    this.cannonRows = makeRows('cannons');
    this.missileRows = makeRows('missiles');
  }

  /** Only for living ships that have such weapons, and living enemies. Shared across all reroll counts 1..maxR. */
  get(g: number, kind: 'cannons' | 'missiles', alive: number, enemyIdx: number): RerollTree {
    const row = (kind === 'cannons' ? this.cannonRows : this.missileRows)[g]![alive];
    let t = Array.isArray(row) ? row[enemyIdx] : row.get(enemyIdx);
    if (!t) {
      const group = this.groups[g];
      const thresholds = this.codecs[1 - group.side].livingThresholds(enemyIdx);
      const d = group.profile[kind];
      const r = kind === 'cannons' ? riftDice(group.profile) : 0;
      const splitter = !!this.sides[group.side].antimatterSplitter;
      const tKey = `${group.side}|${kind[0]}|${group.profile.computer}|${splitter ? 1 : 0}|${alive * d.yellow},${alive * d.orange},${alive * d.blue},${alive * d.red},${alive * r}|${thresholds.join(',')}`;
      let tmpl = this.templates.get(tKey);
      if (!tmpl) {
        tmpl = buildTemplate(thresholds, group, kind, alive, splitter, this.rift);
        this.templates.set(tKey, tmpl);
        this.onBuild?.(tmpl.layerWork);
      }
      this.onBuild?.(tmpl.nRolls);
      t = buildOutcomeTree(this.engines[group.side], tmpl, enemyIdx);
      if (Array.isArray(row)) row[enemyIdx] = t;
      else row.set(enemyIdx, t);
    }
    return t;
  }
}

// ---------- Playing a tree, for battles without Rift weapons ----------

/** Sweeps all die kinds of `tmpl` from `prev` (after = a-1) to update `cur` (after = a) with best gambles. */
function sweepGamblesMax(tmpl: RerollTemplate, prev: Float64Array, cur: Float64Array, gBuf: Float64Array) {
  const kinds = tmpl.kinds;
  for (let k = 0; k < kinds.length; k++) {
    const d = kinds[k];
    const F = d.nFaces;
    const stride = d.stride;
    const outer = d.outer;
    const block = d.nComp * stride;
    const faceP = d.faceP;

    if (F === 2 && !tmpl.anyDie) {
      // Fast 2-tap filter: comp c has (count - c) misses and c hits; rerolling 1 miss -> c or c+1 hits.
      const p0 = faceP[0];
      const p1 = faceP[1];
      const count = d.count;
      if (stride === 1) {
        for (let o = 0, base = 0; o < outer; o++, base += block) {
          for (let c = 0; c < count; c++) {
            const idx = base + c;
            const v = p0 * prev[idx] + p1 * prev[idx + 1];
            if (v > cur[idx]) cur[idx] = v;
          }
        }
      } else {
        for (let o = 0, oBase = 0; o < outer; o++, oBase += block) {
          for (let i = 0; i < stride; i++) {
            let idx = oBase + i;
            for (let c = 0; c < count; c++, idx += stride) {
              const v = p0 * prev[idx] + p1 * prev[idx + stride];
              if (v > cur[idx]) cur[idx] = v;
            }
          }
        }
      }
      continue;
    }

    const nComp = d.nComp;
    const nKept = d.nKept;
    const addFace = d.addFace;
    const dropOne = d.dropOne;
    if (stride === 1) {
      for (let o = 0, base = 0; o < outer; o++, base += block) {
        for (let g = 0, aOff = 0; g < nKept; g++, aOff += F) {
          let sum = 0;
          for (let f = 0; f < F; f++) sum += faceP[f] * prev[base + addFace[aOff + f]];
          gBuf[g] = sum;
        }
        for (let c = 0; c < nComp; c++) {
          const g = dropOne[c];
          if (g >= 0) {
            const v = gBuf[g];
            if (v > cur[base + c]) cur[base + c] = v;
          }
        }
      }
    } else {
      for (let o = 0, oBase = 0; o < outer; o++, oBase += block) {
        for (let i = 0; i < stride; i++) {
          const base = oBase + i;
          for (let g = 0, aOff = 0; g < nKept; g++, aOff += F) {
            let sum = 0;
            for (let f = 0; f < F; f++) sum += faceP[f] * prev[base + addFace[aOff + f] * stride];
            gBuf[g] = sum;
          }
          for (let c = 0; c < nComp; c++) {
            const g = dropOne[c];
            if (g >= 0) {
              const idx = base + c * stride;
              const v = gBuf[g];
              if (v > cur[idx]) cur[idx] = v;
            }
          }
        }
      }
    }
  }
}

function sweepGamblesMin(tmpl: RerollTemplate, prev: Float64Array, cur: Float64Array, gBuf: Float64Array) {
  const kinds = tmpl.kinds;
  for (let k = 0; k < kinds.length; k++) {
    const d = kinds[k];
    const F = d.nFaces;
    const stride = d.stride;
    const outer = d.outer;
    const block = d.nComp * stride;
    const faceP = d.faceP;

    if (F === 2 && !tmpl.anyDie) {
      const p0 = faceP[0];
      const p1 = faceP[1];
      const count = d.count;
      if (stride === 1) {
        for (let o = 0, base = 0; o < outer; o++, base += block) {
          for (let c = 0; c < count; c++) {
            const idx = base + c;
            const v = p0 * prev[idx] + p1 * prev[idx + 1];
            if (v < cur[idx]) cur[idx] = v;
          }
        }
      } else {
        for (let o = 0, oBase = 0; o < outer; o++, oBase += block) {
          for (let i = 0; i < stride; i++) {
            let idx = oBase + i;
            for (let c = 0; c < count; c++, idx += stride) {
              const v = p0 * prev[idx] + p1 * prev[idx + stride];
              if (v < cur[idx]) cur[idx] = v;
            }
          }
        }
      }
      continue;
    }

    const nComp = d.nComp;
    const nKept = d.nKept;
    const addFace = d.addFace;
    const dropOne = d.dropOne;
    if (stride === 1) {
      for (let o = 0, base = 0; o < outer; o++, base += block) {
        for (let g = 0, aOff = 0; g < nKept; g++, aOff += F) {
          let sum = 0;
          for (let f = 0; f < F; f++) sum += faceP[f] * prev[base + addFace[aOff + f]];
          gBuf[g] = sum;
        }
        for (let c = 0; c < nComp; c++) {
          const g = dropOne[c];
          if (g >= 0) {
            const v = gBuf[g];
            if (v < cur[base + c]) cur[base + c] = v;
          }
        }
      }
    } else {
      for (let o = 0, oBase = 0; o < outer; o++, oBase += block) {
        for (let i = 0; i < stride; i++) {
          const base = oBase + i;
          for (let g = 0, aOff = 0; g < nKept; g++, aOff += F) {
            let sum = 0;
            for (let f = 0; f < F; f++) sum += faceP[f] * prev[base + addFace[aOff + f] * stride];
            gBuf[g] = sum;
          }
          for (let c = 0; c < nComp; c++) {
            const g = dropOne[c];
            if (g >= 0) {
              const idx = base + c * stride;
              const v = gBuf[g];
              if (v < cur[idx]) cur[idx] = v;
            }
          }
        }
      }
    }
  }
}

/**
 * Incremental single-layer DP state for `solveDenseRerolls`: holds only the current and previous roll layers
 * so advancing from `r - 1` to `r` does one layer pass instead of recomputing `0..r-1`.
 */
export class RerollStepper {
  private prev = new Float64Array(64);
  private cur = new Float64Array(64);
  private outVal = new Float64Array(64);
  private gBuf = new Float64Array(64);

  private fit(t: RerollTree) {
    const R = t.template.nRolls;
    if (this.cur.length < R) {
      const cap = R * 2;
      this.prev = new Float64Array(cap);
      this.cur = new Float64Array(cap);
    }
    if (this.outVal.length < t.nOutcomes) this.outVal = new Float64Array(t.nOutcomes * 2);
    let maxKept = 0;
    for (const d of t.template.kinds) if (d.nKept > maxKept) maxKept = d.nKept;
    if (this.gBuf.length < maxKept) this.gBuf = new Float64Array(maxKept * 2);
  }

  /** Initialize layer 0 (after = 0) from V[base0 + enemy]. */
  initZero(t: RerollTree, shooter: SideIdx, V: Float64Array, base0: number) {
    this.fit(t);
    const { nOutcomes, outcomeOff, outcomeEnemies, rollOutcome } = t;
    const outVal = this.outVal;
    if (shooter === 0) {
      for (let o = 0; o < nOutcomes; o++) {
        let k = outcomeOff[o];
        const end = outcomeOff[o + 1];
        let best = V[base0 + outcomeEnemies[k]];
        for (k++; k < end; k++) {
          const v = V[base0 + outcomeEnemies[k]];
          if (v > best) best = v;
        }
        outVal[o] = best;
      }
    } else {
      for (let o = 0; o < nOutcomes; o++) {
        let k = outcomeOff[o];
        const end = outcomeOff[o + 1];
        let best = V[base0 + outcomeEnemies[k]];
        for (k++; k < end; k++) {
          const v = V[base0 + outcomeEnemies[k]];
          if (v < best) best = v;
        }
        outVal[o] = best;
      }
    }
    const cur = this.cur;
    const R = t.template.nRolls;
    for (let r = 0; r < R; r++) cur[r] = outVal[rollOutcome[r]];
  }

  /** Incorporates the now-known keep-miss value into roll 0 before stepping to the next reroll layer. */
  patchMiss(vKeep: number, shooter: SideIdx) {
    if (shooter === 0) {
      if (vKeep > this.cur[0]) this.cur[0] = vKeep;
    } else {
      if (vKeep < this.cur[0]) this.cur[0] = vKeep;
    }
  }

  /**
   * Advances from layer `a - 1` to layer `a`, reading outcomes from V[base + enemy] (skipping outcome 0 = miss).
   * After this call, `missVal` holds the best miss gamble value and `hits` holds the sum over non-miss first rolls.
   */
  missVal = 0;
  hits = 0;

  step(t: RerollTree, shooter: SideIdx, V: Float64Array, base: number) {
    const tmp = this.prev;
    this.prev = this.cur;
    this.cur = tmp;

    const { nOutcomes, outcomeOff, outcomeEnemies, rollOutcome, template } = t;
    const outVal = this.outVal;
    const cur = this.cur;
    const R = template.nRolls;
    const skipMiss = template.hasMissRoll;

    if (shooter === 0) {
      for (let o = skipMiss ? 1 : 0; o < nOutcomes; o++) {
        let k = outcomeOff[o];
        const end = outcomeOff[o + 1];
        let best = V[base + outcomeEnemies[k]];
        for (k++; k < end; k++) {
          const v = V[base + outcomeEnemies[k]];
          if (v > best) best = v;
        }
        outVal[o] = best;
      }
      if (skipMiss) {
        cur[0] = -Infinity;
        for (let r = 1; r < R; r++) cur[r] = outVal[rollOutcome[r]];
      } else {
        for (let r = 0; r < R; r++) cur[r] = outVal[rollOutcome[r]];
      }
      sweepGamblesMax(template, this.prev, cur, this.gBuf);
    } else {
      for (let o = skipMiss ? 1 : 0; o < nOutcomes; o++) {
        let k = outcomeOff[o];
        const end = outcomeOff[o + 1];
        let best = V[base + outcomeEnemies[k]];
        for (k++; k < end; k++) {
          const v = V[base + outcomeEnemies[k]];
          if (v < best) best = v;
        }
        outVal[o] = best;
      }
      if (skipMiss) {
        cur[0] = Infinity;
        for (let r = 1; r < R; r++) cur[r] = outVal[rollOutcome[r]];
      } else {
        for (let r = 0; r < R; r++) cur[r] = outVal[rollOutcome[r]];
      }
      sweepGamblesMin(template, this.prev, cur, this.gBuf);
    }

    this.missVal = skipMiss ? cur[0] : shooter === 0 ? -Infinity : Infinity;
    const rollProb = template.rollProb;
    let sum = 0;
    for (let r = skipMiss ? 1 : 0; r < R; r++) sum += rollProb[r] * cur[r];
    this.hits = sum;
  }
}

/** Full multi-layer evaluation and forward play for one tree (used by sparse solver, missiles, and forward passes). */
export class RerollValues {
  private layers: Float64Array[] = [];
  private outVals: Float64Array[] = [];
  private outEnemies: Int32Array[] = [];
  private gBuf = new Float64Array(64);
  private massCur = new Float64Array(0);
  private massNext = new Float64Array(0);
  private outMass = new Float64Array(0);

  /** Best miss gamble value after the last evaluation (or +/-Infinity if none). */
  missVal = 0;
  /** Expected value of all non-miss first rolls after the last evaluation. */
  hitExp = 0;

  private fit(t: RerollTree, rerolls: number) {
    const R = t.template.nRolls;
    const O = t.nOutcomes;
    while (this.layers.length <= rerolls) {
      this.layers.push(new Float64Array(Math.max(64, R)));
      this.outVals.push(new Float64Array(Math.max(64, O)));
      this.outEnemies.push(new Int32Array(Math.max(64, O)));
    }
    for (let a = 0; a <= rerolls; a++) {
      if (this.layers[a].length < R) this.layers[a] = new Float64Array(R * 2);
      if (this.outVals[a].length < O) {
        this.outVals[a] = new Float64Array(O * 2);
        this.outEnemies[a] = new Int32Array(O * 2);
      }
    }
    let maxKept = 0;
    for (const d of t.template.kinds) if (d.nKept > maxKept) maxKept = d.nKept;
    if (this.gBuf.length < maxKept) this.gBuf = new Float64Array(maxKept * 2);
  }

  /** From a table: V[bases[rerolls left] + enemy position]. */
  fromTable(t: RerollTree, rerolls: number, shooter: SideIdx, V: Float64Array, bases: Int32Array) {
    this.fit(t, rerolls);
    const { nOutcomes, outcomeOff, outcomeEnemies, rollOutcome, template } = t;
    const R = template.nRolls;
    const skipMiss = template.hasMissRoll;

    for (let a = 0; a <= rerolls; a++) {
      const base = bases[a];
      const oVal = this.outVals[a];
      const oEn = this.outEnemies[a];
      const startO = skipMiss && a === rerolls ? 1 : 0;
      if (shooter === 0) {
        for (let o = startO; o < nOutcomes; o++) {
          let k = outcomeOff[o];
          const end = outcomeOff[o + 1];
          let bestE = outcomeEnemies[k];
          let best = V[base + bestE];
          for (k++; k < end; k++) {
            const e = outcomeEnemies[k];
            const v = V[base + e];
            if (v > best) {
              best = v;
              bestE = e;
            }
          }
          oVal[o] = best;
          oEn[o] = bestE;
        }
      } else {
        for (let o = startO; o < nOutcomes; o++) {
          let k = outcomeOff[o];
          const end = outcomeOff[o + 1];
          let bestE = outcomeEnemies[k];
          let best = V[base + bestE];
          for (k++; k < end; k++) {
            const e = outcomeEnemies[k];
            const v = V[base + e];
            if (v < best) {
              best = v;
              bestE = e;
            }
          }
          oVal[o] = best;
          oEn[o] = bestE;
        }
      }

      const cur = this.layers[a];
      if (skipMiss && a === rerolls) {
        cur[0] = shooter === 0 ? -Infinity : Infinity;
        for (let r = 1; r < R; r++) cur[r] = oVal[rollOutcome[r]];
      } else {
        for (let r = 0; r < R; r++) cur[r] = oVal[rollOutcome[r]];
      }
      if (a > 0) {
        if (shooter === 0) sweepGamblesMax(template, this.layers[a - 1], cur, this.gBuf);
        else sweepGamblesMin(template, this.layers[a - 1], cur, this.gBuf);
      }
    }

    const top = this.layers[rerolls];
    this.missVal = skipMiss ? top[0] : shooter === 0 ? -Infinity : Infinity;
    const rollProb = template.rollProb;
    let sum = 0;
    for (let r = skipMiss ? 1 : 0; r < R; r++) sum += rollProb[r] * top[r];
    this.hitExp = sum;
  }

  /** `valueOf` may use other RerollValues, but not this one. */
  fromFunction(t: RerollTree, rerolls: number, shooter: SideIdx, valueOf: (enemy: number, rerollsLeft: number) => number) {
    this.fit(t, rerolls);
    const { nOutcomes, outcomeOff, outcomeEnemies, rollOutcome, template } = t;
    const R = template.nRolls;
    const skipMiss = template.hasMissRoll;

    for (let a = 0; a <= rerolls; a++) {
      const oVal = this.outVals[a];
      const oEn = this.outEnemies[a];
      const startO = skipMiss && a === rerolls ? 1 : 0;
      for (let o = startO; o < nOutcomes; o++) {
        let best = 0;
        let bestE = -1;
        for (let k = outcomeOff[o]; k < outcomeOff[o + 1]; k++) {
          const e = outcomeEnemies[k];
          const v = valueOf(e, a);
          if (bestE < 0 || (shooter === 0 ? v > best : v < best)) {
            best = v;
            bestE = e;
          }
        }
        oVal[o] = best;
        oEn[o] = bestE;
      }

      const cur = this.layers[a];
      if (skipMiss && a === rerolls) {
        cur[0] = shooter === 0 ? -Infinity : Infinity;
        for (let r = 1; r < R; r++) cur[r] = oVal[rollOutcome[r]];
      } else {
        for (let r = 0; r < R; r++) cur[r] = oVal[rollOutcome[r]];
      }
      if (a > 0) {
        if (shooter === 0) sweepGamblesMax(template, this.layers[a - 1], cur, this.gBuf);
        else sweepGamblesMin(template, this.layers[a - 1], cur, this.gBuf);
      }
    }

    const top = this.layers[rerolls];
    this.missVal = skipMiss ? top[0] : shooter === 0 ? -Infinity : Infinity;
    const rollProb = template.rollProb;
    let sum = 0;
    for (let r = skipMiss ? 1 : 0; r < R; r++) sum += rollProb[r] * top[r];
    this.hitExp = sum;
  }

  /**
   * Plays the tree with these values, `mass` times. A first roll that does nothing is played only when
   * `takeMiss` is true (it takes its best gamble); pass false when it is kept.
   */
  play(
    t: RerollTree,
    rerolls: number,
    shooter: SideIdx,
    mass: number,
    takeMiss: boolean,
    emit: (enemy: number, rerollsLeft: number, mass: number) => void,
  ) {
    const { template, rollOutcome, nOutcomes } = t;
    const { kinds, nRolls: R, rollProb, hasMissRoll } = template;
    const K = kinds.length;
    if (this.massCur.length < R) {
      this.massCur = new Float64Array(R * 2);
      this.massNext = new Float64Array(R * 2);
    }
    if (this.outMass.length < nOutcomes) this.outMass = new Float64Array(nOutcomes * 2);

    let mCur = this.massCur;
    let mNext = this.massNext;
    const oMass = this.outMass;
    mCur.fill(0, 0, R);
    mNext.fill(0, 0, R);

    // Push initial miss roll directly to layer (rerolls - 1) if taking its best gamble.
    if (takeMiss && hasMissRoll && template.pMiss > 0) {
      const prev = this.layers[rerolls - 1];
      let best = shooter === 0 ? -Infinity : Infinity;
      let bestK = -1;
      let bestG = -1;
      for (let k = 0; k < K; k++) {
        const d = kinds[k];
        const g = d.dropOne[0];
        if (g < 0) continue;
        const F = d.nFaces;
        const aOff = g * F;
        const st = d.stride;
        let v = 0;
        for (let f = 0; f < F; f++) v += d.faceP[f] * prev[d.addFace[aOff + f] * st];
        if (bestK < 0 || (shooter === 0 ? v > best : v < best)) {
          best = v;
          bestK = k;
          bestG = g;
        }
      }
      if (bestK >= 0) {
        const d = kinds[bestK];
        const m = mass * template.pMiss;
        const aOff = bestG * d.nFaces;
        const st = d.stride;
        for (let f = 0; f < d.nFaces; f++) mNext[d.addFace[aOff + f] * st] += m * d.faceP[f];
      }
    }

    for (let r = hasMissRoll ? 1 : 0; r < R; r++) mCur[r] = mass * rollProb[r];

    for (let a = rerolls; a >= 1; a--) {
      const prev = this.layers[a - 1];
      const oVal = this.outVals[a];
      const oEn = this.outEnemies[a];
      oMass.fill(0, 0, nOutcomes);

      for (let r = 0; r < R; r++) {
        const m = mCur[r];
        if (m === 0) continue;
        const o = rollOutcome[r];
        let best = oVal[o];
        let takeK = -1;
        let takeG = -1;
        let takeBase = 0;

        for (let k = 0; k < K; k++) {
          const d = kinds[k];
          const st = d.stride;
          const c = Math.floor(r / st) % d.nComp;
          const g = d.dropOne[c];
          if (g < 0) continue;
          const rBase = r - c * st;
          const F = d.nFaces;
          const aOff = g * F;
          let v = 0;
          for (let f = 0; f < F; f++) v += d.faceP[f] * prev[rBase + d.addFace[aOff + f] * st];
          if (shooter === 0 ? v > best + 1e-15 : v < best - 1e-15) {
            best = v;
            takeK = k;
            takeG = g;
            takeBase = rBase;
          }
        }

        if (takeK >= 0) {
          const d = kinds[takeK];
          const F = d.nFaces;
          const aOff = takeG * F;
          const st = d.stride;
          for (let f = 0; f < F; f++) mNext[takeBase + d.addFace[aOff + f] * st] += m * d.faceP[f];
        } else {
          oMass[o] += m;
        }
      }

      for (let o = 0; o < nOutcomes; o++) if (oMass[o] > 0) emit(oEn[o], a, oMass[o]);

      const tmp = mCur;
      mCur = mNext;
      mNext = tmp;
      mNext.fill(0, 0, R);
    }

    // Layer 0: every remaining roll is kept.
    oMass.fill(0, 0, nOutcomes);
    const oEn0 = this.outEnemies[0];
    for (let r = 0; r < R; r++) if (mCur[r] > 0) oMass[rollOutcome[r]] += mCur[r];
    for (let o = 0; o < nOutcomes; o++) if (oMass[o] > 0) emit(oEn0[o], 0, oMass[o]);
  }
}

// ---------- Playing a tree in the repair solver, where draws are possible and positions are numbered as a whole ----------

/** Where the activation starts: position = base + own * ownStep + enemy * enemyStep, less `spent` for every reroll used. */
export interface RerollPlace {
  base: number;
  own: number;
  ownStep: number;
  enemyStep: number;
  spent: number;
  rerolls: number;
  self: SelfTable | null;
}

/** A choice must gain more than this to be preferred. */
const GAIN = 1e-14;

/** Packs (die kind k, kept composition index g) into a single non-negative integer. */
const packMove = (k: number, g: number) => (k << 20) | g;
const moveKind = (code: number) => code >>> 20;
const moveKept = (code: number) => code & 0xfffff;

/** The chances to win from every part of a tree, and the choices made. Can be used for one tree after another. */
export class RerollOdds {
  private layerA: Float64Array[] = [];
  private layerD: Float64Array[] = [];
  private layerTake: Int32Array[] = [];
  private outA: Float64Array[] = [];
  private outD: Float64Array[] = [];
  private outTo: Int32Array[] = [];
  /** Whether each outcome has any position in the present block (at after = rerolls). */
  outcomeStays = new Uint8Array(64);
  /** Top-layer (after = rerolls) best gamble for each roll r, or -1 if none. */
  topGambleCode = new Int32Array(64);
  topGambleA = new Float64Array(64);
  topGambleD = new Float64Array(64);
  /** Top-layer (after = rerolls) node values. */
  nodeA: Float64Array = new Float64Array(64);
  nodeD: Float64Array = new Float64Array(64);

  private gBufA = new Float64Array(64);
  private gBufD = new Float64Array(64);
  private massCur = new Float64Array(0);
  private massNext = new Float64Array(0);
  private outMass = new Float64Array(0);

  /** Options compared by the last evaluation. */
  compared = 0;

  private fit(t: RerollTree, rerolls: number) {
    const R = t.template.nRolls;
    const O = t.nOutcomes;
    while (this.layerA.length <= rerolls) {
      this.layerA.push(new Float64Array(Math.max(64, R)));
      this.layerD.push(new Float64Array(Math.max(64, R)));
      this.layerTake.push(new Int32Array(Math.max(64, R)));
      this.outA.push(new Float64Array(Math.max(64, O)));
      this.outD.push(new Float64Array(Math.max(64, O)));
      this.outTo.push(new Int32Array(Math.max(64, O)));
    }
    for (let a = 0; a <= rerolls; a++) {
      if (this.layerA[a].length < R) {
        const cap = R * 2;
        this.layerA[a] = new Float64Array(cap);
        this.layerD[a] = new Float64Array(cap);
        this.layerTake[a] = new Int32Array(cap);
      }
      if (this.outA[a].length < O) {
        const cap = O * 2;
        this.outA[a] = new Float64Array(cap);
        this.outD[a] = new Float64Array(cap);
        this.outTo[a] = new Int32Array(cap);
      }
    }
    if (this.outcomeStays.length < O) this.outcomeStays = new Uint8Array(O * 2);
    if (this.topGambleCode.length < R) {
      const cap = R * 2;
      this.topGambleCode = new Int32Array(cap);
      this.topGambleA = new Float64Array(cap);
      this.topGambleD = new Float64Array(cap);
    }
    let maxKept = 0;
    for (const d of t.template.kinds) if (d.nKept > maxKept) maxKept = d.nKept;
    if (this.gBufA.length < maxKept) {
      this.gBufA = new Float64Array(maxKept * 2);
      this.gBufD = new Float64Array(maxKept * 2);
    }
  }

  /** `D` is null without draws: the defender then gets what the attacker doesn't. `memberOf` may be null (missiles). */
  evaluate(t: RerollTree, shooter: SideIdx, A: Float64Array, D: Float64Array | null, at: RerollPlace, memberOf: Int32Array | null) {
    const rerolls = at.rerolls;
    this.fit(t, rerolls);
    const { template, rollOutcome, nOutcomes, outcomeSelf, outcomeOff, outcomeEnemies } = t;
    const R = template.nRolls;
    const kinds = template.kinds;
    this.compared = (rerolls + 1) * outcomeEnemies.length + rerolls * template.layerWork;

    const one = [0];
    for (let a = 0; a <= rerolls; a++) {
      const base = at.base - (rerolls - a) * at.spent;
      const mayStay = memberOf !== null && a === rerolls;
      const oA = this.outA[a];
      const oD = this.outD[a];
      const oTo = this.outTo[a];

      for (let o = 0; o < nOutcomes; o++) {
        const self = outcomeSelf[o];
        const enc = self === 0 ? at.own : at.self!.single[at.own * at.self!.stride + self];
        let owns: ArrayLike<number> = one;
        if (enc >= 0) one[0] = enc;
        else owns = at.self!.multi[-enc - 1];
        let stays = 0;
        let to = -1;
        let bestA = 0;
        let bestD = 0;
        for (let oi = 0; oi < owns.length; oi++) {
          const row = base + owns[oi] * at.ownStep;
          for (let k = outcomeOff[o], end = outcomeOff[o + 1]; k < end; k++) {
            const p = row + outcomeEnemies[k] * at.enemyStep;
            if (mayStay && memberOf[p] > 0) stays = 1;
            const ka = A[p];
            const kd = D ? D[p] : 1 - ka;
            if (to < 0 || (shooter === 0 ? ka > bestA + GAIN || (ka >= bestA - GAIN && kd < bestD - GAIN) : kd > bestD + GAIN || (kd >= bestD - GAIN && ka < bestA - GAIN))) {
              to = p;
              bestA = ka;
              bestD = kd;
            }
          }
        }
        oTo[o] = to;
        oA[o] = bestA;
        oD[o] = bestD;
        if (mayStay) this.outcomeStays[o] = stays;
      }

      const curA = this.layerA[a];
      const curD = this.layerD[a];
      const curTake = this.layerTake[a];
      for (let r = 0; r < R; r++) {
        const o = rollOutcome[r];
        curA[r] = oA[o];
        curD[r] = oD[o];
        curTake[r] = -1;
      }

      if (a === 0) continue;

      const prevA = this.layerA[a - 1];
      const prevD = this.layerD[a - 1];
      const isTop = a === rerolls;
      const topCode = this.topGambleCode;
      const topA = this.topGambleA;
      const topD = this.topGambleD;
      if (isTop) topCode.fill(-1, 0, R);

      const gBufA = this.gBufA;
      const gBufD = this.gBufD;

      for (let k = 0; k < kinds.length; k++) {
        const d = kinds[k];
        const F = d.nFaces;
        const nComp = d.nComp;
        const nKept = d.nKept;
        const stride = d.stride;
        const outer = d.outer;
        const block = nComp * stride;
        const faceP = d.faceP;
        const addFace = d.addFace;

        for (let o = 0, oBase = 0; o < outer; o++, oBase += block) {
          for (let i = 0; i < stride; i++) {
            const rBase = oBase + i;
            for (let g = 0, aOff = 0; g < nKept; g++, aOff += F) {
              let sa = 0;
              let sd = 0;
              for (let f = 0; f < F; f++) {
                const p = faceP[f];
                const idx = rBase + addFace[aOff + f] * stride;
                sa += p * prevA[idx];
                sd += p * prevD[idx];
              }
              gBufA[g] = sa;
              gBufD[g] = sd;
            }

            if (!template.anyDie) {
              const dropOne = d.dropOne;
              for (let c = 0; c < nComp; c++) {
                const g = dropOne[c];
                if (g < 0) continue;
                const r = rBase + c * stride;
                const ga = gBufA[g];
                const gd = gBufD[g];
                const code = packMove(k, g);
                if (isTop) {
                  if (topCode[r] < 0 || this.prefers(shooter, ga, gd, topA[r], topD[r])) {
                    topCode[r] = code;
                    topA[r] = ga;
                    topD[r] = gd;
                  }
                }
                if (this.prefers(shooter, ga, gd, curA[r], curD[r])) {
                  curA[r] = ga;
                  curD[r] = gd;
                  curTake[r] = code;
                }
              }
            } else {
              const dropOff = d.dropOff;
              const dropList = d.dropList;
              for (let c = 0; c < nComp; c++) {
                const r = rBase + c * stride;
                for (let di = dropOff[c], dend = dropOff[c + 1]; di < dend; di++) {
                  const g = dropList[di];
                  const ga = gBufA[g];
                  const gd = gBufD[g];
                  const code = packMove(k, g);
                  if (isTop) {
                    if (topCode[r] < 0 || this.prefers(shooter, ga, gd, topA[r], topD[r])) {
                      topCode[r] = code;
                      topA[r] = ga;
                      topD[r] = gd;
                    }
                  }
                  if (this.prefers(shooter, ga, gd, curA[r], curD[r])) {
                    curA[r] = ga;
                    curD[r] = gd;
                    curTake[r] = code;
                  }
                }
              }
            }
          }
        }
      }
    }

    this.nodeA = this.layerA[rerolls];
    this.nodeD = this.layerD[rerolls];
  }

  private prefers(shooter: SideIdx, a: number, d: number, a0: number, d0: number): boolean {
    return shooter === 0 ? a > a0 + GAIN || (a >= a0 - GAIN && d < d0 - GAIN) : d > d0 + GAIN || (d >= d0 - GAIN && a < a0 - GAIN);
  }

  private ensureMass(t: RerollTree) {
    const R = t.template.nRolls;
    const O = t.nOutcomes;
    if (this.massCur.length < R) {
      this.massCur = new Float64Array(R * 2);
      this.massNext = new Float64Array(R * 2);
    }
    if (this.outMass.length < O) this.outMass = new Float64Array(O * 2);
    this.massCur.fill(0, 0, R);
    this.massNext.fill(0, 0, R);
  }

  /** Pushes mass of a top-layer roll `r` taking its best gamble into layer `rerolls - 1`. */
  private pushMove(t: RerollTree, r: number, code: number, m: number, dst: Float64Array) {
    const d = t.template.kinds[moveKind(code)];
    const g = moveKept(code);
    const st = d.stride;
    const c = Math.floor(r / st) % d.nComp;
    const rBase = r - c * st;
    const F = d.nFaces;
    const aOff = g * F;
    const addFace = d.addFace;
    const faceP = d.faceP;
    for (let f = 0; f < F; f++) dst[rBase + addFace[aOff + f] * st] += m * faceP[f];
  }

  /**
   * Forward pass after `evaluate`:
   * - `seedTop(addNode, addTopGamble)` seeds mass at layer `rerolls` (`addNode(r, m)`) and/or open-roll gambles
   *   entering layer `rerolls - 1` (`addTopGamble(r, m)` where roll `r` took its `topGambleCode[r]`).
   */
  play(
    t: RerollTree,
    rerolls: number,
    seedTop: (addNode: (r: number, m: number) => void, addTopGamble: (r: number, m: number) => void) => void,
    emit: (position: number, mass: number) => void,
  ) {
    this.ensureMass(t);
    const { template, rollOutcome, nOutcomes } = t;
    const R = template.nRolls;
    let mCur = this.massCur;
    let mNext = this.massNext;
    const oMass = this.outMass;

    seedTop(
      (r, m) => {
        if (m > 0) mCur[r] += m;
      },
      (r, m) => {
        if (m > 0) this.pushMove(t, r, this.topGambleCode[r], m, mNext);
      },
    );

    for (let a = rerolls; a >= 1; a--) {
      const take = this.layerTake[a];
      const oTo = this.outTo[a];
      oMass.fill(0, 0, nOutcomes);
      for (let r = 0; r < R; r++) {
        const m = mCur[r];
        if (m === 0) continue;
        const code = take[r];
        if (code >= 0) this.pushMove(t, r, code, m, mNext);
        else oMass[rollOutcome[r]] += m;
      }
      for (let o = 0; o < nOutcomes; o++) if (oMass[o] > 0) emit(oTo[o], oMass[o]);

      const tmp = mCur;
      mCur = mNext;
      mNext = tmp;
      mNext.fill(0, 0, R);
    }

    oMass.fill(0, 0, nOutcomes);
    const oTo0 = this.outTo[0];
    for (let r = 0; r < R; r++) if (mCur[r] > 0) oMass[rollOutcome[r]] += mCur[r];
    for (let o = 0; o < nOutcomes; o++) if (oMass[o] > 0) emit(oTo0[o], oMass[o]);
  }

  /** Captures the choices made by the last `evaluate` call so they can be replayed after A/D are overwritten (missiles). */
  snapshot(t: RerollTree, rerolls: number): RerollSnapshot {
    const R = t.template.nRolls;
    const O = t.nOutcomes;
    const take: Int32Array[] = new Array(rerolls + 1);
    const to: Int32Array[] = new Array(rerolls + 1);
    for (let a = 0; a <= rerolls; a++) {
      to[a] = this.outTo[a].slice(0, O);
      if (a > 0) take[a] = this.layerTake[a].slice(0, R);
    }
    return { take, to };
  }

  /** Replays all first rolls of a missile activation from a saved snapshot. */
  playSnapshot(t: RerollTree, rerolls: number, snap: RerollSnapshot, mass: number, emit: (position: number, mass: number) => void) {
    this.ensureMass(t);
    const { template, rollOutcome, nOutcomes } = t;
    const R = template.nRolls;
    const rp = template.rollProb;
    let mCur = this.massCur;
    let mNext = this.massNext;
    const oMass = this.outMass;
    for (let r = 0; r < R; r++) mCur[r] = mass * rp[r];

    for (let a = rerolls; a >= 1; a--) {
      const take = snap.take[a];
      const oTo = snap.to[a];
      oMass.fill(0, 0, nOutcomes);
      for (let r = 0; r < R; r++) {
        const m = mCur[r];
        if (m === 0) continue;
        const code = take[r];
        if (code >= 0) this.pushMove(t, r, code, m, mNext);
        else oMass[rollOutcome[r]] += m;
      }
      for (let o = 0; o < nOutcomes; o++) if (oMass[o] > 0) emit(oTo[o], oMass[o]);

      const tmp = mCur;
      mCur = mNext;
      mNext = tmp;
      mNext.fill(0, 0, R);
    }

    oMass.fill(0, 0, nOutcomes);
    const oTo0 = snap.to[0];
    for (let r = 0; r < R; r++) if (mCur[r] > 0) oMass[rollOutcome[r]] += mCur[r];
    for (let o = 0; o < nOutcomes; o++) if (oMass[o] > 0) emit(oTo0[o], oMass[o]);
  }
}

export interface RerollSnapshot {
  take: Int32Array[];
  to: Int32Array[];
}
