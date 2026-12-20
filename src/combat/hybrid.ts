// Rao-Blackwellized hybrid Monte Carlo fallback for battles exceeding the exact state limit.
//
// Combines three variance-reduction techniques in pure TypeScript:
// 1. Stratified first activation: enumerates the exact roll distribution of the first firing
//    group and stratifies trials across outcomes (eliminating opening-volley variance).
// 2. Antithetic variate pairing: pairs every trial (u) with its antithetic twin (1 - u -> face 7 - f)
//    so hot/cold dice cancel across pair averages, with an exact unbiased stratified 95% CI.
// 3. Rao-Blackwellized exact endgame table: pre-solves a capped dense exact DP table (~150k states,
//    ~15-25 ms) and replaces the remainder of each trial with the exact optimal win probability
//    V(s0, s1, r0, r1, j) as soon as the living fleets shrink within the table's caps.

import { categoryProbabilities, compositions } from './dice';
import { buildRiftEndgameTable, hasRift, riftDice, type RiftEndgameTable } from './rift';
import { buildEndgameTable, type EndgameTable, type SolveOptions } from './solver';
import { hasDice, reachableDamages, sideHitDamages, type SideIdx } from './state';
import {
  DIE_COLOURS,
  DIE_DAMAGE,
  type Battle,
  type BattleResult,
  type CombatProfile,
  type DiceCounts,
  type SurvivorOutcome,
} from './types';

const DEFAULT_MC_SAMPLES = 20_000;
const ENDGAME_STATE_BUDGET = 250_000;
const ENDGAME_RIFT_BUDGET = 25_000;
const MAX_FIRST_STRATA = 128;

const hasCannon = (p: CombatProfile): boolean => hasDice(p.cannons) || riftDice(p) > 0;

interface SimGroup {
  side: SideIdx;
  origIndex: number;
  profile: CombatProfile;
  count: number;
  threat: number;
}

interface SimHit {
  damage: number;
  maxShield: number;
}

function multisetCount(count: number, numDamages: number): number {
  const n = count + numDamages;
  const k = Math.min(count, numDamages);
  let res = 1;
  for (let i = 1; i <= k; i++) res = (res * (n - k + i)) / i;
  return Math.round(res);
}

/** Choose per-group ship caps so the capped engagement table fits comfortably in `budget` states. */
function chooseEndgameCaps(battle: Battle, budget: number, isRift: boolean): [number[], number[]] | null {
  const dmgTo0 = sideHitDamages(battle.defender, 'all');
  const dmgTo1 = sideHitDamages(battle.attacker, 'all');
  const can0 = sideHitDamages(battle.defender, 'cannons');
  const can1 = sideHitDamages(battle.attacker, 'cannons');
  if (!isRift && (can0.length === 0 || can1.length === 0)) return null;
  if (isRift && can0.length === 0 && can1.length === 0) return null;

  const caps: [number[], number[]] = [
    battle.attacker.groups.map((g) => g.count),
    battle.defender.groups.map((g) => g.count),
  ];
  const groupDmg = (enemyDmg: number[], p: CombatProfile) =>
    riftDice(p) > 0 && !enemyDmg.includes(1) ? [1, ...enemyDmg].sort((a, b) => a - b) : enemyDmg;
  const dLens: [number[], number[]] = [
    battle.attacker.groups.map((g) => {
      const dm = groupDmg(dmgTo0, g.profile);
      return dm.length === 0 ? 1 : reachableDamages(g.profile.hull, dm).length;
    }),
    battle.defender.groups.map((g) => {
      const dm = groupDmg(dmgTo1, g.profile);
      return dm.length === 0 ? 1 : reachableDamages(g.profile.hull, dm).length;
    }),
  ];
  const nR = ((battle.attacker.rerolls ?? 0) + 1) * ((battle.defender.rerolls ?? 0) + 1);

  const estimateSlots = (): number => {
    let s0 = 1;
    let s1 = 1;
    let ne = 0;
    for (let i = 0; i < caps[0].length; i++) {
      if (caps[0][i] <= 0) continue;
      s0 *= multisetCount(caps[0][i], dLens[0][i]);
      if (hasCannon(battle.attacker.groups[i].profile)) ne++;
    }
    for (let i = 0; i < caps[1].length; i++) {
      if (caps[1][i] <= 0) continue;
      s1 *= multisetCount(caps[1][i], dLens[1][i]);
      if (hasCannon(battle.defender.groups[i].profile)) ne++;
    }
    if (ne === 0) return Infinity;
    return isRift ? s0 * s1 : s0 * s1 * nR * ne;
  };

  // Greedily shrink whichever group contributes the largest multiset factor, keeping >= 1 per active group.
  while (estimateSlots() > budget) {
    let bestSide: SideIdx = 0;
    let bestIdx = -1;
    let bestFactor = 0;
    for (const s of [0, 1] as const) {
      for (let i = 0; i < caps[s].length; i++) {
        if (caps[s][i] <= 1) continue;
        const factor = multisetCount(caps[s][i], dLens[s][i]);
        if (factor > bestFactor) {
          bestFactor = factor;
          bestSide = s;
          bestIdx = i;
        }
      }
    }
    if (bestIdx === -1) return null; // Even 1 ship per group exceeds budget
    caps[bestSide][bestIdx]--;
  }

  return caps;
}

function expectedGroupThreat(profile: CombatProfile, enemyAvgShield: number, splitter: boolean): number {
  const hf = Math.min(5, Math.max(1, 1 + profile.computer - enemyAvgShield));
  const p = hf / 6;
  let dps = riftDice(profile) * 1.0; // Rift die: (1 + 2 + 3)/6 = 1.0 avg enemy damage, ignores shields
  for (const c of DIE_COLOURS) {
    const n = profile.cannons[c];
    if (n > 0) dps += n * DIE_DAMAGE[c] * p * (c === 'red' && splitter ? 1.15 : 1);
  }
  return Math.max(0.01, dps * (1 + 0.05 * profile.initiative));
}

function mulberry32(seed: number): () => number {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Insert `d` into descending-sorted array `arr` in-place. */
function insertDesc(arr: number[], d: number) {
  let k = arr.length;
  arr.push(d);
  while (k > 0 && arr[k - 1] < d) {
    arr[k] = arr[k - 1];
    k--;
  }
  arr[k] = d;
}

/** Assign hits to enemy groups under the neutral targeting rule (rulebook p. 19). */
function assignNeutralHits(
  enemyGroups: SimGroup[],
  enemyDmg: number[][],
  hits: SimHit[],
) {
  // Sort hits: largest damage first, most constrained shield first.
  hits.sort((a, b) => b.damage - a.damage || a.maxShield - b.maxShield);

  // Build list of enemy group indices ordered by size descending.
  const bySize = enemyGroups.map((_, i) => i).sort((a, b) => enemyGroups[b].profile.size - enemyGroups[a].profile.size);

  // Assign hits greedily maximizing kills largest-to-smallest, then damage largest-to-smallest.
  const used = new Uint8Array(hits.length);

  // Pass 1: try to kill ships from largest size to smallest.
  for (const g of bySize) {
    const ships = enemyDmg[g];
    const hull = enemyGroups[g].profile.hull;
    const shield = enemyGroups[g].profile.shield;
    while (ships.length > 0) {
      // Most damaged ship needs least damage to kill (index 0 since sorted descending).
      const need = hull + 1 - ships[0];
      // Find smallest subset of available hittable hits summing >= need (prefer exact / minimal waste).
      let singleIdx = -1;
      let singleWaste = Infinity;
      let availSum = 0;
      for (let i = 0; i < hits.length; i++) {
        if (used[i] || hits[i].maxShield < shield) continue;
        availSum += hits[i].damage;
        if (hits[i].damage >= need) {
          const w = hits[i].damage - need;
          if (w < singleWaste) {
            singleWaste = w;
            singleIdx = i;
          }
        }
      }
      if (singleIdx >= 0) {
        used[singleIdx] = 1;
        ships.shift();
        continue;
      }
      if (availSum < need) break;
      // Combine multiple hits (largest first until >= need).
      let rem = need;
      for (let i = 0; i < hits.length && rem > 0; i++) {
        if (used[i] || hits[i].maxShield < shield) continue;
        used[i] = 1;
        rem -= hits[i].damage;
      }
      ships.shift();
    }
  }

  // Pass 2: assign any remaining hits for maximum damage, largest size to smallest.
  for (let i = 0; i < hits.length; i++) {
    if (used[i]) continue;
    const h = hits[i];
    for (const g of bySize) {
      const ships = enemyDmg[g];
      if (ships.length === 0 || enemyGroups[g].profile.shield > h.maxShield) continue;
      const hull = enemyGroups[g].profile.hull;
      const d = ships.shift()! + h.damage;
      if (d <= hull) insertDesc(ships, d);
      break;
    }
  }
}

/** Assign hits to enemy groups under threat-density focus-fire policy for player shooters. */
function assignPlayerHits(
  enemyGroups: SimGroup[],
  enemyDmg: number[][],
  hits: SimHit[],
) {
  hits.sort((a, b) => b.damage - a.damage || a.maxShield - b.maxShield);

  for (let i = 0; i < hits.length; i++) {
    const h = hits[i];
    // Remaining total damage we could still apply to a target with shield s (for multi-hit kill lookahead).
    let bestG = -1;
    let bestShip = -1;
    let bestScore = -1;

    for (let g = 0; g < enemyGroups.length; g++) {
      const ships = enemyDmg[g];
      if (ships.length === 0) continue;
      const prof = enemyGroups[g].profile;
      if (prof.shield > h.maxShield) continue;
      const threat = enemyGroups[g].threat;
      const hull = prof.hull;

      // Consider the most damaged ship (index 0) and any ship killed with less overkill.
      let prevDmg = -1;
      for (let s = 0; s < ships.length; s++) {
        const dmg = ships[s];
        if (dmg === prevDmg) continue;
        prevDmg = dmg;
        const need = hull + 1 - dmg;
        let score: number;
        if (h.damage >= need) {
          // Guaranteed kill! Prefer highest threat per damage spent (minimal waste).
          score = 1000 + (threat * 100) / h.damage - (h.damage - need) * 0.5;
        } else {
          // Partial damage: prefer focusing most-damaged ship of highest threat/HP group.
          const afterNeed = need - h.damage;
          score = (threat * 10) / afterNeed + dmg * 0.2;
        }
        if (score > bestScore) {
          bestScore = score;
          bestG = g;
          bestShip = s;
        }
      }
    }

    if (bestG >= 0) {
      const ships = enemyDmg[bestG];
      const hull = enemyGroups[bestG].profile.hull;
      const nextD = ships[bestShip] + h.damage;
      ships.splice(bestShip, 1);
      if (nextD <= hull) insertDesc(ships, nextD);
    }
  }
}

interface Stratum {
  weight: number;
  /** If non-null, fixed hit counts per colour & category for the first activation. */
  counts: number[][] | null;
  /** If counts is null, tail outcomes with cumulative weights to sample from. */
  tailOutcomes?: { counts: number[][]; cumP: number }[];
}

/** Build exact strata for the very first activation (eliminating opening-volley variance). */
function buildFirstActivationStrata(
  group: SimGroup,
  kind: 'cannons' | 'missiles',
  enemyGroups: SimGroup[],
  numPairs: number,
): { thresholds: number[]; colours: typeof DIE_COLOURS; strata: Stratum[] } | null {
  const thresholds = [...new Set(enemyGroups.map((g) => g.profile.shield))].sort((a, b) => a - b);
  if (thresholds.length === 0) return null;
  const dice = group.profile[kind];
  const colours = DIE_COLOURS.filter((c) => dice[c] > 0);
  const probs = categoryProbabilities(group.profile.computer, thresholds);

  const lists = colours.map((c) => compositions(group.count * dice[c], probs));
  let totalCombs = 1;
  for (const l of lists) totalCombs *= l.length;
  if (totalCombs > 2048) return null;

  const raw: { counts: number[][]; p: number }[] = [];
  const chosen: number[][] = new Array(colours.length);
  const walk = (ci: number, pAcc: number) => {
    const list = lists[ci];
    for (let i = 0; i < list.length; i++) {
      chosen[ci] = list[i].counts;
      if (ci === colours.length - 1) raw.push({ counts: chosen.map((r) => r.slice()), p: pAcc * list[i].p });
      else walk(ci + 1, pAcc * list[i].p);
    }
  };
  walk(0, 1);

  raw.sort((a, b) => b.p - a.p);
  const strata: Stratum[] = [];
  const tail: { counts: number[][]; p: number }[] = [];
  const minP = Math.max(2 / numPairs, 1e-4);

  for (const o of raw) {
    if (strata.length < MAX_FIRST_STRATA - 1 && o.p >= minP) {
      strata.push({ weight: o.p, counts: o.counts });
    } else {
      tail.push(o);
    }
  }
  if (tail.length > 0) {
    let tailW = 0;
    for (const t of tail) tailW += t.p;
    if (tailW > 0) {
      let acc = 0;
      const tailOutcomes = tail.map((t) => {
        acc += t.p / tailW;
        return { counts: t.counts, cumP: acc };
      });
      tailOutcomes[tailOutcomes.length - 1].cumP = 1;
      strata.push({ weight: tailW, counts: null, tailOutcomes });
    }
  }

  return { thresholds, colours, strata };
}

/**
 * Solve an oversized battle via Rao-Blackwellized hybrid Monte Carlo:
 * - Pre-solves a capped exact endgame DP table (~150k states).
 * - Stratifies over the exact distribution of the first activation.
 * - Pairs antithetic variates (face f vs 7 - f) for low variance and unbiased 95% CI.
 */
export function solveHybrid(battle: Battle, opts: SolveOptions = {}): BattleResult {
  const avgShield = (sideGroups: { profile: CombatProfile; count: number }[]) => {
    let sum = 0;
    let cnt = 0;
    for (const g of sideGroups) {
      sum += g.profile.shield * g.count;
      cnt += g.count;
    }
    return cnt > 0 ? sum / cnt : 0;
  };
  const avgS0 = avgShield(battle.attacker.groups);
  const avgS1 = avgShield(battle.defender.groups);

  const attGroups: SimGroup[] = [];
  battle.attacker.groups.forEach((g, i) => {
    if (g.count <= 0) return;
    attGroups.push({
      side: 0,
      origIndex: i,
      profile: g.profile,
      count: g.count,
      threat: expectedGroupThreat(g.profile, avgS1, !!battle.attacker.antimatterSplitter),
    });
  });
  const defGroups: SimGroup[] = [];
  battle.defender.groups.forEach((g, i) => {
    if (g.count <= 0) return;
    defGroups.push({
      side: 1,
      origIndex: i,
      profile: g.profile,
      count: g.count,
      threat: expectedGroupThreat(g.profile, avgS0, !!battle.defender.antimatterSplitter),
    });
  });

  const allGroups: SimGroup[] = [...attGroups, ...defGroups];
  // Canonical firing order: initiative descending, defender wins ties, listed order within a side.
  const order = allGroups
    .map((g, i) => ({ g, i }))
    .sort((a, b) => b.g.profile.initiative - a.g.profile.initiative || b.g.side - a.g.side || a.i - b.i)
    .map((x) => x.i);

  const battleHasRift = hasRift(battle);
  const missileOrder = order.filter((i) => hasDice(allGroups[i].profile.missiles));
  const engageOrder = order.filter((i) => hasCannon(allGroups[i].profile));
  const firingOrder = engageOrder.map(
    (i) => (allGroups[i].side === 0 ? 'Attacker: ' : 'Defender: ') + allGroups[i].profile.label,
  );

  // Map allGroups index -> index within its side's dmg array (origIndex).
  const sideGroups: [SimGroup[], SimGroup[]] = [attGroups, defGroups];
  const sideRiftGroups: [SimGroup[], SimGroup[]] = [
    attGroups.filter((g) => riftDice(g.profile) > 0),
    defGroups.filter((g) => riftDice(g.profile) > 0),
  ];
  const sideSplitter: [boolean, boolean] = [!!battle.attacker.antimatterSplitter, !!battle.defender.antimatterSplitter];
  const sideNeutral: [boolean, boolean] = [battle.attacker.isNeutral, battle.defender.isNeutral];
  const initR0 = battle.attacker.rerolls ?? 0;
  const initR1 = battle.defender.rerolls ?? 0;

  // Step 1: Pre-solve capped exact endgame table for Rao-Blackwellization.
  let endgame: EndgameTable | null = null;
  let riftEndgame: RiftEndgameTable | null = null;
  const budget = battleHasRift ? ENDGAME_RIFT_BUDGET : ENDGAME_STATE_BUDGET;
  const caps = chooseEndgameCaps(battle, budget, battleHasRift);
  if (caps) {
    if (battleHasRift) riftEndgame = buildRiftEndgameTable(battle, caps, budget);
    else endgame = buildEndgameTable(battle, caps, budget);
  }
  const exactStates = riftEndgame ? riftEndgame.states : endgame ? endgame.states : 0;
  if (opts.onProgress && exactStates > 0) opts.onProgress(exactStates);

  // Build mapping from SimGroup arrays to full original-length dmg arrays for endgame lookup.
  const nOrig0 = battle.attacker.groups.length;
  const nOrig1 = battle.defender.groups.length;

  const targetSamples = Math.max(400, opts.mcSamples ?? DEFAULT_MC_SAMPLES);
  const totalPairs = Math.max(200, Math.floor(targetSamples / 2));

  // Step 2: Stratify the very first activation (if non-Rift, no rerolls, and manageable outcome count).
  const firstIsMissile = missileOrder.length > 0;
  const firstIdx = firstIsMissile ? missileOrder[0] : engageOrder.length > 0 ? engageOrder[0] : -1;
  const firstKind: 'cannons' | 'missiles' = firstIsMissile ? 'missiles' : 'cannons';
  const firstShooterRerolls =
    firstIdx >= 0 ? (allGroups[firstIdx].side === 0 ? initR0 : initR1) : 0;
  const firstHasRift = firstIdx >= 0 && !firstIsMissile && riftDice(allGroups[firstIdx].profile) > 0;
  const stratInfo =
    firstIdx >= 0 && firstShooterRerolls === 0 && !firstHasRift
      ? buildFirstActivationStrata(
          allGroups[firstIdx],
          firstKind,
          sideGroups[1 - allGroups[firstIdx].side],
          totalPairs,
        )
      : null;

  const rollFace = (rng: () => number, anti: boolean): number => {
    const f = (rng() * 6) | 0;
    return anti ? 6 - f : 1 + f;
  };

  /** Execute one activation with random dice (or pre-rolled stratified counts for the first shot). */
  const fireGroup = (
    g: SimGroup,
    kind: 'cannons' | 'missiles',
    dmg0: number[][],
    dmg1: number[][],
    rerollsLeft: [number, number],
    rng: () => number,
    anti: boolean,
    fixedCounts?: { counts: number[][]; thresholds: number[]; colours: typeof DIE_COLOURS },
  ) => {
    const shooter = g.side;
    const enemy = (1 - shooter) as SideIdx;
    const myDmg = shooter === 0 ? dmg0 : dmg1;
    const enDmg = enemy === 0 ? dmg0 : dmg1;
    const alive = myDmg[g.origIndex].length;
    if (alive === 0) return;

    const enGroups = sideGroups[enemy];
    const enActiveDmg = enGroups.map((eg) => enDmg[eg.origIndex]);
    let anyEnemy = false;
    let maxEnShield = -Infinity;
    let minEnShield = Infinity;
    for (let i = 0; i < enGroups.length; i++) {
      if (enActiveDmg[i].length > 0) {
        anyEnemy = true;
        const sh = enGroups[i].profile.shield;
        if (sh > maxEnShield) maxEnShield = sh;
        if (sh < minEnShield) minEnShield = sh;
      }
    }
    if (!anyEnemy) return;

    const hits: SimHit[] = [];
    const splitter = sideSplitter[shooter];

    if (fixedCounts) {
      const { counts, thresholds, colours } = fixedCounts;
      for (let c = 0; c < colours.length; c++) {
        const col = colours[c];
        const row = counts[c];
        for (let k = 1; k < row.length; k++) {
          const cnt = row[k];
          if (cnt === 0) continue;
          const ms = thresholds[k - 1];
          if (col === 'red' && splitter) {
            for (let q = 0; q < cnt * DIE_DAMAGE.red; q++) hits.push({ damage: 1, maxShield: ms });
          } else {
            const d = DIE_DAMAGE[col];
            for (let q = 0; q < cnt; q++) hits.push({ damage: d, maxShield: ms });
          }
        }
      }
    } else {
      const dice: DiceCounts = g.profile[kind];
      const comp = g.profile.computer;
      const missedColours: number[] = [];

      // Roll largest damage colours first so Lyra rerolls prioritize higher-damage misses.
      for (let ci = DIE_COLOURS.length - 1; ci >= 0; ci--) {
        const col = DIE_COLOURS[ci];
        const n = alive * dice[col];
        if (n === 0) continue;
        const d = DIE_DAMAGE[col];
        for (let i = 0; i < n; i++) {
          const face = rollFace(rng, anti);
          if (face === 1) {
            if (rerollsLeft[shooter] > 0) missedColours.push(ci);
            continue;
          }
          const maxShield = face === 6 ? maxEnShield : face + comp - 6;
          if (maxShield < minEnShield) {
            if (rerollsLeft[shooter] > 0) missedColours.push(ci);
            continue;
          }
          if (col === 'red' && splitter) {
            for (let q = 0; q < DIE_DAMAGE.red; q++) hits.push({ damage: 1, maxShield });
          } else {
            hits.push({ damage: d, maxShield });
          }
        }
      }

      // Lyra rerolls in opening rounds: reroll highest-damage misses while rerolls remain.
      if (rerollsLeft[shooter] > 0 && missedColours.length > 0) {
        const toReroll = Math.min(rerollsLeft[shooter], missedColours.length);
        rerollsLeft[shooter] -= toReroll;
        for (let i = 0; i < toReroll; i++) {
          const col = DIE_COLOURS[missedColours[i]];
          const face = rollFace(rng, anti);
          if (face === 1) continue;
          const maxShield = face === 6 ? maxEnShield : face + comp - 6;
          if (maxShield < minEnShield) continue;
          if (col === 'red' && splitter) {
            for (let q = 0; q < DIE_DAMAGE.red; q++) hits.push({ damage: 1, maxShield });
          } else {
            hits.push({ damage: DIE_DAMAGE[col], maxShield });
          }
        }
      }
      // Roll Rift dice (if firing cannons): face 1 = self 1; 2-3 = miss; 4 = dmg 1; 5 = dmg 2; 6 = dmg 3 + self 1.
      let selfDmg = 0;
      const nRift = kind === 'cannons' ? alive * riftDice(g.profile) : 0;
      for (let i = 0; i < nRift; i++) {
        const face = rollFace(rng, anti);
        if (face === 1) selfDmg++;
        else if (face === 4) hits.push({ damage: 1, maxShield: maxEnShield });
        else if (face === 5) hits.push({ damage: 2, maxShield: maxEnShield });
        else if (face === 6) {
          hits.push({ damage: 3, maxShield: maxEnShield });
          selfDmg++;
        }
      }

      if (selfDmg > 0) {
        const ownRift = sideRiftGroups[shooter];
        if (ownRift.length > 0) {
          const ownRiftDmg = ownRift.map((rg) => myDmg[rg.origIndex]);
          const selfHits: SimHit[] = new Array(selfDmg);
          for (let i = 0; i < selfDmg; i++) selfHits[i] = { damage: 1, maxShield: 1e9 };
          assignNeutralHits(ownRift, ownRiftDmg, selfHits);
        }
      }
    }

    if (hits.length === 0) return;
    if (sideNeutral[shooter]) assignNeutralHits(enGroups, enActiveDmg, hits);
    else assignPlayerHits(enGroups, enActiveDmg, hits);
  };

  const sideAlive = (dmg: number[][]): boolean => {
    for (let i = 0; i < dmg.length; i++) if (dmg[i].length > 0) return true;
    return false;
  };

  const hasLivingCannons = (dmg0: number[][], dmg1: number[][]): boolean => {
    for (let j = 0; j < engageOrder.length; j++) {
      const g = allGroups[engageOrder[j]];
      const d = g.side === 0 ? dmg0 : dmg1;
      if (d[g.origIndex].length > 0) return true;
    }
    return false;
  };

  const attSurvivors = new Map<string, { survivors: number[]; w: number }>();
  const defSurvivors = new Map<string, { survivors: number[]; w: number }>();
  let totalAttSurvW = 0;
  let totalDefSurvW = 0;

  const recordOutcome = (winner: SideIdx, dmg: number[][], weight: number) => {
    const survivors = dmg.map((ships) => ships.length);
    const key = survivors.join(',');
    const map = winner === 0 ? attSurvivors : defSurvivors;
    const ex = map.get(key);
    if (ex) ex.w += weight;
    else map.set(key, { survivors, w: weight });
    if (winner === 0) totalAttSurvW += weight;
    else totalDefSurvW += weight;
  };

  /** Run a single trial; returns Rao-Blackwellized [attackerWin, defenderWin] pair. */
  const runTrial = (
    pairSeed: number,
    anti: boolean,
    stratumWeight: number,
    firstCounts?: { counts: number[][]; thresholds: number[]; colours: typeof DIE_COLOURS },
  ): [number, number] => {
    const dmg0: number[][] = new Array(nOrig0);
    for (let i = 0; i < nOrig0; i++) dmg0[i] = new Array(battle.attacker.groups[i].count).fill(0);
    const dmg1: number[][] = new Array(nOrig1);
    for (let i = 0; i < nOrig1; i++) dmg1[i] = new Array(battle.defender.groups[i].count).fill(0);
    const rerolls: [number, number] = [initR0, initR1];

    // Synchronized per-(round, group) RNG stream so antithetic twins (face f vs 7 - f)
    // stay lockstep-coupled across rounds even after casualties diverge.
    const actRng = (roundTag: number, gIdx: number) =>
      mulberry32((pairSeed ^ Math.imul(roundTag, 0x9e3779b1) ^ Math.imul(gIdx + 1, 0x85ebca6b)) | 0);

    // Missile phase (roundTag = 0)
    for (let k = 0; k < missileOrder.length; k++) {
      const a0 = sideAlive(dmg0);
      const a1 = sideAlive(dmg1);
      if (!a0 && !a1) return [0, 0];
      if (!a0) {
        recordOutcome(1, dmg1, stratumWeight);
        return [0, 1];
      }
      if (!a1) {
        recordOutcome(0, dmg0, stratumWeight);
        return [1, 0];
      }
      const gIdx = missileOrder[k];
      const g = allGroups[gIdx];
      fireGroup(
        g,
        'missiles',
        dmg0,
        dmg1,
        rerolls,
        actRng(0, gIdx),
        anti,
        firstIsMissile && k === 0 ? firstCounts : undefined,
      );
    }

    const postA0 = sideAlive(dmg0);
    const postA1 = sideAlive(dmg1);
    if (!postA0 && !postA1) return [0, 0];
    if (!postA0) {
      recordOutcome(1, dmg1, stratumWeight);
      return [0, 1];
    }
    if (!postA1) {
      recordOutcome(0, dmg0, stratumWeight);
      return [1, 0];
    }
    if (engageOrder.length === 0 || !hasLivingCannons(dmg0, dmg1)) {
      recordOutcome(1, dmg1, stratumWeight);
      return [0, 1];
    }

    let rbPair: [number, number] | null = null;
    let firstEngageShot = !firstIsMissile && firstCounts !== undefined;

    for (let round = 0; round < 10_000; round++) {
      const roundTag = round + 1;
      for (let j = 0; j < engageOrder.length; j++) {
        const a0 = sideAlive(dmg0);
        const a1 = sideAlive(dmg1);
        if (!a0 && !a1) return rbPair ?? [0, 0];
        if (!a0) {
          recordOutcome(1, dmg1, stratumWeight);
          return rbPair ?? [0, 1];
        }
        if (!a1) {
          recordOutcome(0, dmg0, stratumWeight);
          return rbPair ?? [1, 0];
        }
        if (!hasLivingCannons(dmg0, dmg1)) {
          recordOutcome(1, dmg1, stratumWeight);
          return rbPair ?? [0, 1];
        }

        // Rao-Blackwellization: capture exact optimal win probabilities the instant fleets shrink into the endgame table.
        if (rbPair === null) {
          if (endgame !== null) {
            const exact = endgame.lookup(dmg0, dmg1, rerolls[0], rerolls[1], j);
            if (exact !== null) {
              rbPair = [exact, 1 - exact];
              if (exact === 0) {
                recordOutcome(1, dmg1, stratumWeight);
                return [0, 1];
              }
              if (exact === 1) {
                recordOutcome(0, dmg0, stratumWeight);
                return [1, 0];
              }
            }
          } else if (riftEndgame !== null) {
            const exact = riftEndgame.lookup(dmg0, dmg1, j);
            if (exact !== null) {
              rbPair = exact;
              if (exact[0] === 0 && exact[1] === 1) {
                recordOutcome(1, dmg1, stratumWeight);
                return [0, 1];
              }
              if (exact[0] === 1 && exact[1] === 0) {
                recordOutcome(0, dmg0, stratumWeight);
                return [1, 0];
              }
            }
          }
        }

        const gIdx = engageOrder[j];
        const g = allGroups[gIdx];
        fireGroup(
          g,
          'cannons',
          dmg0,
          dmg1,
          rerolls,
          actRng(roundTag, gIdx),
          anti,
          firstEngageShot ? firstCounts : undefined,
        );
        firstEngageShot = false;
      }
    }

    const a0 = sideAlive(dmg0);
    const a1 = sideAlive(dmg1);
    if (!a0 && !a1) return rbPair ?? [0, 0];
    const attWon = a0 && !a1;
    recordOutcome(attWon ? 0 : 1, attWon ? dmg0 : dmg1, stratumWeight);
    return rbPair ?? (attWon ? [1, 0] : [0, 1]);
  };

  // Step 3: Execute stratified + antithetic trials.
  let seed = (opts.mcSeed ?? 20261220) | 0;
  let attackerWin = 0;
  let defenderWin = 0;
  let totalVar = 0;
  let actualSamples = 0;

  if (stratInfo && stratInfo.strata.length > 0) {
    const { thresholds, colours, strata } = stratInfo;
    const masterRng = mulberry32(seed++);

    for (let s = 0; s < strata.length; s++) {
      const st = strata[s];
      const m = Math.max(2, Math.round(st.weight * totalPairs));
      const sampleW = st.weight / (2 * m);
      let sumZ = 0;
      let sumZ2 = 0;
      let sumD = 0;

      for (let i = 0; i < m; i++) {
        let counts = st.counts;
        if (!counts && st.tailOutcomes) {
          const u = masterRng();
          const to = st.tailOutcomes;
          let lo = 0;
          let hi = to.length - 1;
          while (lo < hi) {
            const mid = (lo + hi) >> 1;
            if (to[mid].cumP < u) lo = mid + 1;
            else hi = mid;
          }
          counts = to[lo].counts;
        }
        const fixed = { counts: counts!, thresholds, colours };
        const pairSeed = (seed = (seed + 0x9e3779b9) | 0);
        const yA = runTrial(pairSeed, false, sampleW, fixed);
        const yB = runTrial(pairSeed, true, sampleW, fixed);
        const z = 0.5 * (yA[0] + yB[0]);
        sumZ += z;
        sumZ2 += z * z;
        sumD += 0.5 * (yA[1] + yB[1]);
      }
      actualSamples += 2 * m;
      const mean = sumZ / m;
      const varZ = Math.max(0, (sumZ2 - sumZ * mean) / (m - 1));
      attackerWin += st.weight * mean;
      defenderWin += st.weight * (sumD / m);
      totalVar += st.weight * st.weight * (varZ / m);
    }
  } else {
    // Unstratified antithetic fallback (when first activation has Rift, >2048 outcomes, or Lyra rerolls).
    const m = totalPairs;
    const sampleW = 1 / (2 * m);
    let sumZ = 0;
    let sumZ2 = 0;
    let sumD = 0;
    for (let i = 0; i < m; i++) {
      const pairSeed = (seed = (seed + 0x9e3779b9) | 0);
      const yA = runTrial(pairSeed, false, sampleW);
      const yB = runTrial(pairSeed, true, sampleW);
      const z = 0.5 * (yA[0] + yB[0]);
      sumZ += z;
      sumZ2 += z * z;
      sumD += 0.5 * (yA[1] + yB[1]);
    }
    actualSamples = 2 * m;
    const mean = sumZ / m;
    const varZ = Math.max(0, (sumZ2 - sumZ * mean) / (m - 1));
    attackerWin = mean;
    defenderWin = sumD / m;
    totalVar = varZ / m;
  }

  attackerWin = Math.min(1, Math.max(0, attackerWin));
  defenderWin = battleHasRift ? Math.min(1 - attackerWin, Math.max(0, defenderWin)) : 1 - attackerWin;
  const drawProb = Math.max(0, 1 - attackerWin - defenderWin);
  const margin95 = 1.96 * Math.sqrt(totalVar);

  // Conditionally scale survivor distributions to match the Rao-Blackwellized win probabilities.
  const outcomes: SurvivorOutcome[] = [];
  if (totalAttSurvW > 0 && attackerWin > 0) {
    const scale = attackerWin / totalAttSurvW;
    for (const { survivors, w } of attSurvivors.values()) {
      outcomes.push({ winner: 'attacker', survivors, probability: w * scale });
    }
  }
  if (totalDefSurvW > 0 && defenderWin > 0) {
    const scale = defenderWin / totalDefSurvW;
    for (const { survivors, w } of defSurvivors.values()) {
      outcomes.push({ winner: 'defender', survivors, probability: w * scale });
    }
  }
  if (drawProb > 1e-12) {
    outcomes.push({ winner: 'draw', survivors: [], probability: drawProb });
  }
  outcomes.sort((a, b) => b.probability - a.probability);

  return {
    attackerWin,
    defenderWin,
    outcomes,
    states: exactStates,
    firingOrder,
    approximate: {
      samples: actualSamples,
      margin95,
      exactEndgameStates: exactStates,
    },
  };
}
