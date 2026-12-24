// Exact solver for battles in which ships repair damage between engagement rounds (Morph Shield).
//
// The other solvers rely on damage only ever growing. With repair a battle can return to an earlier
// position, but only as far as the damage on repairing ships goes: destroyed ships, damage on other
// ships and spent rerolls never come back. A *block* is all positions that agree on those. Blocks form
// a strict order and are solved from the fewest ships up, so a block only leads to itself and to
// positions already known.
//
// Inside a block, both sides' choices are improved in turns with an exact evaluation of the present
// choices (policy iteration). The evaluation is a linear system over the block's positions at the start of a
// round. It is solved by an elimination without subtractions (Grassmann, Taksar and Heyman), which keeps full
// precision however rarely a round changes anything, and which finds battles that never end: those
// count as a win for the defender.
import { damagedLimits, limitedMultisetCount, Work, type FocusRule } from './focus';
import { partSide, repairGroups, type SideParts } from './repairSides';
import { RerollOdds, RerollTrees, type RerollPlace, type RerollSnapshot, type RerollTree } from './rerolls';
import { hasCannon, hasRift, RiftTreeStore, riftDice, SelfTable, type RiftEndgameTable } from './rift';
import { firingOrder, tieOrders, TreeStore, type EndgameTable } from './solver';
import {
  buildGroupRankTrie,
  hasDice,
  HitEngine,
  lookupGroupRank,
  reachableDamages,
  SideCodec,
  sideHitDamages,
  type FlatGroup,
  type GroupRankTrie,
  type SideIdx,
} from './state';
import { TooLargeError, type Battle, type BattleResult, type CombatProfile, type Side, type SurvivorOutcome } from './types';

/** Positions times activations per round, over all orders of tied groups: 2 to 3 seconds on a 2024 laptop. */
export const REPAIR_STATE_LIMIT = 4_000_000;
/** Blocks with more positions than this are solved by playing rounds instead of directly. */
const DIRECT_MAX = 600;
/** Blocks up to this size are solved directly at once; bigger ones first try whether playing rounds settles them. */
const DIRECT_FIRST = 32;
/** Rounds played before the first direct evaluation, to start from sensible choices. */
const WARM_UP = 4;
const MAX_IMPROVEMENTS = 60;
const MAX_ROUNDS = 20_000;
/** A choice is changed only for a gain above this, so that rounding can't make equal choices alternate. */
const GAIN = 1e-14;
const RESIDUAL = 1e-12;
const BOUND = 1e-11;
/** With Rift weapons and rerolls: rounds after which choices that still change are taken to go in circles. */
const CIRCLING_AFTER = 400;
/** The rounds averaged then: whole laps of any circle of up to 6 rounds. */
const CIRCLING_ROUNDS = 120;
/** The most the chances may swing within a circle. */
const CIRCLING_MAX = 0.01;

const repairOf = (p: CombatProfile) => (p.hull > 0 ? (p.repair ?? 0) : 0);
/** Whether repair can matter: a ship without hull is destroyed by any hit. */
export const hasRepair = (battle: Battle) =>
  [battle.attacker, battle.defender].some((s) => s.groups.some((g) => g.count > 0 && repairOf(g.profile) > 0));

/** Whether this solver takes the battle: the main solver can't handle repair, nor the Rift solver rerolls. */
export const needsRepairSolver = (battle: Battle) =>
  hasRepair(battle) || (hasRift(battle) && [battle.attacker, battle.defender].some((s) => (s.rerolls ?? 0) > 0));

export interface RepairSolveOptions extends FocusRule {
  stateLimit?: number;
  onProgress?: (states: number) => void;
  oddsOnly?: boolean;
}

/** A growing list of rolls. Roll i leads to one of opts[optStart[i] .. optStart[i + 1]]: the shooter picks. */
class Rolls {
  p = new Float64Array(1024);
  optStart = new Int32Array(1025);
  /** A position, or ~k for "reroll": chance k of this list. */
  opts = new Int32Array(4096);
  rolls = 0;
  nOpts = 0;
  /** The rolls after each reroll. They hold positions only. */
  chances: Span[] = [];

  clear() {
    this.rolls = 0;
    this.nOpts = 0;
    this.chances.length = 0;
  }
  option(o: number) {
    if (this.nOpts === this.opts.length) {
      const next = new Int32Array(this.opts.length * 2);
      next.set(this.opts);
      this.opts = next;
    }
    this.opts[this.nOpts++] = o;
  }
  /** Closes a roll whose options have just been added. */
  roll(p: number) {
    if (this.rolls === this.p.length) {
      const np = new Float64Array(this.p.length * 2);
      np.set(this.p);
      this.p = np;
      const ns = new Int32Array(this.p.length + 1);
      ns.set(this.optStart);
      this.optStart = ns;
    }
    this.p[this.rolls++] = p;
    this.optStart[this.rolls] = this.nOpts;
  }
}

/** The rolls of one activation from one position, or of one reroll. */
interface Span {
  from: number;
  to: number;
  /** Rolls that can't stay in the present block are added up once: chances to win, and of such a roll. */
  a: number;
  d: number;
  leaves: number;
  /**
   * When >= 0: open rolls are `RepairSolver.open[openFrom .. openTo)`.
   * When < 0: every roll in `[from .. to)` is already open (leaving rolls were settled directly from the arena).
   */
  openFrom: number;
  openTo: number;
  /** For an activation with rerolls: its gambles that open rolls may take, in Rolls.chances. */
  chanceFrom: number;
  chanceTo: number;
  /** For such a gamble: its number in the tree, or -1. Its chances are known, and it has no rolls. */
  gamble: number;
  /** How often it is taken, in the forward pass. */
  mass: number;
}
const span = (from: number, to: number, a = 0, d = 0, leaves = 0, openFrom = 0, openTo = 0): Span => ({
  from,
  to,
  a,
  d,
  leaves,
  openFrom,
  openTo,
  chanceFrom: 0,
  chanceTo: 0,
  gamble: -1,
  mass: 0,
});

interface Setup {
  /** Positions times activations per round. */
  size: number;
  sides: [Side, Side];
  groups: FlatGroup[];
  codecs: [SideCodec, SideCodec];
  parts: [SideParts, SideParts];
  /** One of these two, by whether the battle has Rift weapons. */
  trees: TreeStore | null;
  riftTrees: RiftTreeStore | null;
  selfTables: [SelfTable, SelfTable] | null;
  rerolls: RerollTrees;
  work: Work | null;
}

function setUp(
  battle: Battle,
  limit: number,
  focus: FocusRule = {},
  fullEnemyDamages?: [number[], number[]],
): Setup {
  const limits = damagedLimits(battle, focus);
  const sides: [Side, Side] = [battle.attacker, battle.defender];
  const rift = hasRift(battle);
  const rerolls = sides.map((s) => s.rerolls ?? 0);

  const baseEnemyDmg: [number[], number[]] = fullEnemyDamages ?? [
    sideHitDamages(sides[1], 'all'),
    sideHitDamages(sides[0], 'all'),
  ];
  const damagesTo = (s: SideIdx, p: CombatProfile) => {
    const all = baseEnemyDmg[s];
    return riftDice(p) > 0 && !all.includes(1) ? [1, ...all] : all;
  };
  let size = (rerolls[0] + 1) * (rerolls[1] + 1);
  let firing = 0;
  sides.forEach((side, s) => {
    let positions = 1;
    for (const g of side.groups) {
      if (g.count <= 0) continue;
      const damages = damagesTo(s as SideIdx, g.profile);
      positions *= damages.length === 0 ? 2 : limitedMultisetCount(g.count, reachableDamages(g.profile.hull, damages, repairOf(g.profile)).length, limits[s]);
      if (hasCannon(g.profile)) firing++;
    }
    if (positions > 500_000) throw new TooLargeError(limit); // the codecs' flat tables end here
    size *= positions;
  });
  size *= Math.max(1, firing);
  if (size > limit) throw new TooLargeError(limit);

  const parts = sides.map((side, s) => partSide(side, s as SideIdx, damagesTo, repairOf, limits[s])) as [SideParts, SideParts];
  const codecs: [SideCodec, SideCodec] = [parts[0].codec, parts[1].codec];
  const groups = [...codecs[0].groups, ...codecs[1].groups];
  /** A side without the limit on damaged ships, built only if `limits[s]` actually dropped states. */
  const wide = (s: SideIdx) =>
    sides[s].groups.every((g) => {
      if (g.count <= 0 || g.count <= limits[s]) return true;
      const damages = damagesTo(s, g.profile);
      return damages.length === 0 || reachableDamages(g.profile.hull, damages, repairOf(g.profile)).length <= 1;
    })
      ? codecs[s]
      : new SideCodec(repairGroups(sides[s], s, damagesTo, repairOf, Infinity, false));
  const engines: [HitEngine, HitEngine] = [
    new HitEngine(codecs[1], sides[0].isNeutral, rift, wide(1)),
    new HitEngine(codecs[0], sides[1].isNeutral, rift, wide(0)),
  ];
  const work = focus.workLimit ? new Work(focus.workLimit) : null;
  if (work && !rift) for (const e of engines) e.onHit = (states) => work.add(states * 80);
  const maxSelf = (c: SideCodec) => c.groups.reduce((m, g) => Math.max(m, g.count * riftDice(g.profile)), 0);
  return {
    size,
    sides,
    groups,
    codecs,
    parts,
    trees: rift ? null : new TreeStore(groups, codecs, engines, sides),
    riftTrees: rift ? new RiftTreeStore(groups, codecs, engines, sides, work) : null,
    selfTables: rift ? [new SelfTable(codecs[0], maxSelf(codecs[0])), new SelfTable(codecs[1], maxSelf(codecs[1]))] : null,
    rerolls: new RerollTrees(groups, codecs, engines, sides, work ? (size) => work.add(size * WORK_PER_TREE) : undefined),
    work,
  };
}

/** Units of work (see Work), fitted to measured times: a roll bound in a reroll tree, an option listed, one compared, and a number of the linear system. */
const WORK_PER_TREE = 60;
const WORK_PER_LISTED = 15;
const WORK_PER_OPEN = 30;
const WORK_PER_CELL = 1;
const WORK_PER_DIRECT = 5;
/** An option compared in a tree of rerolls. */
const WORK_PER_COMPARED = 4;

class RepairSolver {
  private work: Work | null;
  /** Options of all open rolls. */
  private openOptions = 0;
  private setup: Setup;
  private S1: number;
  private layer: number;
  private R0: number;
  private nR: number;
  private rift: boolean;
  /** Position of a group within its side. */
  private local: number[];
  /** Attacker's chance to win at each activation; entry `ne` is the end of a round, before repairs. */
  readonly att: Float64Array[];
  /** The defender's, only when draws are possible: otherwise it is the rest. */
  readonly def: Float64Array[] | null;
  private ne: number;
  states = 0;

  // The present block.
  private n = 0;
  private rl = 0;
  private curC0 = 0;
  private curC1 = 0;
  private members = new Int32Array(0);
  /** For every position, its index in the present block plus 1, or 0. */
  private memberOf: Int32Array;
  /** Member reached from each member by repairing. */
  private healed = new Int32Array(0);
  /** Activations with living ships: the same for the whole block. */
  private live: number[] = [];
  private rolls = new Rolls();
  private spans: Span[] = [];
  private open: number[] = [];
  /** Chosen option of each roll, counted from the roll's first. */
  private choice = new Uint16Array(0);
  /** Elimination of the block's linear system; see eliminate(). */
  private A = new Float64Array(0);
  private linCur = new Float64Array(0);
  private linNext = new Float64Array(0);
  private pivot = new Float64Array(0);

  // Reusable scratch buffers (zero per-block / per-round allocations).
  private singleAs: Float64Array;
  private singleAsD: Float64Array;
  private singleBs: Float64Array;
  private solX = new Float64Array(0);
  private solD = new Float64Array(0);
  private curX = new Float64Array(0);
  private curD = new Float64Array(0);
  private floorX = new Float64Array(0);
  private highX = new Float64Array(0);
  private tmpX = new Float64Array(0);
  private tmpD = new Float64Array(0);
  private playCur = new Float64Array(0);
  private playNext = new Float64Array(0);
  private playOut = new Float64Array(0);
  private exitQ = new Float64Array(0);

  private missiles: number[];
  private cannons: number[];
  private opts: RepairSolveOptions;

  constructor(setup: Setup, missiles: number[], cannons: number[], opts: RepairSolveOptions) {
    this.setup = setup;
    this.missiles = missiles;
    this.cannons = cannons;
    this.opts = opts;
    const [k0, k1] = setup.codecs;
    this.S1 = k1.size;
    this.layer = k0.size * k1.size;
    this.R0 = (setup.sides[0].rerolls ?? 0) + 1;
    this.nR = this.R0 * ((setup.sides[1].rerolls ?? 0) + 1);
    this.rift = !!setup.riftTrees;
    this.work = setup.work;
    this.local = setup.groups.map((g) => setup.codecs[g.side].groups.indexOf(g));
    this.ne = cannons.length;
    this.singleAs = new Float64Array(this.ne);
    this.singleAsD = new Float64Array(this.rift ? this.ne : 0);
    this.singleBs = new Float64Array(this.ne);
    this.memberOf = new Int32Array(this.layer * this.nR);
    const layers = () => Array.from({ length: this.ne + 1 }, () => new Float64Array(this.layer * this.nR));
    this.att = layers();
    this.def = this.rift ? layers() : null;
  }

  private code = (s0: number, s1: number, rl: number) => rl * this.layer + s0 * this.S1 + s1;

  /** The winner's chances at a position where nothing more happens, or null. */
  private ended(s0: number, s1: number): [number, number] | null {
    if (s0 === 0) return s1 === 0 ? [0, 0] : [0, 1];
    if (s1 === 0) return [1, 0];
    const [k0, k1] = this.setup.codecs;
    return k0.hasCannon[s0] || k1.hasCannon[s1] ? null : [0, 1];
  }

  private ensureScratch(n: number) {
    if (this.solX.length < n) {
      const cap = Math.max(n, this.solX.length * 2, 16);
      this.solX = new Float64Array(cap);
      this.solD = new Float64Array(this.rift ? cap : 0);
      this.curX = new Float64Array(cap);
      this.curD = new Float64Array(this.rift ? cap : 0);
      this.floorX = new Float64Array(cap);
      this.highX = new Float64Array(cap);
      this.tmpX = new Float64Array(cap);
      this.tmpD = new Float64Array(this.rift ? cap : 0);
      this.playCur = new Float64Array(cap);
      this.playNext = new Float64Array(cap);
      this.playOut = new Float64Array(cap);
    }
  }

  // ---------- Activations ----------

  /**
   * Fused arena compilation for a non-Rift, 0-reroll engagement activation:
   * rolls that strictly leave the block are evaluated immediately from `FastTreeArena` into (a, leaves)
   * without entering `this.rolls`; only rolls with at least one intra-block option enter `this.rolls`.
   */
  private compilePlainArena(
    g: number,
    alive: number,
    side: SideIdx,
    foe: number,
    here: number,
    A: Float64Array,
  ): Span {
    const out = this.rolls;
    const from = out.rolls;
    if (alive === 0) {
      out.option(here);
      out.roll(1);
      return span(from, out.rolls, 0, 0, 0, -1, 0);
    }
    const trees = this.setup.trees!;
    const id = trees.getArenaId(g, 'cannons', alive, foe);
    const arena = trees.arena;
    const step = side === 0 ? 1 : this.S1;
    const base = here - foe * step;
    const memberOf = this.memberOf;

    const pStay = arena.pStay[id];
    if (pStay > 0) {
      out.option(here);
      out.roll(pStay);
    }

    let tA = 0;
    let tLeaves = 0;
    let directOpts = 0;

    const fStart = arena.fStart[id];
    const fEnd = arena.fEnd[id];
    const arFP = arena.forcedProb;
    const arFE = arena.forcedEnemy;
    const cStart = arena.cStart[id];
    const cEnd = arena.cEnd[id];
    const arCP = arena.choiceProb;
    const arCO = arena.choiceOff;
    const arCE = arena.choiceEnemy;

    // Fast path: if the target's class has size 1 (e.g. target has no living repairing ships),
    // every enemy hit strictly leaves the block — evaluate directly without checking memberOf!
    const foeClassLen = this.setup.parts[1 - side].classes[side === 0 ? this.curC1 : this.curC0].length;
    if (foeClassLen === 1) {
      for (let i = fStart; i < fEnd; i++) {
        const p = arFP[i];
        tA += p * A[base + arFE[i] * step];
        tLeaves += p;
      }
      directOpts += fEnd - fStart;
      if (side === 0) {
        for (let i = cStart; i < cEnd; i++) {
          let k = arCO[i];
          const kEnd = arCO[i + 1];
          let best = A[base + arCE[k] * step];
          for (k++; k < kEnd; k++) {
            const v = A[base + arCE[k] * step];
            if (v > best) best = v;
          }
          const p = arCP[i];
          tA += p * best;
          tLeaves += p;
          directOpts += kEnd - arCO[i];
        }
      } else {
        for (let i = cStart; i < cEnd; i++) {
          let k = arCO[i];
          const kEnd = arCO[i + 1];
          let best = A[base + arCE[k] * step];
          for (k++; k < kEnd; k++) {
            const v = A[base + arCE[k] * step];
            if (v < best) best = v;
          }
          const p = arCP[i];
          tA += p * best;
          tLeaves += p;
          directOpts += kEnd - arCO[i];
        }
      }
      if (this.work && directOpts > 0) this.work.add(directOpts * WORK_PER_DIRECT);
      return span(from, out.rolls, tA, tLeaves - tA, tLeaves, -1, 0);
    }

    for (let i = fStart; i < fEnd; i++) {
      const dest = base + arFE[i] * step;
      const p = arFP[i];
      if (memberOf[dest] > 0) {
        out.option(dest);
        out.roll(p);
      } else {
        tA += p * A[dest];
        tLeaves += p;
        directOpts++;
      }
    }

    for (let i = cStart; i < cEnd; i++) {
      const kStart = arCO[i];
      const kEnd = arCO[i + 1];
      let stays = false;
      for (let k = kStart; k < kEnd; k++) {
        if (memberOf[base + arCE[k] * step] > 0) {
          stays = true;
          break;
        }
      }
      const p = arCP[i];
      if (stays) {
        for (let k = kStart; k < kEnd; k++) out.option(base + arCE[k] * step);
        out.roll(p);
      } else {
        let best = A[base + arCE[kStart] * step];
        if (side === 0) {
          for (let k = kStart + 1; k < kEnd; k++) {
            const v = A[base + arCE[k] * step];
            if (v > best) best = v;
          }
        } else {
          for (let k = kStart + 1; k < kEnd; k++) {
            const v = A[base + arCE[k] * step];
            if (v < best) best = v;
          }
        }
        tA += p * best;
        tLeaves += p;
        directOpts += kEnd - kStart;
      }
    }
    if (this.work && directOpts > 0) this.work.add(directOpts * WORK_PER_DIRECT);
    return span(from, out.rolls, tA, tLeaves - tA, tLeaves, -1, 0);
  }

  /**
   * Fused arena compilation for a Rift engagement activation:
   * preserves `RiftArena`'s `choiceGroups` compression (skipping repeated `enc`), avoids `[v]` array
   * allocations, and immediately settles leaving rolls without pushing them into `this.rolls`.
   */
  private compileRiftArena(
    g: number,
    alive: number,
    side: SideIdx,
    own: number,
    foe: number,
    here: number,
    A: Float64Array,
    D: Float64Array,
  ): Span {
    const out = this.rolls;
    const from = out.rolls;
    if (alive === 0) {
      out.option(here);
      out.roll(1);
      return span(from, out.rolls, 0, 0, 0, -1, 0);
    }
    const riftTrees = this.setup.riftTrees!;
    const id = riftTrees.getPlanId(g, 'cannons', alive, foe);
    const arena = riftTrees.arena;
    const selfTable = this.setup.selfTables![side];
    const selfS = selfTable.single;
    const selfM = selfTable.multi;
    const ownSelfOff = own * selfTable.stride;
    const ownStep = side === 0 ? this.S1 : 1;
    const foeStep = side === 0 ? 1 : this.S1;
    const base = here - own * ownStep - foe * foeStep;
    const memberOf = this.memberOf;
    const ownClassOf = this.setup.parts[side].classOf;
    const curOwnClass = side === 0 ? this.curC0 : this.curC1;
    const foeCanStay = this.setup.parts[1 - side].classes[side === 0 ? this.curC1 : this.curC0].length > 1;

    const pStay = arena.pStay[id];
    if (pStay > 0) {
      out.option(here);
      out.roll(pStay);
    }

    let tA = 0;
    let tD = 0;
    let tLeaves = 0;
    let directOpts = 0;

    // Forced entries
    const fStart = arena.fStart[id];
    const fEnd = arena.fEnd[id];
    const arFP = arena.forcedProb;
    const arFSelf = arena.forcedSelf;
    const arFFoe = arena.forcedFoe;
    for (let i = fStart; i < fEnd; i++) {
      const p = arFP[i];
      const self = arFSelf[i];
      const f = arFFoe[i];
      const enc = self === 0 ? own : selfS[ownSelfOff + self];
      if (enc >= 0) {
        const dest = base + enc * ownStep + f * foeStep;
        if (memberOf[dest] > 0) {
          out.option(dest);
          out.roll(p);
        } else {
          tA += p * A[dest];
          tD += p * D[dest];
          tLeaves += p;
          directOpts++;
        }
      } else {
        const owns = selfM[-enc - 1];
        const fOff = base + f * foeStep;
        let stays = false;
        for (let oi = 0; oi < owns.length; oi++) {
          if (memberOf[fOff + owns[oi] * ownStep] > 0) {
            stays = true;
            break;
          }
        }
        if (stays) {
          for (let oi = 0; oi < owns.length; oi++) out.option(fOff + owns[oi] * ownStep);
          out.roll(p);
        } else {
          let d0 = fOff + owns[0] * ownStep;
          let bestA = A[d0];
          let bestD = D[d0];
          for (let oi = 1; oi < owns.length; oi++) {
            const d = fOff + owns[oi] * ownStep;
            const ka = A[d];
            const kd = D[d];
            if (
              side === 0
                ? ka > bestA + GAIN || (ka >= bestA - GAIN && kd < bestD - GAIN)
                : kd > bestD + GAIN || (kd >= bestD - GAIN && ka < bestA - GAIN)
            ) {
              bestA = ka;
              bestD = kd;
            }
          }
          tA += p * bestA;
          tD += p * bestD;
          tLeaves += p;
          directOpts += owns.length;
        }
      }
    }

    // Choice groups (grouped by shared foe slice; consecutive identical `enc` values are coalesced/skipped!)
    const cgStart = arena.cgStart[id];
    const cgEnd = arena.cgEnd[id];
    const arCgFoeS = arena.cgFoeStart;
    const arCgFoeE = arena.cgFoeEnd;
    const arCgSpS = arena.cgSpStart;
    const arCgSpE = arena.cgSpEnd;
    const arSpSelf = arena.spSelf;
    const arSpProb = arena.spProb;
    const arCFoe = arena.choiceFoe;

    for (let c = cgStart; c < cgEnd; c++) {
      const kStart = arCgFoeS[c];
      const kEnd = arCgFoeE[c];
      const spStart = arCgSpS[c];
      const spEnd = arCgSpE[c];

      let sp = spStart;
      while (sp < spEnd) {
        const self = arSpSelf[sp];
        const enc = self === 0 ? own : selfS[ownSelfOff + self];
        let pSum = arSpProb[sp];
        sp++;
        // Coalesce consecutive sp entries mapping to the same own state `enc`.
        while (sp < spEnd) {
          const s2 = arSpSelf[sp];
          const enc2 = s2 === 0 ? own : selfS[ownSelfOff + s2];
          if (enc2 !== enc) break;
          pSum += arSpProb[sp];
          sp++;
        }

        if (enc >= 0) {
          const rowOff = base + enc * ownStep;
          let stays = false;
          // Fast reject: choiceGroups always have >= 1 enemy hit, so if foe's class has size 1 (or enc left own's class),
          // NO option can stay in the block!
          if (foeCanStay && ownClassOf[enc] === curOwnClass) {
            for (let k = kStart; k < kEnd; k++) {
              if (memberOf[rowOff + arCFoe[k] * foeStep] > 0) {
                stays = true;
                break;
              }
            }
          }
          if (stays) {
            for (let k = kStart; k < kEnd; k++) out.option(rowOff + arCFoe[k] * foeStep);
            out.roll(pSum);
          } else {
            let d0 = rowOff + arCFoe[kStart] * foeStep;
            let bestA = A[d0];
            let bestD = D[d0];
            if (side === 0) {
              for (let k = kStart + 1; k < kEnd; k++) {
                const d = rowOff + arCFoe[k] * foeStep;
                const ka = A[d];
                if (ka >= bestA - GAIN) {
                  const kd = D[d];
                  if (ka > bestA + GAIN || kd < bestD - GAIN) {
                    bestA = ka;
                    bestD = kd;
                  }
                }
              }
            } else {
              for (let k = kStart + 1; k < kEnd; k++) {
                const d = rowOff + arCFoe[k] * foeStep;
                const kd = D[d];
                if (kd >= bestD - GAIN) {
                  const ka = A[d];
                  if (kd > bestD + GAIN || ka < bestA - GAIN) {
                    bestA = ka;
                    bestD = kd;
                  }
                }
              }
            }
            tA += pSum * bestA;
            tD += pSum * bestD;
            tLeaves += pSum;
            directOpts += kEnd - kStart;
          }
        } else {
          const owns = selfM[-enc - 1];
          let stays = false;
          for (let oi = 0; oi < owns.length && !stays; oi++) {
            if (ownClassOf[owns[oi]] !== curOwnClass) continue;
            const rowOff = base + owns[oi] * ownStep;
            for (let k = kStart; k < kEnd; k++) {
              if (memberOf[rowOff + arCFoe[k] * foeStep] > 0) {
                stays = true;
                break;
              }
            }
          }
          if (stays) {
            for (let oi = 0; oi < owns.length; oi++) {
              const rowOff = base + owns[oi] * ownStep;
              for (let k = kStart; k < kEnd; k++) out.option(rowOff + arCFoe[k] * foeStep);
            }
            out.roll(pSum);
          } else {
            let bestA = side === 0 ? -1 : 2;
            let bestD = side === 0 ? 2 : -1;
            for (let oi = 0; oi < owns.length; oi++) {
              const rowOff = base + owns[oi] * ownStep;
              for (let k = kStart; k < kEnd; k++) {
                const d = rowOff + arCFoe[k] * foeStep;
                const ka = A[d];
                const kd = D[d];
                if (
                  side === 0
                    ? ka > bestA + GAIN || (ka >= bestA - GAIN && kd < bestD - GAIN)
                    : kd > bestD + GAIN || (kd >= bestD - GAIN && ka < bestA - GAIN)
                ) {
                  bestA = ka;
                  bestD = kd;
                }
              }
            }
            tA += pSum * bestA;
            tD += pSum * bestD;
            tLeaves += pSum;
            directOpts += owns.length * (kEnd - kStart);
          }
        }
      }
    }
    if (this.work && directOpts > 0) this.work.add(directOpts * WORK_PER_DIRECT);
    return span(from, out.rolls, tA, tD, tLeaves, -1, 0);
  }

  /** Adds all rolls of group `g` firing missiles (without rerolls). */
  private addAllRolls(g: number, kind: 'cannons' | 'missiles', s0: number, s1: number, rl: number): Span {
    const out = this.rolls;
    const { trees, riftTrees, codecs } = this.setup;
    const side = this.setup.groups[g].side;
    const own = side === 0 ? s0 : s1;
    const foe = side === 0 ? s1 : s0;
    const alive = codecs[side].aliveIn(own, this.local[g]);
    const here = this.code(s0, s1, rl);
    if (alive === 0) {
      const from = out.rolls;
      out.option(here);
      out.roll(1);
      return span(from, out.rolls);
    }
    if (riftTrees) return this.addAllRiftRolls(riftTrees.getPlanId(g, kind, alive, foe), side, own, foe, here);

    const step = side === 0 ? 1 : this.S1;
    const base = here - foe * step;
    const from = out.rolls;
    const id = trees!.getArenaId(g, kind, alive, foe);
    const arena = trees!.arena;
    if (arena.pStay[id] > 0) {
      out.option(here);
      out.roll(arena.pStay[id]);
    }
    for (let i = arena.fStart[id], end = arena.fEnd[id]; i < end; i++) {
      out.option(base + arena.forcedEnemy[i] * step);
      out.roll(arena.forcedProb[i]);
    }
    for (let i = arena.cStart[id], end = arena.cEnd[id]; i < end; i++) {
      for (let k = arena.choiceOff[i], ke = arena.choiceOff[i + 1]; k < ke; k++) out.option(base + arena.choiceEnemy[k] * step);
      out.roll(arena.choiceProb[i]);
    }
    return span(from, out.rolls);
  }

  private rerollOdds = new RerollOdds();
  /** Whether some position's choices went in circles (see averageCircle). */
  private circled = false;

  private rerollPlace(side: SideIdx, own: number, foe: number, here: number, rerolls: number): RerollPlace {
    const ownStep = side === 0 ? this.S1 : 1;
    const enemyStep = side === 0 ? 1 : this.S1;
    return {
      base: here - own * ownStep - foe * enemyStep,
      own,
      ownStep,
      enemyStep,
      spent: this.layer * (side === 0 ? 1 : this.R0),
      rerolls,
      self: this.setup.selfTables?.[side] ?? null,
    };
  }

  /**
   * The cannons of group `g` with rerolls left. A spent reroll never comes back, so every gamble leaves the block and its
   * chances are known. Lists only the first rolls that may stay in the block, with their best gamble as one option.
   */
  private compileRerolls(
    g: number,
    alive: number,
    side: SideIdx,
    own: number,
    foe: number,
    here: number,
    rerolls: number,
    A: Float64Array,
    D: Float64Array | null,
  ): Span {
    const out = this.rolls;
    const t = this.setup.rerolls.get(g, 'cannons', alive, foe);
    const at = this.rerollPlace(side, own, foe, here, rerolls);
    const odds = this.rerollOdds;
    odds.evaluate(t, side, A, D, at, this.memberOf);
    this.work?.add(odds.compared * WORK_PER_COMPARED);

    const result = span(out.rolls, 0, 0, 0, 0, this.open.length);
    result.chanceFrom = out.chances.length;
    const gamble = (r: number) => {
      if (odds.topGambleCode[r] < 0) return;
      const c = span(0, 0, odds.topGambleA[r], odds.topGambleD[r], 1);
      c.gamble = r;
      out.option(~out.chances.length);
      out.chances.push(c);
    };
    const { hasMissRoll, nRolls, rollProb } = t.template;
    if (t.pMiss > 0) {
      out.option(here);
      gamble(0);
      out.roll(t.pMiss);
    }
    for (let r = hasMissRoll ? 1 : 0; r < nRolls; r++) {
      const o = t.rollOutcome[r];
      if (odds.outcomeStays[o] === 0) {
        result.a += rollProb[r] * odds.nodeA[r];
        result.d += rollProb[r] * odds.nodeD[r];
        result.leaves += rollProb[r];
        continue;
      }
      this.keepOptions(t, o, at);
      gamble(r);
      out.roll(rollProb[r]);
    }
    result.to = out.rolls;
    for (let i = result.from; i < result.to; i++) this.open.push(i);
    result.openTo = this.open.length;
    result.chanceTo = out.chances.length;
    return result;
  }

  /** Lists the positions a kept roll may end in at `after = at.rerolls`. */
  private keepOptions(t: RerollTree, outcome: number, at: RerollPlace) {
    const base = at.base;
    const self = t.outcomeSelf[outcome];
    const enc = self === 0 ? at.own : at.self!.single[at.own * at.self!.stride + self];
    for (const own of enc >= 0 ? [enc] : at.self!.multi[-enc - 1])
      for (let k = t.outcomeOff[outcome]; k < t.outcomeOff[outcome + 1]; k++) this.rolls.option(base + own * at.ownStep + t.outcomeEnemies[k] * at.enemyStep);
  }

  /** Forward pass: the first rolls of compileRerolls that weren't listed, `q` times, and the gambles taken after those that were. */
  private pushRerolls(sp: Span, t: RerollTree, side: SideIdx, at: RerollPlace, q: number, A: Float64Array, D: Float64Array | null, add: (code: number, q: number) => void) {
    const odds = this.rerollOdds;
    odds.evaluate(t, side, A, D, at, this.memberOf);
    const { hasMissRoll, nRolls, rollProb } = t.template;
    odds.play(
      t,
      at.rerolls,
      (addNode, addTopGamble) => {
        for (let r = hasMissRoll ? 1 : 0; r < nRolls; r++) {
          if (odds.outcomeStays[t.rollOutcome[r]] === 0) addNode(r, q * rollProb[r]);
        }
        for (let c = sp.chanceFrom; c < sp.chanceTo; c++) {
          const ch = this.rolls.chances[c];
          if (ch.mass > 0) addTopGamble(ch.gamble, ch.mass);
        }
      },
      add,
    );
  }

  /** Lists all positions reachable by a missile reroll activation (for missile phase state discovery). */
  private addRerollReachable(t: RerollTree, at: RerollPlace, next: Set<number>) {
    const { nOutcomes, outcomeSelf, outcomeOff, outcomeEnemies } = t;
    const one = [0];
    for (let o = 0; o < nOutcomes; o++) {
      const self = outcomeSelf[o];
      const enc = self === 0 ? at.own : at.self!.single[at.own * at.self!.stride + self];
      let owns: ArrayLike<number> = one;
      if (enc >= 0) one[0] = enc;
      else owns = at.self!.multi[-enc - 1];
      for (let a = 0; a <= at.rerolls; a++) {
        const base = at.base - (at.rerolls - a) * at.spent;
        for (let oi = 0; oi < owns.length; oi++) {
          const row = base + owns[oi] * at.ownStep;
          for (let k = outcomeOff[o], end = outcomeOff[o + 1]; k < end; k++) next.add(row + outcomeEnemies[k] * at.enemyStep);
        }
      }
    }
  }

  private addAllRiftRolls(id: number, side: SideIdx, own: number, foe: number, here: number): Span {
    const out = this.rolls;
    const { arena } = this.setup.riftTrees!;
    const selfTable = this.setup.selfTables![side];
    const selfS = selfTable.single;
    const selfM = selfTable.multi;
    const ownSelfOff = own * selfTable.stride;
    const ownStep = side === 0 ? this.S1 : 1;
    const foeStep = side === 0 ? 1 : this.S1;
    const base = here - own * ownStep - foe * foeStep;
    const from = out.rolls;
    if (arena.pStay[id] > 0) {
      out.option(here);
      out.roll(arena.pStay[id]);
    }
    for (let i = arena.fStart[id], end = arena.fEnd[id]; i < end; i++) {
      const s = arena.forcedSelf[i];
      const f = arena.forcedFoe[i];
      const enc = s === 0 ? own : selfS[ownSelfOff + s];
      if (enc >= 0) {
        out.option(base + enc * ownStep + f * foeStep);
      } else {
        const owns = selfM[-enc - 1];
        for (let o = 0; o < owns.length; o++) out.option(base + owns[o] * ownStep + f * foeStep);
      }
      out.roll(arena.forcedProb[i]);
    }
    for (let c = arena.cgStart[id], cEnd = arena.cgEnd[id]; c < cEnd; c++) {
      const kStart = arena.cgFoeStart[c];
      const kEnd = arena.cgFoeEnd[c];
      for (let i = arena.cgSpStart[c], sEnd = arena.cgSpEnd[c]; i < sEnd; i++) {
        const s = arena.spSelf[i];
        const enc = s === 0 ? own : selfS[ownSelfOff + s];
        if (enc >= 0) {
          const rowOff = base + enc * ownStep;
          for (let k = kStart; k < kEnd; k++) out.option(rowOff + arena.choiceFoe[k] * foeStep);
        } else {
          const owns = selfM[-enc - 1];
          for (let o = 0; o < owns.length; o++) {
            const rowOff = base + owns[o] * ownStep;
            for (let k = kStart; k < kEnd; k++) out.option(rowOff + arena.choiceFoe[k] * foeStep);
          }
        }
        out.roll(arena.spProb[i]);
      }
    }
    return span(from, out.rolls);
  }

  // ---------- Blocks ----------

  /** Makes a block the present one. False if the battle is over in all of it. */
  private enter(rl: number, c0: number, c1: number): boolean {
    const [p0, p1] = this.setup.parts;
    const m0 = p0.classes[c0];
    const m1 = p1.classes[c1];
    for (let m = 0; m < this.n; m++) this.memberOf[this.members[m]] = 0;
    this.n = 0;
    if (this.ended(m0[0], m1[0])) return false;
    this.rl = rl;
    this.curC0 = c0;
    this.curC1 = c1;
    this.n = m0.length * m1.length;
    if (this.members.length < this.n) {
      this.members = new Int32Array(this.n);
      this.healed = new Int32Array(this.n);
    }
    let k = 0;
    for (let i = 0; i < m0.length; i++) {
      const s0 = m0[i];
      const h0 = p0.place[p0.healed[s0]] * m1.length;
      const base = rl * this.layer + s0 * this.S1;
      for (let j = 0; j < m1.length; j++) {
        const s1 = m1[j];
        const c = base + s1;
        this.members[k] = c;
        this.memberOf[c] = k + 1;
        this.healed[k++] = h0 + p1.place[p1.healed[s1]];
      }
    }
    this.live.length = 0;
    for (let j = 0; j < this.ne; j++) {
      const g = this.cannons[j];
      const side = this.setup.groups[g].side;
      if (this.setup.codecs[side].aliveIn(side === 0 ? m0[0] : m1[0], this.local[g]) > 0) this.live.push(j);
    }
    return true;
  }

  /** Lists the open rolls of every living group from every member, settling leaving rolls directly. */
  private compile() {
    this.rolls.clear();
    this.spans.length = 0;
    this.open.length = 0;
    const codecs = this.setup.codecs;
    const groups = this.setup.groups;
    const r0 = this.rl % this.R0;
    const r1 = Math.floor(this.rl / this.R0);
    const rOff = this.rl * this.layer;

    for (let l = 0; l < this.live.length; l++) {
      const j = this.live[l];
      const g = this.cannons[j];
      const side = groups[g].side;
      const loc = this.local[g];
      const A = this.att[j + 1];
      const D = this.def ? this.def[j + 1] : null;
      const rerolls = side === 0 ? r0 : r1;

      const rollStart = this.rolls.rolls;
      if (this.rift && rerolls === 0) {
        for (let m = 0; m < this.n; m++) {
          const here = this.members[m];
          const s = here - rOff;
          const s0 = Math.floor(s / this.S1);
          const s1 = s - s0 * this.S1;
          const own = side === 0 ? s0 : s1;
          const foe = side === 0 ? s1 : s0;
          const alive = codecs[side].aliveIn(own, loc);
          this.spans.push(this.compileRiftArena(g, alive, side, own, foe, here, A, D!));
        }
        if (this.choice.length < this.rolls.rolls) {
          const next = new Uint16Array(this.rolls.p.length);
          next.set(this.choice);
          this.choice = next;
        }
        this.choice.fill(0, rollStart, this.rolls.rolls);
      } else if (rerolls === 0) {
        for (let m = 0; m < this.n; m++) {
          const here = this.members[m];
          const s = here - rOff;
          const s0 = Math.floor(s / this.S1);
          const s1 = s - s0 * this.S1;
          const own = side === 0 ? s0 : s1;
          const foe = side === 0 ? s1 : s0;
          const alive = codecs[side].aliveIn(own, loc);
          this.spans.push(this.compilePlainArena(g, alive, side, foe, here, A));
        }
        if (this.choice.length < this.rolls.rolls) {
          const next = new Uint16Array(this.rolls.p.length);
          next.set(this.choice);
          this.choice = next;
        }
        this.choice.fill(0, rollStart, this.rolls.rolls);
      } else {
        for (let m = 0; m < this.n; m++) {
          const here = this.members[m];
          const s = here - rOff;
          const s0 = Math.floor(s / this.S1);
          const s1 = s - s0 * this.S1;
          const own = side === 0 ? s0 : s1;
          const foe = side === 0 ? s1 : s0;
          this.spans.push(this.compileRerolls(g, codecs[side].aliveIn(own, loc), side, own, foe, here, rerolls, A, D));
        }
        if (this.choice.length < this.rolls.rolls) {
          const next = new Uint16Array(this.rolls.p.length);
          next.set(this.choice);
          this.choice = next;
        }
        this.choice.fill(0, rollStart, this.rolls.rolls);
      }
    }

    this.work?.add(this.rolls.nOpts * WORK_PER_LISTED);
    if (this.work) {
      let opts = 0;
      const optStart = this.rolls.optStart;
      for (let s = 0; s < this.spans.length; s++) {
        const t = this.spans[s];
        if (t.openFrom < 0) {
          for (let i = t.from; i < t.to; i++) opts += optStart[i + 1] - optStart[i];
        } else {
          for (let n = t.openFrom; n < t.openTo; n++) {
            const i = this.open[n];
            opts += optStart[i + 1] - optStart[i];
          }
        }
      }
      this.openOptions = opts;
    }
  }

  private chanceA = new Float64Array(64);
  private chanceD = new Float64Array(64);
  private chanceKnown = new Int32Array(64);
  private stamp = 0;
  private resA = 0;
  private resD = 0;

  private pickA = 0;
  private pickD = 0;

  /**
   * The shooter's best option for roll `i`, given the chances to win after the activation. The present choice is
   * kept unless another gains something. Results in pickA and pickD; returns whether the choice changed.
   */
  private pick(i: number, shooter: SideIdx, A: Float64Array, D: Float64Array | null, choice: Uint16Array, mutate: boolean): boolean {
    const { optStart, opts } = this.rolls;
    const first = optStart[i];
    const end = optStart[i + 1];
    const present = first + choice[i];
    const o = opts[present];
    let best = present;
    let a = o < 0 ? this.chanceA[~o] : A[o];
    let d = !D ? 1 - a : o < 0 ? this.chanceD[~o] : D[o];
    if (end - first > 1) {
      if (!D) {
        if (shooter === 0) {
          for (let k = first; k < end; k++) {
            const ok = opts[k];
            const ka = ok < 0 ? this.chanceA[~ok] : A[ok];
            if (ka > a + GAIN) {
              a = ka;
              best = k;
            }
          }
        } else {
          for (let k = first; k < end; k++) {
            const ok = opts[k];
            const ka = ok < 0 ? this.chanceA[~ok] : A[ok];
            if (ka < a - GAIN) {
              a = ka;
              best = k;
            }
          }
        }
        d = 1 - a;
      } else {
        for (let k = first; k < end; k++) {
          const ok = opts[k];
          const ka = ok < 0 ? this.chanceA[~ok] : A[ok];
          const kd = ok < 0 ? this.chanceD[~ok] : D[ok];
          const mine = shooter === 0 ? ka - a : kd - d;
          const theirs = shooter === 0 ? kd - d : ka - a;
          if (mine > GAIN || (mine >= -GAIN && theirs < -GAIN)) {
            a = ka;
            d = kd;
            best = k;
          }
        }
      }
    }
    this.pickA = a;
    this.pickD = d;
    if (!mutate || best === present) return false;
    choice[i] = best - first;
    return true;
  }

  /**
   * Argmax option picker used when reconstructing optimal choices for the forward pass:
   * for the attacker, breaks value ties in favor of leaving the block, then smaller `dest` (more damage/progress),
   * preventing zero-progress cycles on tied winning states.
   */
  private pickForForward(i: number, shooter: SideIdx, A: Float64Array, D: Float64Array | null, choice: Uint16Array) {
    const { optStart, opts } = this.rolls;
    const first = optStart[i];
    const end = optStart[i + 1];
    let best = first;
    let bestO = opts[first];
    let a = bestO < 0 ? this.chanceA[~bestO] : A[bestO];
    let d = !D ? 1 - a : bestO < 0 ? this.chanceD[~bestO] : D[bestO];
    let bestLeaves = bestO < 0 || this.memberOf[bestO] === 0;
    for (let k = first + 1; k < end; k++) {
      const ok = opts[k];
      const ka = ok < 0 ? this.chanceA[~ok] : A[ok];
      const kd = !D ? 1 - ka : ok < 0 ? this.chanceD[~ok] : D[ok];
      const mine = shooter === 0 ? ka - a : kd - d;
      const theirs = shooter === 0 ? kd - d : ka - a;
      let better = mine > GAIN || (mine >= -GAIN && theirs < -GAIN);
      if (!better && shooter === 0 && mine >= -GAIN && theirs <= GAIN) {
        const leaves = ok < 0 || this.memberOf[ok] === 0;
        if (leaves !== bestLeaves) better = leaves;
        else if (!leaves && ok < bestO) better = true;
      }
      if (better) {
        a = ka;
        d = kd;
        best = k;
        bestO = ok;
        bestLeaves = ok < 0 || this.memberOf[ok] === 0;
      }
    }
    choice[i] = best - first;
  }

  /** Chances to win over the rolls of `t`, improving the shooter's choices. Results in resA and resD; returns whether one changed. */
  private evaluate(t: Span, shooter: SideIdx, A: Float64Array, D: Float64Array | null, choice: Uint16Array, mutate = true): boolean {
    const { p, optStart, opts, chances } = this.rolls;
    let sumA = t.a;
    let sumD = t.d;
    let changed = false;
    if (t.openFrom < 0) {
      // Fast inline path: all rolls in [t.from .. t.to) are open and hold non-negative positions (no RerollChances).
      const from = t.from;
      const to = t.to;
      if (!D) {
        if (shooter === 0) {
          for (let i = from; i < to; i++) {
            const first = optStart[i];
            const end = optStart[i + 1];
            if (end - first === 1) {
              sumA += p[i] * A[opts[first]];
              continue;
            }
            const present = first + choice[i];
            let best = present;
            let a = A[opts[present]];
            for (let k = first; k < end; k++) {
              const ka = A[opts[k]];
              if (ka > a + GAIN) {
                a = ka;
                best = k;
              }
            }
            if (mutate && best !== present) {
              choice[i] = best - first;
              changed = true;
            }
            sumA += p[i] * a;
          }
        } else {
          for (let i = from; i < to; i++) {
            const first = optStart[i];
            const end = optStart[i + 1];
            if (end - first === 1) {
              sumA += p[i] * A[opts[first]];
              continue;
            }
            const present = first + choice[i];
            let best = present;
            let a = A[opts[present]];
            for (let k = first; k < end; k++) {
              const ka = A[opts[k]];
              if (ka < a - GAIN) {
                a = ka;
                best = k;
              }
            }
            if (mutate && best !== present) {
              choice[i] = best - first;
              changed = true;
            }
            sumA += p[i] * a;
          }
        }
        this.resA = sumA;
        this.resD = 1 - sumA;
        return changed;
      }
      for (let i = from; i < to; i++) {
        const first = optStart[i];
        const end = optStart[i + 1];
        if (end - first === 1) {
          const o = opts[first];
          const pi = p[i];
          sumA += pi * A[o];
          sumD += pi * D[o];
          continue;
        }
        const present = first + choice[i];
        let best = present;
        const o0 = opts[present];
        let a = A[o0];
        let d = D[o0];
        if (shooter === 0) {
          for (let k = first; k < end; k++) {
            const ok = opts[k];
            const ka = A[ok];
            if (ka >= a - GAIN) {
              const kd = D[ok];
              if (ka > a + GAIN || kd < d - GAIN) {
                a = ka;
                d = kd;
                best = k;
              }
            }
          }
        } else {
          for (let k = first; k < end; k++) {
            const ok = opts[k];
            const kd = D[ok];
            if (kd >= d - GAIN) {
              const ka = A[ok];
              if (kd > d + GAIN || ka < a - GAIN) {
                a = ka;
                d = kd;
                best = k;
              }
            }
          }
        }
        if (mutate && best !== present) {
          choice[i] = best - first;
          changed = true;
        }
        const pi = p[i];
        sumA += pi * a;
        sumD += pi * d;
      }
      this.resA = sumA;
      this.resD = sumD;
      return changed;
    }
    const hasChances = chances.length > 0;
    for (let n = t.openFrom; n < t.openTo; n++) {
      const i = this.open[n];
      if (hasChances)
        for (let k = optStart[i]; k < optStart[i + 1]; k++) {
          const c = ~opts[k];
          if (c < 0 || this.chanceKnown[c] === this.stamp) continue;
          if (this.evaluate(chances[c], shooter, A, D, choice, mutate)) changed = true;
          this.chanceA[c] = this.resA;
          this.chanceD[c] = this.resD;
          this.chanceKnown[c] = this.stamp;
        }
      if (this.pick(i, shooter, A, D, choice, mutate)) changed = true;
      sumA += p[i] * this.pickA;
      if (D) sumD += p[i] * this.pickD;
    }
    this.resA = sumA;
    this.resD = D ? sumD : 1 - sumA;
    return changed;
  }

  private forgetChances() {
    this.stamp++;
    const need = this.rolls.chances.length;
    if (this.chanceKnown.length < need) {
      this.chanceA = new Float64Array(need * 2);
      this.chanceD = new Float64Array(need * 2);
      this.chanceKnown = new Int32Array(need * 2);
    }
  }

  /** Plays one round backwards from the values at its end. Returns whether a choice changed. */
  private playRound(mutate = true): boolean {
    this.work?.add(this.openOptions * WORK_PER_OPEN);
    this.forgetChances();
    let changed = false;
    let l = this.live.length - 1;
    const n = this.n;
    const members = this.members;
    for (let j = this.ne - 1; j >= 0; j--) {
      const A = this.att[j + 1];
      const D = this.def ? this.def[j + 1] : null;
      const toA = this.att[j];
      const toD = this.def ? this.def[j] : null;
      if (this.live[l] !== j) {
        for (let m = 0; m < n; m++) {
          const at = members[m];
          toA[at] = A[at];
          if (toD) toD[at] = D![at];
        }
        continue;
      }
      const shooter = this.setup.groups[this.cannons[j]].side;
      const spanBase = l * n;
      for (let m = 0; m < n; m++) {
        if (this.evaluate(this.spans[spanBase + m], shooter, A, D, this.choice, mutate)) changed = true;
        toA[members[m]] = this.resA;
        if (toD) toD[members[m]] = this.resD;
      }
      l--;
    }
    return changed;
  }

  /** Picks optimal choices for all compiled rolls from the converged att/def tables (for forward pass). */
  private pickFromConverged() {
    this.forgetChances();
    const { optStart, opts, chances } = this.rolls;
    const n = this.n;
    for (let l = this.live.length - 1; l >= 0; l--) {
      const j = this.live[l];
      const A = this.att[j + 1];
      const D = this.def ? this.def[j + 1] : null;
      const shooter = this.setup.groups[this.cannons[j]].side;
      const spanBase = l * n;
      for (let m = 0; m < n; m++) {
        const t = this.spans[spanBase + m];
        if (t.openFrom < 0) {
          for (let i = t.from; i < t.to; i++) this.pickForForward(i, shooter, A, D, this.choice);
        } else {
          for (let idx = t.openFrom; idx < t.openTo; idx++) {
            const i = this.open[idx];
            if (chances.length > 0) {
              for (let k = optStart[i]; k < optStart[i + 1]; k++) {
                const c = ~opts[k];
                if (c < 0 || this.chanceKnown[c] === this.stamp) continue;
                this.evaluate(chances[c], shooter, A, D, this.choice, true);
                this.chanceA[c] = this.resA;
                this.chanceD[c] = this.resD;
                this.chanceKnown[c] = this.stamp;
              }
            }
            this.pickForForward(i, shooter, A, D, this.choice);
          }
        }
      }
    }
  }

  /** Sets the values at the end of a round from those at the start of the next. */
  private repairInto(x: ArrayLike<number>, d: ArrayLike<number> | null) {
    const A = this.att[this.ne];
    const D = this.def ? this.def[this.ne] : null;
    const n = this.n;
    const members = this.members;
    const healed = this.healed;
    for (let m = 0; m < n; m++) {
      A[members[m]] = x[healed[m]];
      if (D) D[members[m]] = d![healed[m]];
    }
  }

  private copyStartValues(layers: Float64Array[], dst: Float64Array) {
    const src = layers[0];
    const n = this.n;
    const members = this.members;
    for (let m = 0; m < n; m++) dst[m] = src[members[m]];
  }

  /**
   * Under the present choices, the round is linear in the values at its start: x = A x + b. Fills A and
   * the trailing columns:
   * - non-Rift (`w = n + 2`): `[b_att, leaves]`
   * - Rift     (`w = n + 3`): `[b_att, b_def, leaves]`
   */
  private linearise(): number {
    const n = this.n;
    const rift = this.rift;
    const w = rift ? n + 3 : n + 2;
    const need = n * w;
    if (this.linNext.length < need) {
      const cap = Math.max(need, this.linNext.length * 2, 64);
      this.linNext = new Float64Array(cap);
      this.linCur = new Float64Array(cap);
    }
    this.work?.add(((n * n * n) / 3 + this.rolls.rolls * n) * WORK_PER_CELL);

    let next = this.linNext;
    let cur = this.linCur;
    next.fill(0, 0, need);
    for (let m = 0; m < n; m++) next[m * w + this.healed[m]] = 1;

    const { p, optStart, opts, chances } = this.rolls;
    const choice = this.choice;
    const memberOf = this.memberOf;
    const leavesCol = rift ? n + 2 : n + 1;

    const addSpan = (row: number, t: Span, scale: number, A: Float64Array, D: Float64Array | null) => {
      cur[row + n] += scale * t.a;
      if (rift) cur[row + n + 1] += scale * t.d;
      cur[row + leavesCol] += scale * t.leaves;
      if (t.openFrom < 0) {
        for (let i = t.from; i < t.to; i++) {
          const o = opts[optStart[i] + choice[i]];
          const q = scale * p[i];
          const m = memberOf[o] - 1;
          if (m >= 0) {
            const src = m * w;
            for (let k = 0; k < w; k++) cur[row + k] += q * next[src + k];
          } else {
            cur[row + n] += q * A[o];
            if (rift) cur[row + n + 1] += q * D![o];
            cur[row + leavesCol] += q;
          }
        }
      } else {
        for (let idx = t.openFrom; idx < t.openTo; idx++) {
          const i = this.open[idx];
          const o = opts[optStart[i] + choice[i]];
          const q = scale * p[i];
          if (o < 0) {
            addSpan(row, chances[~o], q, A, D);
            continue;
          }
          const m = memberOf[o] - 1;
          if (m >= 0) {
            const src = m * w;
            for (let k = 0; k < w; k++) cur[row + k] += q * next[src + k];
          } else {
            cur[row + n] += q * A[o];
            if (rift) cur[row + n + 1] += q * D![o];
            cur[row + leavesCol] += q;
          }
        }
      }
    };

    for (let l = this.live.length - 1; l >= 0; l--) {
      const A = this.att[this.live[l] + 1];
      const D = this.def ? this.def[this.live[l] + 1] : null;
      cur.fill(0, 0, need);
      const spanBase = l * n;
      for (let m = 0; m < n; m++) addSpan(m * w, this.spans[spanBase + m], 1, A, D);
      const tmp = cur;
      cur = next;
      next = tmp;
    }
    this.linNext = next;
    this.linCur = cur;
    this.A = next;
    return w;
  }

  /**
   * Takes positions out of the system one by one, sending their traffic to the others. A pivot is the chance to go
   * anywhere else, a sum of positive terms, so it is 0 exactly when the battle can never leave that position.
   */
  private eliminate(w: number) {
    const { A, n, rift } = this;
    if (this.pivot.length < n) this.pivot = new Float64Array(n);
    const pivot = this.pivot;
    const leavesCol = rift ? n + 2 : n + 1;
    for (let i = n - 1; i >= 0; i--) {
      const row = i * w;
      let s = A[row + leavesCol];
      for (let k = 0; k < i; k++) s += A[row + k];
      pivot[i] = s;
      if (s === 0) {
        for (let r = 0; r < i; r++) {
          const rOff = r * w;
          const q = A[rOff + i];
          if (q === 0) continue;
          if (rift) A[rOff + n + 1] += q; // never ends: the defender's
          A[rOff + leavesCol] += q;
        }
      } else {
        const invS = 1 / s;
        for (let r = 0; r < i; r++) {
          const rOff = r * w;
          const q = A[rOff + i];
          if (q === 0) continue;
          const f = q * invS;
          for (let k = 0; k < i; k++) A[rOff + k] += f * A[row + k];
          A[rOff + n] += f * A[row + n];
          A[rOff + n + 1] += f * A[row + n + 1];
          if (rift) A[rOff + n + 2] += f * A[row + n + 2];
        }
      }
    }
  }

  private solveLinear(w: number) {
    const { A, n, pivot, rift } = this;
    const x = this.solX;
    if (!rift) {
      for (let i = 0; i < n; i++) {
        const piv = pivot[i];
        if (piv === 0) {
          x[i] = 0;
          continue;
        }
        const row = i * w;
        let a = A[row + n];
        for (let k = 0; k < i; k++) a += A[row + k] * x[k];
        x[i] = a / piv;
      }
      return;
    }
    const d = this.solD;
    for (let i = 0; i < n; i++) {
      const piv = pivot[i];
      if (piv === 0) {
        x[i] = 0;
        d[i] = 1;
        continue;
      }
      const row = i * w;
      let a = A[row + n];
      let b = A[row + n + 1];
      for (let k = 0; k < i; k++) {
        const v = A[row + k];
        a += v * x[k];
        b += v * d[k];
      }
      x[i] = a / piv;
      d[i] = b / piv;
    }
  }

  private solveBlock() {
    this.states += this.n * this.live.length;
    if (this.n === 1 && this.rl === 0) {
      if (this.rift) this.solveSingleRift();
      else this.solveSingle();
      return;
    }
    const n = this.n;
    this.ensureScratch(n);
    this.compile();
    if (n > DIRECT_FIRST && !this.rift && this.playUntilSettled(n)) return;
    if (n <= DIRECT_MAX) {
      const curX = this.curX;
      const curD = this.rift ? this.curD : null;
      curX.fill(0, 0, n);
      if (curD) curD.fill(1, 0, n);
      for (let k = 0; k < WARM_UP; k++) {
        this.repairInto(curX, curD);
        this.playRound();
        this.copyStartValues(this.att, curX);
        if (curD) this.copyStartValues(this.def!, curD);
      }
      const floor = this.floorX;
      for (let m = 0; m < n; m++) floor[m] = curX[m];
      for (let k = 0; k < MAX_IMPROVEMENTS; k++) {
        const w = this.linearise();
        this.eliminate(w);
        this.solveLinear(w);
        this.repairInto(this.solX, this.rift ? this.solD : null);
        if (this.playRound()) continue;
        const att0 = this.att[0];
        const members = this.members;
        let ok = true;
        for (let m = 0; m < n && ok; m++) {
          const xm = this.solX[m];
          ok = Math.abs(att0[members[m]] - xm) <= RESIDUAL && (this.rift || xm >= floor[m] - RESIDUAL);
        }
        if (ok) return;
        break;
      }
    }
    const mayCircle = this.rift && this.nR > 1;
    if (this.playUntilSettled(mayCircle ? CIRCLING_AFTER : MAX_ROUNDS)) return;
    if (!mayCircle || !this.averageCircle()) throw new TooLargeError(this.opts.stateLimit ?? REPAIR_STATE_LIMIT);
  }

  /**
   * With draws, one side's gain isn't always the other's loss, and the best choices of the two can follow each other in
   * circles for ever. The chances then swing a little: takes their average, or returns false if they swing too much.
   */
  private averageCircle(): boolean {
    this.circled = true;
    const { n, members } = this;
    const layers = [...this.att, ...this.def!];
    const sums = layers.map(() => new Float64Array(n));
    const least = layers.map(() => new Float64Array(n).fill(1));
    const most = layers.map(() => new Float64Array(n));
    for (let round = 0; round < CIRCLING_ROUNDS; round++) {
      this.repairInto(this.curX, this.curD);
      this.playRound();
      this.copyStartValues(this.att, this.curX);
      this.copyStartValues(this.def!, this.curD);
      layers.forEach((V, i) => {
        for (let m = 0; m < n; m++) {
          const v = V[members[m]];
          sums[i][m] += v;
          if (v < least[i][m]) least[i][m] = v;
          if (v > most[i][m]) most[i][m] = v;
        }
      });
    }
    if (most.some((top, i) => top.some((v, m) => v - least[i][m] > CIRCLING_MAX))) return false;
    layers.forEach((V, i) => {
      for (let m = 0; m < n; m++) V[members[m]] = sums[i][m] / CIRCLING_ROUNDS;
    });
    return true;
  }

  /** Plays rounds from below and above until the two agree. Gives up when that would take more than `most` rounds. */
  private playUntilSettled(most: number): boolean {
    const n = this.n;
    this.ensureScratch(n);
    const low = this.curX;
    const high = this.highX;
    const d = this.rift ? this.curD : null;
    const tmpX = this.tmpX;
    const tmpD = this.rift ? this.tmpD : null;
    low.fill(0, 0, n);
    high.fill(1, 0, n);
    if (d) d.fill(1, 0, n);
    let before = Infinity;
    for (let round = 0; round < most; round++) {
      let gap = 0;
      if (this.rift) {
        // Draws make the two sides' aims differ, so there are no bounds. Judge by how fast changes shrink.
        this.repairInto(low, d);
        this.playRound();
        this.copyStartValues(this.att, tmpX);
        this.copyStartValues(this.def!, tmpD!);
        let moved = 0;
        for (let m = 0; m < n; m++) {
          const dx = Math.abs(tmpX[m] - low[m]);
          const dy = Math.abs(tmpD![m] - d![m]);
          if (dx > moved) moved = dx;
          if (dy > moved) moved = dy;
          low[m] = tmpX[m];
          d![m] = tmpD![m];
        }
        const rate = moved / before;
        before = moved;
        gap = moved === 0 ? 0 : rate < 1 ? moved / (1 - rate) : 1;
        if (gap <= BOUND) return true;
        continue;
      }
      // High bound pass doesn't need to mutate `this.choice`, avoiding thrashing choices between high & low passes.
      this.repairInto(high, null);
      this.playRound(false);
      this.copyStartValues(this.att, high);
      // Last, so that the choices and values kept are those from below.
      this.repairInto(low, null);
      this.playRound(true);
      this.copyStartValues(this.att, low);
      for (let m = 0; m < n; m++) {
        const diff = high[m] - low[m];
        if (diff > gap) gap = diff;
      }
      if (gap <= BOUND) return true;
      // Rounds still needed at the present pace.
      if (round >= 8 && round + Math.log(BOUND / gap) / Math.log(gap / before) > most) return false;
      before = gap;
    }
    return false;
  }

  /** A block of one position, without Rift weapons or rerolls: every hit leaves it. Zero allocations via FastTreeArena. */
  private solveSingle() {
    const at = this.members[0];
    const L = this.live.length;
    const as = this.singleAs;
    const bs = this.singleBs;
    const trees = this.setup.trees!;
    const arena = trees.arena;
    const codecs = this.setup.codecs;
    const groups = this.setup.groups;
    const s0 = Math.floor(at / this.S1);
    const s1 = at - s0 * this.S1;

    let a = 0;
    let b = 1;
    let directOpts = 0;

    for (let l = L - 1; l >= 0; l--) {
      const j = this.live[l];
      const g = this.cannons[j];
      const side = groups[g].side;
      const own = side === 0 ? s0 : s1;
      const foe = side === 0 ? s1 : s0;
      const step = side === 0 ? 1 : this.S1;
      const id = trees.getArenaId(g, 'cannons', codecs[side].aliveIn(own, this.local[g]), foe);
      // Read arena typed arrays after getArenaId (which may grow the arena).
      const arFP = arena.forcedProb;
      const arFE = arena.forcedEnemy;
      const arCP = arena.choiceProb;
      const arCO = arena.choiceOff;
      const arCE = arena.choiceEnemy;
      const V = this.att[j + 1];
      const base = at - foe * step;
      let sum = 0;
      const fs = arena.fStart[id];
      const fe = arena.fEnd[id];
      for (let i = fs; i < fe; i++) sum += arFP[i] * V[base + arFE[i] * step];
      directOpts += fe - fs;
      const cs = arena.cStart[id];
      const ce = arena.cEnd[id];
      if (side === 0) {
        for (let i = cs; i < ce; i++) {
          let k = arCO[i];
          const end = arCO[i + 1];
          let best = V[base + arCE[k] * step];
          for (k++; k < end; k++) {
            const v = V[base + arCE[k] * step];
            if (v > best) best = v;
          }
          sum += arCP[i] * best;
          directOpts += end - arCO[i];
        }
      } else {
        for (let i = cs; i < ce; i++) {
          let k = arCO[i];
          const end = arCO[i + 1];
          let best = V[base + arCE[k] * step];
          for (k++; k < end; k++) {
            const v = V[base + arCE[k] * step];
            if (v < best) best = v;
          }
          sum += arCP[i] * best;
          directOpts += end - arCO[i];
        }
      }
      const pStay = arena.pStay[id];
      a = sum + pStay * a;
      b *= pStay;
      as[l] = a;
      bs[l] = b;
    }
    if (this.work && directOpts > 0) this.work.add(directOpts * WORK_PER_DIRECT);
    const x = b >= 1 ? 0 : a / (1 - b);
    this.att[this.ne][at] = x;
    for (let j = this.ne - 1, l = L - 1; j >= 0; j--) {
      if (this.live[l] === j) {
        this.att[j][at] = as[l] + bs[l] * x;
        l--;
      } else this.att[j][at] = this.att[j + 1][at];
    }
  }

  /** A block of one position with Rift weapons (no rerolls): every hit (enemy or self) leaves it. Direct RiftArena evaluation. */
  private solveSingleRift() {
    const at = this.members[0];
    const L = this.live.length;
    const asA = this.singleAs;
    const asD = this.singleAsD;
    const bs = this.singleBs;
    const riftTrees = this.setup.riftTrees!;
    const arena = riftTrees.arena;
    const codecs = this.setup.codecs;
    const groups = this.setup.groups;
    const selfTables = this.setup.selfTables!;
    const s0 = Math.floor(at / this.S1);
    const s1 = at - s0 * this.S1;

    let aA = 0;
    let aD = 0;
    let b = 1;
    let directOpts = 0;

    for (let l = L - 1; l >= 0; l--) {
      const j = this.live[l];
      const g = this.cannons[j];
      const side = groups[g].side;
      const own = side === 0 ? s0 : s1;
      const foe = side === 0 ? s1 : s0;
      const ownStep = side === 0 ? this.S1 : 1;
      const foeStep = side === 0 ? 1 : this.S1;
      const base = at - own * ownStep - foe * foeStep;
      const id = riftTrees.getPlanId(g, 'cannons', codecs[side].aliveIn(own, this.local[g]), foe);
      // Read arena typed arrays after getPlanId (which may grow the arena).
      const arFP = arena.forcedProb;
      const arFSelf = arena.forcedSelf;
      const arFFoe = arena.forcedFoe;
      const arCgFoeS = arena.cgFoeStart;
      const arCgFoeE = arena.cgFoeEnd;
      const arCgSpS = arena.cgSpStart;
      const arCgSpE = arena.cgSpEnd;
      const arSpSelf = arena.spSelf;
      const arSpProb = arena.spProb;
      const arCFoe = arena.choiceFoe;
      const VA = this.att[j + 1];
      const VD = this.def![j + 1];
      const selfTable = selfTables[side];
      const selfS = selfTable.single;
      const selfM = selfTable.multi;
      const ownSelfOff = own * selfTable.stride;

      let sumA = 0;
      let sumD = 0;

      for (let i = arena.fStart[id], fe = arena.fEnd[id]; i < fe; i++) {
        const p = arFP[i];
        const s = arFSelf[i];
        const f = arFFoe[i];
        const enc = s === 0 ? own : selfS[ownSelfOff + s];
        if (enc >= 0) {
          const d = base + enc * ownStep + f * foeStep;
          sumA += p * VA[d];
          sumD += p * VD[d];
          directOpts++;
        } else {
          const owns = selfM[-enc - 1];
          const fOff = base + f * foeStep;
          let idx0 = fOff + owns[0] * ownStep;
          let bestA = VA[idx0];
          let bestD = VD[idx0];
          for (let oi = 1; oi < owns.length; oi++) {
            const idx = fOff + owns[oi] * ownStep;
            const ka = VA[idx];
            const kd = VD[idx];
            if (
              side === 0
                ? ka > bestA + GAIN || (ka >= bestA - GAIN && kd < bestD - GAIN)
                : kd > bestD + GAIN || (kd >= bestD - GAIN && ka < bestA - GAIN)
            ) {
              bestA = ka;
              bestD = kd;
            }
          }
          sumA += p * bestA;
          sumD += p * bestD;
          directOpts += owns.length;
        }
      }

      for (let c = arena.cgStart[id], cEnd = arena.cgEnd[id]; c < cEnd; c++) {
        const kStart = arCgFoeS[c];
        const kEnd = arCgFoeE[c];
        let prevEnc = -2147483648;
        let bestA = 0;
        let bestD = 0;
        for (let sp = arCgSpS[c], sEnd = arCgSpE[c]; sp < sEnd; sp++) {
          const s = arSpSelf[sp];
          const enc = s === 0 ? own : selfS[ownSelfOff + s];
          if (enc !== prevEnc) {
            prevEnc = enc;
            if (enc >= 0) {
              const rowOff = base + enc * ownStep;
              let d0 = rowOff + arCFoe[kStart] * foeStep;
              bestA = VA[d0];
              bestD = VD[d0];
              if (side === 0) {
                for (let k = kStart + 1; k < kEnd; k++) {
                  const d = rowOff + arCFoe[k] * foeStep;
                  const ka = VA[d];
                  if (ka >= bestA - GAIN) {
                    const kd = VD[d];
                    if (ka > bestA + GAIN || kd < bestD - GAIN) {
                      bestA = ka;
                      bestD = kd;
                    }
                  }
                }
              } else {
                for (let k = kStart + 1; k < kEnd; k++) {
                  const d = rowOff + arCFoe[k] * foeStep;
                  const kd = VD[d];
                  if (kd >= bestD - GAIN) {
                    const ka = VA[d];
                    if (kd > bestD + GAIN || ka < bestA - GAIN) {
                      bestA = ka;
                      bestD = kd;
                    }
                  }
                }
              }
              directOpts += kEnd - kStart;
            } else {
              const owns = selfM[-enc - 1];
              bestA = side === 0 ? -1 : 2;
              bestD = side === 0 ? 2 : -1;
              for (let oi = 0; oi < owns.length; oi++) {
                const rowOff = base + owns[oi] * ownStep;
                for (let k = kStart; k < kEnd; k++) {
                  const d = rowOff + arCFoe[k] * foeStep;
                  const ka = VA[d];
                  const kd = VD[d];
                  if (
                    side === 0
                      ? ka > bestA + GAIN || (ka >= bestA - GAIN && kd < bestD - GAIN)
                      : kd > bestD + GAIN || (kd >= bestD - GAIN && ka < bestA - GAIN)
                  ) {
                    bestA = ka;
                    bestD = kd;
                  }
                }
              }
              directOpts += owns.length * (kEnd - kStart);
            }
          }
          const p = arSpProb[sp];
          sumA += p * bestA;
          sumD += p * bestD;
        }
      }

      const pStay = arena.pStay[id];
      aA = sumA + pStay * aA;
      aD = sumD + pStay * aD;
      b *= pStay;
      asA[l] = aA;
      asD[l] = aD;
      bs[l] = b;
    }

    if (this.work && directOpts > 0) this.work.add(directOpts * WORK_PER_DIRECT);
    let xA: number;
    let xD: number;
    if (b >= 1) {
      xA = 0;
      xD = 1;
    } else {
      const inv = 1 / (1 - b);
      xA = aA * inv;
      xD = aD * inv;
    }
    this.att[this.ne][at] = xA;
    this.def![this.ne][at] = xD;
    for (let j = this.ne - 1, l = L - 1; j >= 0; j--) {
      if (this.live[l] === j) {
        const bl = bs[l];
        this.att[j][at] = asA[l] + bl * xA;
        this.def![j][at] = asD[l] + bl * xD;
        l--;
      } else {
        this.att[j][at] = this.att[j + 1][at];
        this.def![j][at] = this.def![j + 1][at];
      }
    }
  }

  private blockId = (rl: number, c0: number, c1: number) =>
    (rl * this.setup.parts[0].classes.length + c0) * this.setup.parts[1].classes.length + c1;

  /** Solves every position of the engagement rounds. */
  solveEngagement() {
    const [p0, p1] = this.setup.parts;
    let told = 0;
    for (let rl = 0; rl < this.nR; rl++)
      for (let c0 = 0; c0 < p0.classes.length; c0++) {
        for (let c1 = 0; c1 < p1.classes.length; c1++) {
          if (this.ne > 0 && this.enter(rl, c0, c1)) {
            this.solveBlock();
            continue;
          }
          const [a, d] = this.ended(p0.classes[c0][0], p1.classes[c1][0]) ?? [0, 1];
          for (const s0 of p0.classes[c0])
            for (const s1 of p1.classes[c1])
              for (let j = 0; j <= this.ne; j++) {
                this.att[j][this.code(s0, s1, rl)] = a;
                if (this.def) this.def[j][this.code(s0, s1, rl)] = d;
              }
        }
        if (this.states - told > 200_000) {
          told = this.states;
          this.opts.onProgress?.(told);
        }
      }
  }

  // ---------- Whole battle ----------

  run(): BattleResult {
    const { codecs, groups, sides } = this.setup;
    this.solveEngagement();

    // Missiles: list the positions they can lead to, then work out the odds backwards.
    const start = this.code(codecs[0].fresh, codecs[1].fresh, this.nR - 1);
    const over = (c: number) => {
      const s = c % this.layer;
      return s < this.S1 || s % this.S1 === 0;
    };
    interface RerollShot {
      tree: RerollTree;
      at: RerollPlace;
      snap: RerollSnapshot | null;
    }
    interface Shot {
      span: Span | null;
      reroll: RerollShot | null;
      a: number;
      d: number;
    }
    const steps: Map<number, Shot>[] = [];
    this.rolls.clear();
    this.open.length = 0;
    let at = new Set([start]);
    for (const g of this.missiles) {
      const step = new Map<number, Shot>();
      const next = new Set<number>();
      const side = groups[g].side;
      const loc = this.local[g];
      for (const c of at) {
        if (over(c)) {
          next.add(c);
          continue;
        }
        const s = c % this.layer;
        const s0 = Math.floor(s / this.S1);
        const s1 = s - s0 * this.S1;
        const rl = Math.floor(c / this.layer);
        const own = side === 0 ? s0 : s1;
        const foe = side === 0 ? s1 : s0;
        const alive = codecs[side].aliveIn(own, loc);
        const rerolls = side === 0 ? rl % this.R0 : Math.floor(rl / this.R0);
        if (alive > 0 && rerolls > 0) {
          const tree = this.setup.rerolls.get(g, 'missiles', alive, foe);
          const place = this.rerollPlace(side, own, foe, c, rerolls);
          this.addRerollReachable(tree, place, next);
          step.set(c, { span: null, reroll: { tree, at: place, snap: null }, a: 0, d: 0 });
        } else {
          const before = this.rolls.nOpts;
          step.set(c, { span: this.addAllRolls(g, 'missiles', s0, s1, rl), reroll: null, a: 0, d: 0 });
          for (let k = before; k < this.rolls.nOpts; k++) if (this.rolls.opts[k] >= 0) next.add(this.rolls.opts[k]);
        }
      }
      steps.push(step);
      this.states += step.size;
      at = next;
    }
    // No block here: every roll stays open.
    for (const t of [...this.rolls.chances, ...steps.flatMap((step) => [...step.values()].map((shot) => shot.span).filter((s): s is Span => s !== null))]) {
      t.openFrom = this.open.length;
      for (let i = t.from; i < t.to; i++) this.open.push(i);
      t.openTo = this.open.length;
    }
    const choice = new Uint16Array(this.rolls.rolls);
    // Values after the last missiles are those at the start of the first round. Written over step by step in a copy.
    let A = this.att[0];
    let D = this.def ? this.def[0] : null;
    if (steps.length > 0) {
      A = A.slice();
      D = D && D.slice();
    }
    for (let i = steps.length - 1; i >= 0; i--) {
      this.forgetChances();
      const side = groups[this.missiles[i]].side;
      for (const [, shot] of steps[i]) {
        if (shot.span) {
          this.evaluate(shot.span, side, A, D, choice);
          shot.a = this.resA;
          shot.d = this.resD;
        } else {
          const rs = shot.reroll!;
          this.rerollOdds.evaluate(rs.tree, side, A, D, rs.at, null);
          this.work?.add(this.rerollOdds.compared * WORK_PER_COMPARED);
          const rp = rs.tree.template.rollProb;
          const R = rs.tree.template.nRolls;
          let sa = 0;
          let sd = 0;
          for (let r = 0; r < R; r++) {
            sa += rp[r] * this.rerollOdds.nodeA[r];
            sd += rp[r] * this.rerollOdds.nodeD[r];
          }
          shot.a = sa;
          shot.d = sd;
          if (!this.opts.oddsOnly) rs.snap = this.rerollOdds.snapshot(rs.tree, rs.at.rerolls);
        }
      }
      for (const [c, shot] of steps[i]) {
        A[c] = shot.a;
        if (D) D[c] = shot.d;
      }
    }

    const attackerWin = A[start];
    const slot = (g: number) => ({ side: groups[g].side, index: groups[g].index });
    const result: BattleResult = {
      attackerWin,
      defenderWin: D ? D[start] : 1 - attackerWin,
      outcomes: [],
      states: this.states,
      firingOrder: this.cannons.map((g) => (groups[g].side === 0 ? 'Attacker: ' : 'Defender: ') + groups[g].profile.label),
      order: { missiles: this.missiles.map(slot), cannons: this.cannons.map(slot) },
    };
    if (this.opts.oddsOnly) return result;

    // Survivors: push the chances forwards along the choices made.
    let mass = new Map([[start, 1]]);
    steps.forEach((step) => {
      const next = new Map<number, number>();
      const add = (c: number, q: number) => next.set(c, (next.get(c) ?? 0) + q);
      for (const [c, q] of mass) {
        const shot = step.get(c);
        if (shot?.span) this.push(shot.span, q, choice, add);
        else if (shot?.reroll) this.rerollOdds.playSnapshot(shot.reroll.tree, shot.reroll.at.rerolls, shot.reroll.snap!, q, add);
        else add(c, q);
      }
      mass = next;
    });
    const ends = this.pushEngagement(mass);
    result.outcomes = this.collect(ends, sides);
    if (this.circled) this.matchOdds(result);
    return result;
  }

  /** After averageCircle, the odds are those of several choices and the survivors those of one: scales the survivors to the odds. */
  private matchOdds({ attackerWin, defenderWin, outcomes }: BattleResult) {
    const odds = { attacker: attackerWin, defender: defenderWin, draw: 1 - attackerWin - defenderWin };
    const totals = { attacker: 0, defender: 0, draw: 0 };
    for (const o of outcomes) totals[o.winner] += o.probability;
    for (const o of outcomes) o.probability *= odds[o.winner] / totals[o.winner];
    outcomes.sort((a, b) => b.probability - a.probability);
  }

  private push(t: Span, q: number, choice: Uint16Array, add: (code: number, q: number) => void) {
    const { p, optStart, opts, chances } = this.rolls;
    for (let i = t.from; i < t.to; i++) {
      const o = opts[optStart[i] + choice[i]];
      if (o >= 0) add(o, q * p[i]);
      else if (chances[~o].gamble >= 0) chances[~o].mass += q * p[i]; // played by pushRerolls
      else this.push(chances[~o], q * p[i], choice, add);
    }
  }

  /**
   * Pushes leaving rolls directly from `FastTreeArena` or `RiftArena` (rolls that were settled on the fly
   * during fused `compile()`, or all non-stay rolls of an `n === 1` block when `onlyLeaving === false`).
   */
  private pushArenaDirect(
    g: number,
    alive: number,
    side: SideIdx,
    own: number,
    foe: number,
    here: number,
    q: number,
    nextJ: number,
    A: Float64Array,
    D: Float64Array | null,
    onlyLeaving: boolean,
    arrive: (code: number, j: number, dq: number) => void,
  ) {
    if (alive === 0) return;
    const memberOf = this.memberOf;
    if (!this.rift) {
      const trees = this.setup.trees!;
      const id = trees.getArenaId(g, 'cannons', alive, foe);
      const arena = trees.arena;
      const step = side === 0 ? 1 : this.S1;
      const base = here - foe * step;
      for (let i = arena.fStart[id], fe = arena.fEnd[id]; i < fe; i++) {
        const dest = base + arena.forcedEnemy[i] * step;
        if (onlyLeaving && memberOf[dest] > 0) continue;
        arrive(dest, nextJ, q * arena.forcedProb[i]);
      }
      for (let i = arena.cStart[id], ce = arena.cEnd[id]; i < ce; i++) {
        const kStart = arena.choiceOff[i];
        const kEnd = arena.choiceOff[i + 1];
        if (onlyLeaving) {
          let stays = false;
          for (let k = kStart; k < kEnd; k++) {
            if (memberOf[base + arena.choiceEnemy[k] * step] > 0) {
              stays = true;
              break;
            }
          }
          if (stays) continue;
        }
        let bestDest = base + arena.choiceEnemy[kStart] * step;
        let bestA = A[bestDest];
        if (side === 0) {
          for (let k = kStart + 1; k < kEnd; k++) {
            const d = base + arena.choiceEnemy[k] * step;
            const v = A[d];
            if (v > bestA + GAIN) {
              bestA = v;
              bestDest = d;
            }
          }
        } else {
          for (let k = kStart + 1; k < kEnd; k++) {
            const d = base + arena.choiceEnemy[k] * step;
            const v = A[d];
            if (v < bestA - GAIN) {
              bestA = v;
              bestDest = d;
            }
          }
        }
        arrive(bestDest, nextJ, q * arena.choiceProb[i]);
      }
      return;
    }

    const riftTrees = this.setup.riftTrees!;
    const id = riftTrees.getPlanId(g, 'cannons', alive, foe);
    const arena = riftTrees.arena;
    const selfTable = this.setup.selfTables![side];
    const selfS = selfTable.single;
    const selfM = selfTable.multi;
    const ownSelfOff = own * selfTable.stride;
    const ownStep = side === 0 ? this.S1 : 1;
    const foeStep = side === 0 ? 1 : this.S1;
    const base = here - own * ownStep - foe * foeStep;
    const ownClassOf = this.setup.parts[side].classOf;
    const curOwnClass = side === 0 ? this.curC0 : this.curC1;
    const VD = D!;

    for (let i = arena.fStart[id], fe = arena.fEnd[id]; i < fe; i++) {
      const s = arena.forcedSelf[i];
      const f = arena.forcedFoe[i];
      const enc = s === 0 ? own : selfS[ownSelfOff + s];
      if (enc >= 0) {
        const dest = base + enc * ownStep + f * foeStep;
        if (onlyLeaving && memberOf[dest] > 0) continue;
        arrive(dest, nextJ, q * arena.forcedProb[i]);
      } else {
        const owns = selfM[-enc - 1];
        const fOff = base + f * foeStep;
        if (onlyLeaving) {
          let stays = false;
          for (let oi = 0; oi < owns.length; oi++) {
            if (memberOf[fOff + owns[oi] * ownStep] > 0) {
              stays = true;
              break;
            }
          }
          if (stays) continue;
        }
        let bestDest = fOff + owns[0] * ownStep;
        let bestA = A[bestDest];
        let bestD = VD[bestDest];
        for (let oi = 1; oi < owns.length; oi++) {
          const d = fOff + owns[oi] * ownStep;
          const ka = A[d];
          const kd = VD[d];
          if (
            side === 0
              ? ka > bestA + GAIN || (ka >= bestA - GAIN && kd < bestD - GAIN)
              : kd > bestD + GAIN || (kd >= bestD - GAIN && ka < bestA - GAIN)
          ) {
            bestA = ka;
            bestD = kd;
            bestDest = d;
          }
        }
        arrive(bestDest, nextJ, q * arena.forcedProb[i]);
      }
    }

    for (let c = arena.cgStart[id], cEnd = arena.cgEnd[id]; c < cEnd; c++) {
      const kStart = arena.cgFoeStart[c];
      const kEnd = arena.cgFoeEnd[c];
      const spStart = arena.cgSpStart[c];
      const spEnd = arena.cgSpEnd[c];
      let sp = spStart;
      while (sp < spEnd) {
        const s = arena.spSelf[sp];
        const enc = s === 0 ? own : selfS[ownSelfOff + s];
        let pSum = arena.spProb[sp];
        sp++;
        while (sp < spEnd) {
          const s2 = arena.spSelf[sp];
          const enc2 = s2 === 0 ? own : selfS[ownSelfOff + s2];
          if (enc2 !== enc) break;
          pSum += arena.spProb[sp];
          sp++;
        }
        if (enc >= 0) {
          const rowOff = base + enc * ownStep;
          if (onlyLeaving && ownClassOf[enc] === curOwnClass) {
            let stays = false;
            for (let k = kStart; k < kEnd; k++) {
              if (memberOf[rowOff + arena.choiceFoe[k] * foeStep] > 0) {
                stays = true;
                break;
              }
            }
            if (stays) continue;
          }
          let bestDest = rowOff + arena.choiceFoe[kStart] * foeStep;
          let bestA = A[bestDest];
          let bestD = VD[bestDest];
          if (side === 0) {
            for (let k = kStart + 1; k < kEnd; k++) {
              const d = rowOff + arena.choiceFoe[k] * foeStep;
              const ka = A[d];
              if (ka >= bestA - GAIN) {
                const kd = VD[d];
                if (ka > bestA + GAIN || kd < bestD - GAIN) {
                  bestA = ka;
                  bestD = kd;
                  bestDest = d;
                }
              }
            }
          } else {
            for (let k = kStart + 1; k < kEnd; k++) {
              const d = rowOff + arena.choiceFoe[k] * foeStep;
              const kd = VD[d];
              if (kd >= bestD - GAIN) {
                const ka = A[d];
                if (kd > bestD + GAIN || ka < bestA - GAIN) {
                  bestA = ka;
                  bestD = kd;
                  bestDest = d;
                }
              }
            }
          }
          arrive(bestDest, nextJ, q * pSum);
        } else {
          const owns = selfM[-enc - 1];
          if (onlyLeaving) {
            let stays = false;
            for (let oi = 0; oi < owns.length && !stays; oi++) {
              if (ownClassOf[owns[oi]] !== curOwnClass) continue;
              const rowOff = base + owns[oi] * ownStep;
              for (let k = kStart; k < kEnd; k++) {
                if (memberOf[rowOff + arena.choiceFoe[k] * foeStep] > 0) {
                  stays = true;
                  break;
                }
              }
            }
            if (stays) continue;
          }
          let bestDest = base + owns[0] * ownStep + arena.choiceFoe[kStart] * foeStep;
          let bestA = side === 0 ? -1 : 2;
          let bestD = side === 0 ? 2 : -1;
          for (let oi = 0; oi < owns.length; oi++) {
            const rowOff = base + owns[oi] * ownStep;
            for (let k = kStart; k < kEnd; k++) {
              const d = rowOff + arena.choiceFoe[k] * foeStep;
              const ka = A[d];
              const kd = VD[d];
              if (
                side === 0
                  ? ka > bestA + GAIN || (ka >= bestA - GAIN && kd < bestD - GAIN)
                  : kd > bestD + GAIN || (kd >= bestD - GAIN && ka < bestA - GAIN)
              ) {
                bestA = ka;
                bestD = kd;
                bestDest = d;
              }
            }
          }
          arrive(bestDest, nextJ, q * pSum);
        }
      }
    }
  }

  /** Chance of every final position. Uses active-only sparse block mass (no dense arriving table, no kept map). */
  private pushEngagement(start: Map<number, number>): Map<number, number> {
    const { ne } = this;
    const [p0, p1] = this.setup.parts;
    const codecs = this.setup.codecs;
    const groups = this.setup.groups;
    const ends = new Map<number, number>();
    const end = (c: number, q: number) => ends.set(c, (ends.get(c) ?? 0) + q);

    // Active-only sparse arrivals keyed by blockId -> Float64Array(ne * n)
    const arriving = new Map<number, Float64Array>();
    const arrive = (c: number, j: number, q: number) => {
      if (q <= 0) return;
      const s = c % this.layer;
      const s0 = Math.floor(s / this.S1);
      const s1 = s - s0 * this.S1;
      if (ne === 0 || this.ended(s0, s1)) {
        end(c, q);
        return;
      }
      let ts0 = s0;
      let ts1 = s1;
      let tj = j;
      if (tj >= ne) {
        ts0 = p0.healed[s0];
        ts1 = p1.healed[s1];
        tj = 0;
      }
      const rl = Math.floor(c / this.layer);
      const c0 = p0.classOf[ts0];
      const c1 = p1.classOf[ts1];
      const bid = this.blockId(rl, c0, c1);
      const m1Len = p1.classes[c1].length;
      const n = p0.classes[c0].length * m1Len;
      const m = p0.place[ts0] * m1Len + p1.place[ts1];
      let arr = arriving.get(bid);
      if (!arr) {
        arr = new Float64Array(ne * n);
        arriving.set(bid, arr);
      }
      arr[tj * n + m] += q;
    };

    for (const [c, q] of start) arrive(c, 0, q);
    if (ne === 0) return ends;

    const u = new Float64Array(ne);
    const M = new Float64Array(ne);

    for (let rl = this.nR - 1; rl >= 0; rl--)
      for (let c0 = p0.classes.length - 1; c0 >= 0; c0--)
        for (let c1 = p1.classes.length - 1; c1 >= 0; c1--) {
          const bid = this.blockId(rl, c0, c1);
          const arr = arriving.get(bid);
          if (!arr) continue;
          arriving.delete(bid);
          if (!this.enter(rl, c0, c1)) continue;
          const n = this.n;

          // Fast path: 1-position block without rerolls -> direct arena closed-form push (zero compile, zero Rolls!).
          if (n === 1 && rl === 0) {
            let sumE = 0;
            for (let j = 0; j < ne; j++) sumE += arr[j];
            if (sumE === 0) continue;
            const at = this.members[0];
            const s0 = Math.floor(at / this.S1);
            const s1 = at - s0 * this.S1;
            let liveIdx = 0;
            for (let j = 0; j < ne; j++) {
              if (this.live[liveIdx] !== j) {
                u[j] = 1;
                continue;
              }
              liveIdx++;
              const g = this.cannons[j];
              const side = groups[g].side;
              const own = side === 0 ? s0 : s1;
              const foe = side === 0 ? s1 : s0;
              const alive = codecs[side].aliveIn(own, this.local[g]);
              if (this.rift) {
                const id = this.setup.riftTrees!.getPlanId(g, 'cannons', alive, foe);
                u[j] = this.setup.riftTrees!.arena.pStay[id];
              } else {
                const id = this.setup.trees!.getArenaId(g, 'cannons', alive, foe);
                u[j] = this.setup.trees!.arena.pStay[id];
              }
            }
            let suf = 1;
            let carry = 0;
            for (let j = ne - 1; j >= 1; j--) {
              suf *= u[j];
              carry += arr[j] * suf;
            }
            carry += arr[0];
            const loop = suf * u[0];
            if (loop >= 1 - 1e-12) {
              end(at, sumE);
              continue;
            }
            M[0] = carry / (1 - loop);
            for (let j = 1; j < ne; j++) M[j] = arr[j] + M[j - 1] * u[j - 1];
            for (let l = 0; l < this.live.length; l++) {
              const j = this.live[l];
              const mj = M[j];
              if (mj === 0) continue;
              const g = this.cannons[j];
              const side = groups[g].side;
              const own = side === 0 ? s0 : s1;
              const foe = side === 0 ? s1 : s0;
              const alive = codecs[side].aliveIn(own, this.local[g]);
              this.pushArenaDirect(
                g,
                alive,
                side,
                own,
                foe,
                at,
                mj,
                j + 1,
                this.att[j + 1],
                this.def ? this.def[j + 1] : null,
                false,
                arrive,
              );
            }
            continue;
          }

          this.ensureScratch(n);
          this.compile();
          this.pickFromConverged();

          const rOff = rl * this.layer;
          const totalSpans = this.live.length * n;
          if (this.exitQ.length < totalSpans) this.exitQ = new Float64Array(Math.max(totalSpans, this.exitQ.length * 2));
          const exitQ = this.exitQ;
          exitQ.fill(0, 0, totalSpans);

          const flushExits = () => {
            for (let l = 0; l < this.live.length; l++) {
              const j = this.live[l];
              const g = this.cannons[j];
              const side = groups[g].side;
              const loc = this.local[g];
              const A = this.att[j + 1];
              const D = this.def ? this.def[j + 1] : null;
              const spanBase = l * n;
              for (let m = 0; m < n; m++) {
                const qm = exitQ[spanBase + m];
                if (qm === 0) continue;
                const here = this.members[m];
                const s = here - rOff;
                const s0 = Math.floor(s / this.S1);
                const s1 = s - s0 * this.S1;
                const own = side === 0 ? s0 : s1;
                const foe = side === 0 ? s1 : s0;
                const alive = codecs[side].aliveIn(own, loc);
                const rerolls = side === 0 ? rl % this.R0 : Math.floor(rl / this.R0);
                if (rerolls > 0) {
                  const t = this.setup.rerolls.get(g, 'cannons', alive, foe);
                  const at = this.rerollPlace(side, own, foe, here, rerolls);
                  this.pushRerolls(this.spans[spanBase + m], t, side, at, qm, A, D, (c, dq) => arrive(c, j + 1, dq));
                } else this.pushArenaDirect(g, alive, side, own, foe, here, qm, j + 1, A, D, true, arrive);
              }
            }
          };

          const play = (qIn: Float64Array, withArrivals: boolean): Float64Array => {
            let cur = this.playCur;
            let next = this.playNext;
            if (withArrivals) cur.fill(0, 0, n);
            else for (let m = 0; m < n; m++) cur[m] = qIn[m];

            for (let j = 0, l = 0; j < ne; j++) {
              if (withArrivals) {
                const aOff = j * n;
                for (let m = 0; m < n; m++) cur[m] += arr[aOff + m];
              }
              if (this.live[l] !== j) continue;
              next.fill(0, 0, n);
              const spanBase = l * n;
              for (let m = 0; m < n; m++) {
                const qm = cur[m];
                if (qm === 0) continue;
                const sp = this.spans[spanBase + m];
                // Push open rolls stored in `this.rolls`
                this.push(sp, qm, this.choice, (c, dq) => {
                  const k = this.memberOf[c] - 1;
                  if (k >= 0) next[k] += dq;
                  else arrive(c, j + 1, dq);
                });
                // Defer leaving rolls that aren't listed until after all rounds/visits so each (l, m) goes through them only ONCE.
                exitQ[spanBase + m] += qm;
              }
              const tmp = cur;
              cur = next;
              next = tmp;
              l++;
            }
            this.playCur = cur;
            this.playNext = next;
            const out = this.playOut;
            out.fill(0, 0, n);
            for (let m = 0; m < n; m++) out[this.healed[m]] += cur[m];
            return out;
          };

          // For small blocks (<= DIRECT_FIRST), linearise+eliminate first so we can verify no false stall before emitting mass.
          let w = 0;
          if (n <= DIRECT_FIRST) {
            w = this.linearise();
            this.eliminate(w);
            let falseStall = false;
            for (let i = 0; i < n; i++) {
              if (this.pivot[i] === 0 && this.att[0][this.members[i]] > 1e-9) {
                falseStall = true;
                break;
              }
            }
            if (falseStall) {
              this.solveBlock();
              w = this.linearise();
              this.eliminate(w);
            }
          }

          let eSrc = play(this.playCur, true);
          const e = new Float64Array(n);
          for (let m = 0; m < n; m++) e[m] = eSrc[m];

          if (n > DIRECT_FIRST) {
            const most = n > DIRECT_MAX ? MAX_ROUNDS : n;
            let left = 0;
            for (let m = 0; m < n; m++) left += e[m];
            for (let round = 0; round < most && left > 1e-14; round++) {
              eSrc = play(e, false);
              left = 0;
              for (let m = 0; m < n; m++) {
                e[m] = eSrc[m];
                left += eSrc[m];
              }
            }
            if (left <= 1e-14) {
              flushExits();
              continue;
            }
            if (n > DIRECT_MAX) {
              for (let m = 0; m < n; m++) if (e[m] > 0) end(this.members[m], e[m]);
              flushExits();
              continue;
            }
            w = this.linearise();
            this.eliminate(w);
            let falseStall = false;
            for (let i = 0; i < n; i++) {
              if (this.pivot[i] === 0 && this.att[0][this.members[i]] > 1e-9) {
                falseStall = true;
                break;
              }
            }
            if (falseStall) {
              this.solveBlock();
              w = this.linearise();
              this.eliminate(w);
            }
          }

          // How often each position starts a round, from the same elimination run the other way.
          const { A, pivot } = this;
          for (let i = n - 1; i > 0; i--)
            if (pivot[i] > 0 && e[i] > 0) for (let k = 0; k < i; k++) e[k] += (e[i] * A[i * w + k]) / pivot[i];
          const visits = new Float64Array(n);
          for (let i = 0; i < n; i++) {
            let q = e[i];
            for (let r = 0; r < i; r++) q += visits[r] * A[r * w + i];
            if (pivot[i] > 0) visits[i] = q / pivot[i];
            else if (q > 0) end(this.members[i], q); // never ends
          }
          play(visits, false);
          flushExits();
        }
    return ends;
  }

  private collect(ends: Map<number, number>, sides: [Side, Side]): SurvivorOutcome[] {
    const { codecs } = this.setup;
    const outcomes = new Map<string, SurvivorOutcome>();
    for (const [c, q] of ends) {
      if (q <= 0) continue;
      const s = c % this.layer;
      const at = [Math.floor(s / this.S1), s % this.S1];
      const winner = at[1] > 0 ? 'defender' : at[0] > 0 ? 'attacker' : 'draw';
      let survivors: number[] = [];
      if (winner !== 'draw') {
        const w = winner === 'attacker' ? 0 : 1;
        survivors = sides[w].groups.map(() => 0);
        codecs[w].groups.forEach((g, i) => (survivors[g.index] = codecs[w].aliveIn(at[w], i)));
      }
      const key = winner + ':' + survivors.join(',');
      const o = outcomes.get(key);
      if (o) o.probability += q;
      else outcomes.set(key, { winner, survivors, probability: q });
    }
    return [...outcomes.values()].sort((a, b) => b.probability - a.probability);
  }

  /** Chances to win at activation `j`, for damage by codec group. */
  valueAt(s0: number, s1: number, rl: number, j: number): [number, number] {
    const c = this.code(s0, s1, rl);
    const a = this.att[j][c];
    return [a, this.def ? this.def[j][c] : 1 - a];
  }
}

export function solveRepairBattle(battle: Battle, opts: RepairSolveOptions = {}): BattleResult {
  const limit = opts.stateLimit ?? REPAIR_STATE_LIMIT;
  const setup = setUp(battle, limit, opts);
  const { groups, sides } = setup;
  const orders = ([0, 1] as const).map((s) => tieOrders(groups, s, sides[s].isNeutral));
  if (orders[0].length * orders[1].length > 24) orders.forEach((o) => o.splice(1));

  // The defender settles its tied groups' order first; the attacker responds.
  const plans = orders[1].map((dOrder) =>
    orders[0].map((aOrder) => {
      const order = firingOrder(groups, aOrder, dOrder);
      const missiles = order.filter((g) => hasDice(groups[g].profile.missiles));
      const cannons = order.filter((g) => hasCannon(groups[g].profile));
      return { missiles, cannons, key: missiles.join(',') + '|' + cannons.join(',') };
    }),
  );
  if (setup.size * new Set(plans.flat().map((p) => p.key)).size > limit) throw new TooLargeError(limit);
  const known = new Map<string, BattleResult>();
  let states = 0;
  let best: BattleResult | null = null;
  for (const replies of plans) {
    let reply: BattleResult | null = null;
    for (const { missiles, cannons, key } of replies) {
      let r = known.get(key);
      if (!r) {
        r = new RepairSolver(setup, missiles, cannons, opts).run();
        states += r.states;
        known.set(key, r);
      }
      const gain = reply ? r.attackerWin - reply.attackerWin : 1;
      if (gain > 1e-13 || (gain >= -1e-13 && r.defenderWin < reply!.defenderWin - 1e-13)) reply = r;
    }
    const gain = best ? reply!.defenderWin - best.defenderWin : 1;
    if (gain > 1e-13 || (gain >= -1e-13 && reply!.attackerWin < best!.attackerWin - 1e-13)) best = reply;
  }
  return { ...best!, states };
}

/** Exact odds for the end of big battles, for the estimate in hybrid.ts: fleets of at most `caps` ships. */
export function buildRepairEndgame(
  battle: Battle,
  caps: [number[], number[]],
  budget: number,
  workLimit: number,
): { plain: EndgameTable | null; rift: RiftEndgameTable | null } {
  const cap = (side: Side, s: SideIdx): Side => ({ ...side, groups: side.groups.map((g, i) => ({ profile: g.profile, count: caps[s][i] })) });
  const none = { plain: null, rift: null };
  let solver: RepairSolver;
  let setup: Setup;
  try {
    // Use the full battle's weapon damages so any damage value reached in the opening can be encoded.
    const fullDmg: [number[], number[]] = [sideHitDamages(battle.defender, 'all'), sideHitDamages(battle.attacker, 'all')];
    setup = setUp({ attacker: cap(battle.attacker, 0), defender: cap(battle.defender, 1) }, budget, { workLimit }, fullDmg);
    const { groups } = setup;
    const listed = (s: SideIdx) =>
      groups
        .map((_, i) => i)
        .filter((i) => groups[i].side === s)
        .sort((a, b) => groups[b].profile.initiative - groups[a].profile.initiative || a - b);
    const cannons = firingOrder(groups, listed(0), listed(1)).filter((g) => hasCannon(groups[g].profile));
    if (cannons.length === 0) return none;
    solver = new RepairSolver(setup, [], cannons, { oddsOnly: true, stateLimit: budget });
    solver.solveEngagement();
  } catch (err) {
    if (err instanceof TooLargeError) return none;
    throw err;
  }
  const R0 = battle.attacker.rerolls ?? 0;
  const R1 = battle.defender.rerolls ?? 0;
  const c0 = setup.codecs[0];
  const c1 = setup.codecs[1];
  const mapSide = (c: SideCodec, origLen: number): Int32Array => {
    const m = new Int32Array(origLen).fill(-1);
    for (let i = 0; i < c.nGroups; i++) m[c.groups[i].index] = i;
    return m;
  };
  const map0 = mapSide(c0, battle.attacker.groups.length);
  const map1 = mapSide(c1, battle.defender.groups.length);
  const tries0: GroupRankTrie[] = c0.groups.map((fg) => buildGroupRankTrie(fg));
  const tries1: GroupRankTrie[] = c1.groups.map((fg) => buildGroupRankTrie(fg));

  const encodeSide = (c: SideCodec, map: Int32Array, tries: GroupRankTrie[], dmg: number[][], capSide: number[]): number => {
    let idx = 0;
    for (let orig = 0; orig < dmg.length; orig++) {
      const ships = dmg[orig];
      if (ships.length > capSide[orig]) return -1;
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

  const lookup = (d0: number[][], d1: number[][], rl: number, j: number): [number, number] | null => {
    const s0 = encodeSide(c0, map0, tries0, d0, caps[0]);
    if (s0 < 0) return null;
    const s1 = encodeSide(c1, map1, tries1, d1, caps[1]);
    if (s1 < 0) return null;
    return solver.valueAt(s0, s1, rl, j);
  };
  const { states } = solver;
  return hasRift(battle)
    ? { plain: null, rift: { caps, states, lookup: (d0, d1, j, r0, r1) => lookup(d0, d1, r1 * (R0 + 1) + r0, j) } }
    : { plain: { caps, R0, R1, states, lookup: (d0, d1, r0, r1, j) => (r0 > R0 || r1 > R1 ? null : (lookup(d0, d1, r1 * (R0 + 1) + r0, j)?.[0] ?? null)) }, rift: null };
}
