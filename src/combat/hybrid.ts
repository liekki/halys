// Rao-Blackwellized hybrid Monte Carlo fallback for battles exceeding the exact state limit.
//
// Combines three variance-reduction techniques in pure TypeScript:
// 1. Stratified first activation: enumerates the exact roll distribution of the first firing
//    group (including Rift dice openers) and stratifies trials across outcomes.
// 2. Antithetic variate pairing: pairs every trial (u) with its antithetic twin (1 - u -> face 7 - f)
//    so hot/cold dice cancel across pair averages, with an exact unbiased stratified 95% CI.
// 3. Rao-Blackwellized exact endgame table: pre-solves a capped dense exact DP table (~15-40 ms)
//    with zero-allocation integer-trie lookups and replaces the remainder of each trial with the
//    exact optimal win probability V(s0, s1, r0, r1, j) as soon as fleets shrink within table caps.

import { categoryProbabilities, compositions } from './dice';
import { buildRepairEndgame, hasRepair, needsRepairSolver } from './repair';
import { buildRiftEndgameTable, hasCannon, hasRift, riftDice, type RiftEndgameTable } from './rift';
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
const ENDGAME_STATE_BUDGET = 400_000;
const ENDGAME_REPAIR_BUDGET = 150_000;
const ENDGAME_REPAIR_RIFT_BUDGET = 120_000;
const ENDGAME_REPAIR_SMALLEST = 2_000;
const ENDGAME_RIFT_BUDGET = 35_000;
const ENDGAME_RIFT_SMALLEST = 500;
/** The most work for one of these tables with Rift weapons or repair (see Work): about half a second on an M1 Pro. */
const ENDGAME_RIFT_WORK = 5e8;
/** Battles with repair can go on for very long, or for ever: after this many rounds one counts for the defender. */
const REPAIR_MAX_ROUNDS = 200;
/** The share of trials cut off that way that is let pass without widening the margin. */
const CUT_OFF_ALLOWED = 0.001;
const MAX_FIRST_STRATA = 128;
const RIFT_FACE_PROBS = [2 / 6, 1 / 6, 1 / 6, 1 / 6, 1 / 6];

interface SimGroup {
  side: SideIdx;
  origIndex: number;
  profile: CombatProfile;
  count: number;
  threat: number;
}

function multisetCount(count: number, numDamages: number): number {
  const n = count + numDamages;
  const k = Math.min(count, numDamages);
  let res = 1;
  for (let i = 1; i <= k; i++) res = (res * (n - k + i)) / i;
  return Math.round(res);
}

/** Choose per-group ship caps so the capped engagement table fits comfortably in `budget` states. */
function chooseEndgameCaps(battle: Battle, budget: number, isRift: boolean, countPositions = isRift): [number[], number[]] | null {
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
      return dm.length === 0 ? 1 : reachableDamages(g.profile.hull, dm, g.profile.repair).length;
    }),
    battle.defender.groups.map((g) => {
      const dm = groupDmg(dmgTo1, g.profile);
      return dm.length === 0 ? 1 : reachableDamages(g.profile.hull, dm, g.profile.repair).length;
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
    return countPositions ? s0 * s1 : s0 * s1 * nR * ne;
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

/** Remove element at `idx` in-place without allocating a temporary splice array. */
function removeAt(arr: number[], idx: number) {
  const last = arr.length - 1;
  for (let i = idx; i < last; i++) arr[i] = arr[i + 1];
  arr.pop();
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

/** Sort parallel (hitDmg, hitShield) buffers in-place: damage descending, maxShield ascending. */
function sortHitsDesc(hitDmg: Int32Array, hitShield: Int32Array, len: number) {
  for (let i = 1; i < len; i++) {
    const d = hitDmg[i];
    const s = hitShield[i];
    let j = i - 1;
    while (j >= 0 && (hitDmg[j] < d || (hitDmg[j] === d && hitShield[j] > s))) {
      hitDmg[j + 1] = hitDmg[j];
      hitShield[j + 1] = hitShield[j];
      j--;
    }
    hitDmg[j + 1] = d;
    hitShield[j + 1] = s;
  }
}

/** Apply `selfDmg` points of 1-damage Rift self-damage by the fixed rule (zero allocations). */
function applyRiftSelfDamage(
  ownRift: SimGroup[],
  ownRiftDmg: number[][],
  bySize: Int32Array,
  selfDmg: number,
) {
  let rem = selfDmg;
  const n = bySize.length;
  // Pass 1: destroy Rift-armed ships largest to smallest.
  for (let bi = 0; bi < n && rem > 0; bi++) {
    const g = bySize[bi];
    const ships = ownRiftDmg[g];
    const hull = ownRift[g].profile.hull;
    while (ships.length > 0) {
      const need = hull + 1 - ships[0];
      if (rem >= need) {
        rem -= need;
        removeAt(ships, 0);
      } else {
        break;
      }
    }
  }
  // Pass 2: inflict remaining self-damage largest to smallest (cannot kill any living ship since Pass 1 exhausted kills).
  if (rem > 0) {
    for (let bi = 0; bi < n; bi++) {
      const g = bySize[bi];
      const ships = ownRiftDmg[g];
      if (ships.length > 0) {
        ships[0] += rem;
        return;
      }
    }
  }
}

/** Assign hits to enemy groups under the neutral targeting rule (rulebook p. 19), zero allocations. */
function assignNeutralHits(
  enemyGroups: SimGroup[],
  enemyDmg: number[][],
  bySize: Int32Array,
  hitDmg: Int32Array,
  hitShield: Int32Array,
  hitLen: number,
  hitUsed: Uint8Array,
) {
  sortHitsDesc(hitDmg, hitShield, hitLen);
  hitUsed.fill(0, 0, hitLen);

  // Pass 1: try to kill ships from largest size to smallest.
  for (let bi = 0; bi < bySize.length; bi++) {
    const g = bySize[bi];
    const ships = enemyDmg[g];
    const hull = enemyGroups[g].profile.hull;
    const shield = enemyGroups[g].profile.shield;
    while (ships.length > 0) {
      const need = hull + 1 - ships[0];
      let singleIdx = -1;
      let singleWaste = Infinity;
      let availSum = 0;
      for (let i = 0; i < hitLen; i++) {
        if (hitUsed[i] || hitShield[i] < shield) continue;
        const hd = hitDmg[i];
        availSum += hd;
        if (hd >= need) {
          const w = hd - need;
          if (w < singleWaste) {
            singleWaste = w;
            singleIdx = i;
          }
        }
      }
      if (singleIdx >= 0) {
        hitUsed[singleIdx] = 1;
        removeAt(ships, 0);
        continue;
      }
      if (availSum < need) break;
      let rem = need;
      for (let i = 0; i < hitLen && rem > 0; i++) {
        if (hitUsed[i] || hitShield[i] < shield) continue;
        hitUsed[i] = 1;
        rem -= hitDmg[i];
      }
      removeAt(ships, 0);
    }
  }

  // Pass 2: assign any remaining hits for maximum damage, largest size to smallest.
  for (let i = 0; i < hitLen; i++) {
    if (hitUsed[i]) continue;
    const hd = hitDmg[i];
    const hs = hitShield[i];
    for (let bi = 0; bi < bySize.length; bi++) {
      const g = bySize[bi];
      const ships = enemyDmg[g];
      if (ships.length === 0 || enemyGroups[g].profile.shield > hs) continue;
      const hull = enemyGroups[g].profile.hull;
      const d = ships[0] + hd;
      removeAt(ships, 0);
      if (d <= hull) insertDesc(ships, d);
      break;
    }
  }
}

/** Assign hits to enemy groups under threat-density focus-fire policy for player shooters, zero allocations. */
function assignPlayerHits(
  enemyGroups: SimGroup[],
  enemyDmg: number[][],
  hitDmg: Int32Array,
  hitShield: Int32Array,
  hitLen: number,
) {
  sortHitsDesc(hitDmg, hitShield, hitLen);

  for (let i = 0; i < hitLen; i++) {
    const hd = hitDmg[i];
    const hs = hitShield[i];
    let bestG = -1;
    let bestShip = -1;
    let bestScore = -1;

    for (let g = 0; g < enemyGroups.length; g++) {
      const ships = enemyDmg[g];
      const sLen = ships.length;
      if (sLen === 0) continue;
      const prof = enemyGroups[g].profile;
      if (prof.shield > hs) continue;
      const threat = enemyGroups[g].threat;
      const hull = prof.hull;

      let prevDmg = -1;
      for (let s = 0; s < sLen; s++) {
        const dmg = ships[s];
        if (dmg === prevDmg) continue;
        prevDmg = dmg;
        const need = hull + 1 - dmg;
        let score: number;
        if (hd >= need) {
          score = 1000 + (threat * 100) / hd - (hd - need) * 0.5;
        } else {
          const afterNeed = need - hd;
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
      const nextD = ships[bestShip] + hd;
      removeAt(ships, bestShip);
      if (nextD <= hull) insertDesc(ships, nextD);
    }
  }
}

interface FirstRollOutcome {
  counts: number[][];
  riftCounts: number[] | null;
}

interface Stratum {
  weight: number;
  outcome: FirstRollOutcome | null;
  tailOutcomes?: { outcome: FirstRollOutcome; cumP: number }[];
}

/** Build exact strata for the very first activation (regular dice and/or Rift dice). */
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
  const rCount = kind === 'cannons' ? group.count * riftDice(group.profile) : 0;
  if (colours.length === 0 && rCount === 0) return null;

  const lists: { counts: number[]; p: number }[][] = [];
  if (colours.length > 0) {
    const probs = categoryProbabilities(group.profile.computer, thresholds);
    for (const c of colours) lists.push(compositions(group.count * dice[c], probs));
  }
  const riftList = rCount > 0 ? compositions(rCount, RIFT_FACE_PROBS) : null;

  let totalCombs = riftList ? riftList.length : 1;
  for (const l of lists) totalCombs *= l.length;
  if (totalCombs > 2048) return null;

  const raw: { outcome: FirstRollOutcome; p: number }[] = [];
  const chosen: number[][] = new Array(colours.length);
  const emit = (pAcc: number) => {
    const regCopy = chosen.map((r) => r.slice());
    if (riftList) {
      for (let ri = 0; ri < riftList.length; ri++) {
        raw.push({
          outcome: { counts: regCopy, riftCounts: riftList[ri].counts },
          p: pAcc * riftList[ri].p,
        });
      }
    } else {
      raw.push({ outcome: { counts: regCopy, riftCounts: null }, p: pAcc });
    }
  };

  if (colours.length === 0) {
    emit(1);
  } else {
    const walk = (ci: number, pAcc: number) => {
      const list = lists[ci];
      for (let i = 0; i < list.length; i++) {
        chosen[ci] = list[i].counts;
        if (ci === colours.length - 1) emit(pAcc * list[i].p);
        else walk(ci + 1, pAcc * list[i].p);
      }
    };
    walk(0, 1);
  }

  raw.sort((a, b) => b.p - a.p);
  const strata: Stratum[] = [];
  const tail: { outcome: FirstRollOutcome; p: number }[] = [];
  const minP = Math.max(2 / numPairs, 1e-4);

  for (const o of raw) {
    if (strata.length < MAX_FIRST_STRATA - 1 && o.p >= minP) {
      strata.push({ weight: o.p, outcome: o.outcome });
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
        return { outcome: t.outcome, cumP: acc };
      });
      tailOutcomes[tailOutcomes.length - 1].cumP = 1;
      strata.push({ weight: tailW, outcome: null, tailOutcomes });
    }
  }

  return { thresholds, colours, strata };
}

/**
 * Solve an oversized battle via Rao-Blackwellized hybrid Monte Carlo:
 * - Pre-solves a capped exact endgame DP table (~15-40 ms) with integer-trie lookups.
 * - Stratifies over the exact distribution of the first activation (regular or Rift).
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
  const battleRepairs = hasRepair(battle);
  const repairSolver = needsRepairSolver(battle);
  const maxRounds = battleRepairs ? REPAIR_MAX_ROUNDS : 10_000;
  const repairing = battleRepairs ? allGroups.filter((g) => (g.profile.repair ?? 0) > 0) : [];
  let cutOff = 0;
  const missileOrder = order.filter((i) => hasDice(allGroups[i].profile.missiles));
  const engageOrder = order.filter((i) => hasCannon(allGroups[i].profile));
  const firingOrder = engageOrder.map(
    (i) => (allGroups[i].side === 0 ? 'Attacker: ' : 'Defender: ') + allGroups[i].profile.label,
  );

  const sideGroups: [SimGroup[], SimGroup[]] = [attGroups, defGroups];
  const sideRiftGroups: [SimGroup[], SimGroup[]] = [
    attGroups.filter((g) => riftDice(g.profile) > 0),
    defGroups.filter((g) => riftDice(g.profile) > 0),
  ];
  const sortBySize = (gs: SimGroup[]) =>
    Int32Array.from(gs.map((_, i) => i).sort((a, b) => gs[b].profile.size - gs[a].profile.size));
  const sideBySize: [Int32Array, Int32Array] = [sortBySize(attGroups), sortBySize(defGroups)];
  const riftBySize: [Int32Array, Int32Array] = [sortBySize(sideRiftGroups[0]), sortBySize(sideRiftGroups[1])];

  const sideSplitter: [boolean, boolean] = [!!battle.attacker.antimatterSplitter, !!battle.defender.antimatterSplitter];
  const sideNeutral: [boolean, boolean] = [battle.attacker.isNeutral, battle.defender.isNeutral];
  const initR0 = battle.attacker.rerolls ?? 0;
  const initR1 = battle.defender.rerolls ?? 0;

  // Step 1: Pre-solve capped exact endgame table for Rao-Blackwellization.
  let endgame: EndgameTable | null = null;
  let riftEndgame: RiftEndgameTable | null = null;
  if (battleHasRift) {
    // How long a table takes can't be told from its size: one that takes too much work makes way for a smaller one.
    // Rift+repair goes to the repair solver, which budgets activation-states (s0*s1*ne) rather than positions (s0*s1).
    const start = repairSolver ? ENDGAME_REPAIR_RIFT_BUDGET : ENDGAME_RIFT_BUDGET;
    const smallest = repairSolver ? ENDGAME_REPAIR_SMALLEST : ENDGAME_RIFT_SMALLEST;
    for (let size = start; !riftEndgame && size >= smallest; size /= 8) {
      const caps = chooseEndgameCaps(battle, size, true, !repairSolver);
      if (!caps) break;
      riftEndgame = repairSolver
        ? buildRepairEndgame(battle, caps, size, ENDGAME_RIFT_WORK).rift
        : buildRiftEndgameTable(battle, caps, size, ENDGAME_RIFT_WORK);
    }
  } else if (battleRepairs) {
    for (let size = ENDGAME_REPAIR_BUDGET; !endgame && size >= ENDGAME_REPAIR_SMALLEST; size /= 8) {
      const caps = chooseEndgameCaps(battle, size, false, false);
      if (!caps) break;
      endgame = buildRepairEndgame(battle, caps, size, ENDGAME_RIFT_WORK).plain;
    }
  } else if (initR0 > 0 || initR1 > 0) {
    for (let size = ENDGAME_STATE_BUDGET; !endgame && size >= ENDGAME_REPAIR_SMALLEST; size /= 8) {
      const caps = chooseEndgameCaps(battle, size, false, false);
      if (!caps) break;
      endgame = buildEndgameTable(battle, caps, size, ENDGAME_RIFT_WORK);
    }
  } else {
    const caps = chooseEndgameCaps(battle, ENDGAME_STATE_BUDGET, false, false);
    if (caps) endgame = buildEndgameTable(battle, caps, ENDGAME_STATE_BUDGET);
  }
  const exactStates = riftEndgame ? riftEndgame.states : endgame ? endgame.states : 0;
  if (opts.onProgress && exactStates > 0) opts.onProgress(exactStates);

  const nOrig0 = battle.attacker.groups.length;
  const nOrig1 = battle.defender.groups.length;
  const initCount0 = Int32Array.from(battle.attacker.groups.map((g) => g.count));
  const initCount1 = Int32Array.from(battle.defender.groups.map((g) => g.count));

  // Reusable per-trial damage arrays and pre-bound group references (zero allocations per trial/activation).
  const dmg0: number[][] = Array.from({ length: nOrig0 }, (_, i) => new Array(initCount0[i]).fill(0));
  const dmg1: number[][] = Array.from({ length: nOrig1 }, (_, i) => new Array(initCount1[i]).fill(0));
  const sideDmgRefs: [number[][], number[][]] = [
    attGroups.map((g) => dmg0[g.origIndex]),
    defGroups.map((g) => dmg1[g.origIndex]),
  ];
  const riftDmgRefs: [number[][], number[][]] = [
    sideRiftGroups[0].map((g) => dmg0[g.origIndex]),
    sideRiftGroups[1].map((g) => dmg1[g.origIndex]),
  ];

  // Reusable flat typed hit buffers sized to the worst-case single activation.
  let maxSingleHits = 16;
  for (const g of allGroups) {
    const splitter = sideSplitter[g.side];
    for (const kind of ['cannons', 'missiles'] as const) {
      const d = g.profile[kind];
      const reg = g.count * (d.yellow + d.orange + d.blue + d.red * (splitter ? DIE_DAMAGE.red : 1));
      const r = kind === 'cannons' ? g.count * riftDice(g.profile) : 0;
      if (reg + r > maxSingleHits) maxSingleHits = reg + r;
    }
  }
  const hitDmg = new Int32Array(maxSingleHits);
  const hitShield = new Int32Array(maxSingleHits);
  const hitUsed = new Uint8Array(maxSingleHits);
  // Dice that did nothing, by kind, for rerolls: the colours, then Rift dice that missed and that only misfired.
  const RIFT_MISS = DIE_COLOURS.length;
  const RIFT_MISFIRE = RIFT_MISS + 1;
  const missed = new Int32Array(RIFT_MISFIRE + 1);
  const rerollGain = new Float64Array(RIFT_MISFIRE + 1);

  const targetSamples = Math.max(400, opts.mcSamples ?? DEFAULT_MC_SAMPLES);
  const totalPairs = Math.max(200, Math.floor(targetSamples / 2));

  // Step 2: Stratify the very first activation (regular and/or Rift, no rerolls, <= 2048 outcomes).
  const firstIsMissile = missileOrder.length > 0;
  const firstIdx = firstIsMissile ? missileOrder[0] : engageOrder.length > 0 ? engageOrder[0] : -1;
  const firstKind: 'cannons' | 'missiles' = firstIsMissile ? 'missiles' : 'cannons';
  const firstShooterRerolls = firstIdx >= 0 ? (allGroups[firstIdx].side === 0 ? initR0 : initR1) : 0;
  const stratInfo =
    firstIdx >= 0 && firstShooterRerolls === 0
      ? buildFirstActivationStrata(allGroups[firstIdx], firstKind, sideGroups[1 - allGroups[firstIdx].side], totalPairs)
      : null;

  // Inline PRNG state (zero closure allocations per activation).
  let rngState = 0;
  const SCALE_6 = 6 / 4294967296;
  const nextFace = (anti: boolean): number => {
    rngState = (rngState + 0x6d2b79f5) | 0;
    let t = Math.imul(rngState ^ (rngState >>> 15), 1 | rngState);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    const f = (((t ^ (t >>> 14)) >>> 0) * SCALE_6) | 0;
    return anti ? 6 - f : 1 + f;
  };

  /** Execute one activation with random dice (or pre-rolled stratified counts for the first shot). */
  const fireGroup = (
    g: SimGroup,
    kind: 'cannons' | 'missiles',
    rerollsLeft: [number, number],
    anti: boolean,
    fixedOutcome?: FirstRollOutcome,
    fixedThresholds?: number[],
    fixedColours?: typeof DIE_COLOURS,
  ) => {
    const shooter = g.side;
    const enemy = (1 - shooter) as SideIdx;
    const myDmg = shooter === 0 ? dmg0 : dmg1;
    const alive = myDmg[g.origIndex].length;
    if (alive === 0) return;

    const enGroups = sideGroups[enemy];
    const enActiveDmg = sideDmgRefs[enemy];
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

    let hitLen = 0;
    let selfDmg = 0;
    const splitter = sideSplitter[shooter];

    if (fixedOutcome) {
      const counts = fixedOutcome.counts;
      const thresholds = fixedThresholds!;
      const colours = fixedColours!;
      for (let c = 0; c < colours.length; c++) {
        const col = colours[c];
        const row = counts[c];
        for (let k = 1; k < row.length; k++) {
          const cnt = row[k];
          if (cnt === 0) continue;
          const ms = thresholds[k - 1];
          if (col === 'red' && splitter) {
            const total = cnt * DIE_DAMAGE.red;
            for (let q = 0; q < total; q++) {
              hitDmg[hitLen] = 1;
              hitShield[hitLen] = ms;
              hitLen++;
            }
          } else {
            const d = DIE_DAMAGE[col];
            for (let q = 0; q < cnt; q++) {
              hitDmg[hitLen] = d;
              hitShield[hitLen] = ms;
              hitLen++;
            }
          }
        }
      }
      const rc = fixedOutcome.riftCounts;
      if (rc) {
        selfDmg = rc[1] + rc[4];
        for (let q = 0; q < rc[2]; q++) {
          hitDmg[hitLen] = 1;
          hitShield[hitLen] = maxEnShield;
          hitLen++;
        }
        for (let q = 0; q < rc[3]; q++) {
          hitDmg[hitLen] = 2;
          hitShield[hitLen] = maxEnShield;
          hitLen++;
        }
        for (let q = 0; q < rc[4]; q++) {
          hitDmg[hitLen] = 3;
          hitShield[hitLen] = maxEnShield;
          hitLen++;
        }
      }
    } else {
      const dice: DiceCounts = g.profile[kind];
      const comp = g.profile.computer;
      const hasReroll = rerollsLeft[shooter] > 0;
      if (hasReroll) missed.fill(0);

      /** Rolls one die of colour `ci`, or a Rift die. */
      const rollDie = (kindOfDie: number) => {
        const face = nextFace(anti);
        if (kindOfDie >= RIFT_MISS) {
          // Face 1 = self 1; 2-3 = miss; 4 = dmg 1; 5 = dmg 2; 6 = dmg 3 + self 1.
          if (face === 1 || face === 6) selfDmg++;
          if (face >= 4) {
            hitDmg[hitLen] = face - 3;
            hitShield[hitLen] = maxEnShield;
            hitLen++;
          } else if (hasReroll) missed[face === 1 ? RIFT_MISFIRE : RIFT_MISS]++;
          return;
        }
        const maxShield = face === 6 ? maxEnShield : face + comp - 6;
        if (face === 1 || maxShield < minEnShield) {
          if (hasReroll) missed[kindOfDie]++;
          return;
        }
        const col = DIE_COLOURS[kindOfDie];
        const isSplitRed = col === 'red' && splitter;
        const d = isSplitRed ? 1 : DIE_DAMAGE[col];
        for (let q = isSplitRed ? DIE_DAMAGE.red : 1; q > 0; q--) {
          hitDmg[hitLen] = d;
          hitShield[hitLen] = maxShield;
          hitLen++;
        }
      };

      for (let ci = DIE_COLOURS.length - 1; ci >= 0; ci--) for (let n = alive * dice[DIE_COLOURS[ci]]; n > 0; n--) rollDie(ci);
      if (kind === 'cannons') for (let n = alive * riftDice(g.profile); n > 0; n--) rollDie(RIFT_MISS);

      if (hasReroll) {
        // Rule of thumb: reroll one die after another while any did nothing, first the one that does the most damage on average.
        const hitChance = Math.min(5, Math.max(1, 1 + comp - minEnShield)) / 6;
        for (let ci = 0; ci < RIFT_MISS; ci++) rerollGain[ci] = DIE_DAMAGE[DIE_COLOURS[ci]] * hitChance;
        rerollGain[RIFT_MISS] = 1;
        rerollGain[RIFT_MISFIRE] = 1.5; // and takes back the damage to the shooter's own ship
        while (rerollsLeft[shooter] > 0) {
          let best = -1;
          for (let k = 0; k <= RIFT_MISFIRE; k++) if (missed[k] > 0 && (best < 0 || rerollGain[k] > rerollGain[best])) best = k;
          if (best < 0) break;
          rerollsLeft[shooter]--;
          missed[best]--;
          if (best === RIFT_MISFIRE) selfDmg--;
          rollDie(best);
        }
      }
    }

    if (selfDmg > 0 && sideRiftGroups[shooter].length > 0) {
      applyRiftSelfDamage(sideRiftGroups[shooter], riftDmgRefs[shooter], riftBySize[shooter], selfDmg);
    }
    if (hitLen === 0) return;
    if (sideNeutral[shooter]) {
      assignNeutralHits(enGroups, enActiveDmg, sideBySize[enemy], hitDmg, hitShield, hitLen, hitUsed);
    } else {
      assignPlayerHits(enGroups, enActiveDmg, hitDmg, hitShield, hitLen);
    }
  };

  const sideAlive = (dmg: number[][]): boolean => {
    for (let i = 0; i < dmg.length; i++) if (dmg[i].length > 0) return true;
    return false;
  };

  const hasLivingCannons = (): boolean => {
    for (let j = 0; j < engageOrder.length; j++) {
      const g = allGroups[engageOrder[j]];
      const d = g.side === 0 ? dmg0 : dmg1;
      if (d[g.origIndex].length > 0) return true;
    }
    return false;
  };

  const oddsOnly = !!opts.oddsOnly;
  const attSurvivors = new Map<string, { survivors: number[]; w: number }>();
  const defSurvivors = new Map<string, { survivors: number[]; w: number }>();
  let totalAttSurvW = 0;
  let totalDefSurvW = 0;

  const recordOutcome = (winner: SideIdx, dmg: number[][], weight: number) => {
    if (oddsOnly) return;
    const survivors = dmg.map((ships) => ships.length);
    const key = survivors.join(',');
    const map = winner === 0 ? attSurvivors : defSurvivors;
    const ex = map.get(key);
    if (ex) ex.w += weight;
    else map.set(key, { survivors, w: weight });
    if (winner === 0) totalAttSurvW += weight;
    else totalDefSurvW += weight;
  };

  const rerolls: [number, number] = [0, 0];
  let trialAtt = 0;
  let trialDef = 0;

  /** Run a single trial; writes Rao-Blackwellized win probabilities into (trialAtt, trialDef). */
  const runTrial = (
    pairSeed: number,
    anti: boolean,
    stratumWeight: number,
    firstOutcome?: FirstRollOutcome,
    firstThresholds?: number[],
    firstColours?: typeof DIE_COLOURS,
  ) => {
    for (let i = 0; i < nOrig0; i++) {
      const arr = dmg0[i];
      const cnt = initCount0[i];
      arr.length = cnt;
      for (let k = 0; k < cnt; k++) arr[k] = 0;
    }
    for (let i = 0; i < nOrig1; i++) {
      const arr = dmg1[i];
      const cnt = initCount1[i];
      arr.length = cnt;
      for (let k = 0; k < cnt; k++) arr[k] = 0;
    }
    rerolls[0] = initR0;
    rerolls[1] = initR1;

    // Missile phase (roundTag = 0)
    for (let k = 0; k < missileOrder.length; k++) {
      const a0 = sideAlive(dmg0);
      const a1 = sideAlive(dmg1);
      if (!a0 && !a1) {
        trialAtt = 0;
        trialDef = 0;
        return;
      }
      if (!a0) {
        recordOutcome(1, dmg1, stratumWeight);
        trialAtt = 0;
        trialDef = 1;
        return;
      }
      if (!a1) {
        recordOutcome(0, dmg0, stratumWeight);
        trialAtt = 1;
        trialDef = 0;
        return;
      }
      const gIdx = missileOrder[k];
      rngState = (pairSeed ^ Math.imul(gIdx + 1, 0x85ebca6b)) | 0;
      const useFixed = firstIsMissile && k === 0 ? firstOutcome : undefined;
      fireGroup(allGroups[gIdx], 'missiles', rerolls, anti, useFixed, firstThresholds, firstColours);
    }

    const postA0 = sideAlive(dmg0);
    const postA1 = sideAlive(dmg1);
    if (!postA0 && !postA1) {
      trialAtt = 0;
      trialDef = 0;
      return;
    }
    if (!postA0) {
      recordOutcome(1, dmg1, stratumWeight);
      trialAtt = 0;
      trialDef = 1;
      return;
    }
    if (!postA1) {
      recordOutcome(0, dmg0, stratumWeight);
      trialAtt = 1;
      trialDef = 0;
      return;
    }
    if (engageOrder.length === 0 || !hasLivingCannons()) {
      recordOutcome(1, dmg1, stratumWeight);
      trialAtt = 0;
      trialDef = 1;
      return;
    }

    let hasRb = false;
    let rbAtt = 0;
    let rbDef = 0;
    let firstEngageShot = !firstIsMissile && firstOutcome !== undefined;

    for (let round = 0; round < maxRounds; round++) {
      const roundHash = pairSeed ^ Math.imul(round + 1, 0x9e3779b1);
      for (let j = 0; j < engageOrder.length; j++) {
        const a0 = sideAlive(dmg0);
        const a1 = sideAlive(dmg1);
        if (!a0 && !a1) {
          trialAtt = hasRb ? rbAtt : 0;
          trialDef = hasRb ? rbDef : 0;
          return;
        }
        if (!a0) {
          recordOutcome(1, dmg1, stratumWeight);
          trialAtt = hasRb ? rbAtt : 0;
          trialDef = hasRb ? rbDef : 1;
          return;
        }
        if (!a1) {
          recordOutcome(0, dmg0, stratumWeight);
          trialAtt = hasRb ? rbAtt : 1;
          trialDef = hasRb ? rbDef : 0;
          return;
        }
        if (!hasLivingCannons()) {
          recordOutcome(1, dmg1, stratumWeight);
          trialAtt = hasRb ? rbAtt : 0;
          trialDef = hasRb ? rbDef : 1;
          return;
        }

        // Rao-Blackwellization: capture exact optimal win probabilities the instant fleets shrink into the endgame table.
        if (!hasRb) {
          if (endgame !== null) {
            const exact = endgame.lookup(dmg0, dmg1, rerolls[0], rerolls[1], j);
            if (exact !== null) {
              hasRb = true;
              rbAtt = exact;
              rbDef = 1 - exact;
              if (oddsOnly) {
                trialAtt = rbAtt;
                trialDef = rbDef;
                return;
              }
              if (exact === 0) {
                recordOutcome(1, dmg1, stratumWeight);
                trialAtt = 0;
                trialDef = 1;
                return;
              }
              if (exact === 1) {
                recordOutcome(0, dmg0, stratumWeight);
                trialAtt = 1;
                trialDef = 0;
                return;
              }
            }
          } else if (riftEndgame !== null) {
            const exact = riftEndgame.lookup(dmg0, dmg1, j, rerolls[0], rerolls[1]);
            if (exact !== null) {
              hasRb = true;
              rbAtt = exact[0];
              rbDef = exact[1];
              if (oddsOnly) {
                trialAtt = rbAtt;
                trialDef = rbDef;
                return;
              }
              if (rbAtt === 0 && rbDef === 1) {
                recordOutcome(1, dmg1, stratumWeight);
                trialAtt = 0;
                trialDef = 1;
                return;
              }
              if (rbAtt === 1 && rbDef === 0) {
                recordOutcome(0, dmg0, stratumWeight);
                trialAtt = 1;
                trialDef = 0;
                return;
              }
            }
          }
        }

        const gIdx = engageOrder[j];
        rngState = (roundHash ^ Math.imul(gIdx + 1, 0x85ebca6b)) | 0;
        fireGroup(
          allGroups[gIdx],
          'cannons',
          rerolls,
          anti,
          firstEngageShot ? firstOutcome : undefined,
          firstThresholds,
          firstColours,
        );
        firstEngageShot = false;
      }
      for (const g of repairing) {
        const ships = (g.side === 0 ? dmg0 : dmg1)[g.origIndex];
        for (let i = 0; i < ships.length; i++) ships[i] = Math.max(0, ships[i] - g.profile.repair!);
      }
    }

    const a0 = sideAlive(dmg0);
    const a1 = sideAlive(dmg1);
    if (!a0 && !a1) {
      trialAtt = hasRb ? rbAtt : 0;
      trialDef = hasRb ? rbDef : 0;
      return;
    }
    const attWon = a0 && !a1;
    if (a0 && a1 && !hasRb) cutOff += stratumWeight;
    recordOutcome(attWon ? 0 : 1, attWon ? dmg0 : dmg1, stratumWeight);
    trialAtt = hasRb ? rbAtt : attWon ? 1 : 0;
    trialDef = hasRb ? rbDef : attWon ? 0 : 1;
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
        let outcome = st.outcome;
        if (!outcome && st.tailOutcomes) {
          const u = masterRng();
          const to = st.tailOutcomes;
          let lo = 0;
          let hi = to.length - 1;
          while (lo < hi) {
            const mid = (lo + hi) >> 1;
            if (to[mid].cumP < u) lo = mid + 1;
            else hi = mid;
          }
          outcome = to[lo].outcome;
        }
        const pairSeed = (seed = (seed + 0x9e3779b9) | 0);
        runTrial(pairSeed, false, sampleW, outcome!, thresholds, colours);
        const aA = trialAtt;
        const dA = trialDef;
        runTrial(pairSeed, true, sampleW, outcome!, thresholds, colours);
        const z = 0.5 * (aA + trialAtt);
        sumZ += z;
        sumZ2 += z * z;
        sumD += 0.5 * (dA + trialDef);
      }
      actualSamples += 2 * m;
      const mean = sumZ / m;
      const varZ = Math.max(0, (sumZ2 - sumZ * mean) / (m - 1));
      attackerWin += st.weight * mean;
      defenderWin += st.weight * (sumD / m);
      totalVar += st.weight * st.weight * (varZ / m);
    }
  } else {
    // Unstratified antithetic fallback (when first activation has >2048 outcomes or Lyra rerolls).
    const m = totalPairs;
    const sampleW = 1 / (2 * m);
    let sumZ = 0;
    let sumZ2 = 0;
    let sumD = 0;
    for (let i = 0; i < m; i++) {
      const pairSeed = (seed = (seed + 0x9e3779b9) | 0);
      runTrial(pairSeed, false, sampleW);
      const aA = trialAtt;
      const dA = trialDef;
      runTrial(pairSeed, true, sampleW);
      const z = 0.5 * (aA + trialAtt);
      sumZ += z;
      sumZ2 += z * z;
      sumD += 0.5 * (dA + trialDef);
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
  const margin95 = 1.96 * Math.sqrt(totalVar) + (cutOff > CUT_OFF_ALLOWED ? cutOff : 0);

  // Conditionally scale survivor distributions to match the Rao-Blackwellized win probabilities.
  const outcomes: SurvivorOutcome[] = [];
  if (!oddsOnly) {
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
  }

  return {
    attackerWin,
    defenderWin,
    outcomes,
    states: exactStates,
    firingOrder,
    approximate: {
      method: 'sampled',
      samples: actualSamples,
      margin95,
      exactEndgameStates: exactStates,
    },
  };
}
