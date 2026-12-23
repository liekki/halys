// Exact solver for battles in which ships repair damage between engagement rounds (Morph Shield).
// See docs/specs/2026-12-23-repair-design.md.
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
import { hasCannon, hasRift, RiftTreeStore, riftDice, SelfTable, type RiftEndgameTable } from './rift';
import { firingOrder, tieOrders, TreeStore, type EndgameTable } from './solver';
import { hasDice, HitEngine, reachableDamages, SideCodec, sideHitDamages, type FastTree, type FlatGroup, type RerollChance, type SideIdx } from './state';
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

const repairOf = (p: CombatProfile) => (p.hull > 0 ? (p.repair ?? 0) : 0);
/** Whether repair can matter: a ship without hull is destroyed by any hit. */
export const hasRepair = (battle: Battle) =>
  [battle.attacker, battle.defender].some((s) => s.groups.some((g) => g.count > 0 && repairOf(g.profile) > 0));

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
  /** The others, as a range of RepairSolver.open. */
  openFrom: number;
  openTo: number;
}
const span = (from: number, to: number): Span => ({ from, to, a: 0, d: 0, leaves: 0, openFrom: 0, openTo: 0 });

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
}

function setUp(battle: Battle, limit: number, focus: FocusRule = {}): Setup {
  const limits = damagedLimits(battle, focus);
  const sides: [Side, Side] = [battle.attacker, battle.defender];
  const rift = hasRift(battle);
  const rerolls = sides.map((s) => s.rerolls ?? 0);
  if (rift && rerolls.some((r) => r > 0)) throw new Error('Rerolls (Enlightened of Lyra) are not supported in battles with Rift weapons yet');

  const damagesTo = (s: SideIdx, p: CombatProfile) => {
    const all = sideHitDamages(sides[1 - s], 'all');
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
  /** A side without the limit on damaged ships. */
  const wide = (s: SideIdx) =>
    sides[s].groups.every((g) => g.count <= limits[s]) ? codecs[s] : new SideCodec(repairGroups(sides[s], s, damagesTo, repairOf, Infinity, false));
  const engines: [HitEngine, HitEngine] = [
    new HitEngine(codecs[1], sides[0].isNeutral, rift, wide(1)),
    new HitEngine(codecs[0], sides[1].isNeutral, rift, wide(0)),
  ];
  const maxSelf = (c: SideCodec) => c.groups.reduce((m, g) => Math.max(m, g.count * riftDice(g.profile)), 0);
  return {
    size,
    sides,
    groups,
    codecs,
    parts,
    trees: rift ? null : new TreeStore(groups, codecs, engines, sides),
    riftTrees: rift ? new RiftTreeStore(groups, codecs, engines, sides, focus.workLimit ? new Work(focus.workLimit) : null) : null,
    selfTables: rift ? [new SelfTable(codecs[0], maxSelf(codecs[0])), new SelfTable(codecs[1], maxSelf(codecs[1]))] : null,
  };
}

/** Units of work (see Work), fitted to measured times: an option listed, one compared, and a number of the linear system. */
const WORK_PER_LISTED = 15;
const WORK_PER_OPEN = 30;
const WORK_PER_CELL = 1;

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
  private pivot = new Float64Array(0);
  private kept = new Map<number, Uint16Array>();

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
    this.work = setup.riftTrees?.work ?? null;
    this.local = setup.groups.map((g) => setup.codecs[g.side].groups.indexOf(g));
    this.ne = cannons.length;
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

  // ---------- Activations ----------

  /** Adds the rolls of group `g` firing from a position. Its options are positions. */
  private addRolls(g: number, kind: 'cannons' | 'missiles', s0: number, s1: number, rl: number): Span {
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
    if (riftTrees) return this.addRiftRolls(riftTrees.getPlanId(g, kind, alive, foe), side, own, foe, here);

    // Positions differ only in the enemy's ships and the shooter's rerolls.
    const step = side === 0 ? 1 : this.S1;
    const base = here - foe * step;
    const rerolls = side === 0 ? rl % this.R0 : Math.floor(rl / this.R0);
    const addTree = (t: FastTree | RerollChance, at: number) => {
      for (let i = 0; i < t.forcedProb.length; i++) {
        out.option(at + t.forcedEnemy[i] * step);
        out.roll(t.forcedProb[i]);
      }
      for (let i = 0; i < t.choiceProb.length; i++) {
        for (let k = t.choiceOffsets[i]; k < t.choiceOffsets[i + 1]; k++) out.option(at + t.choiceEnemies[k] * step);
        out.roll(t.choiceProb[i]);
      }
    };
    if (rerolls === 0) {
      const from = out.rolls;
      const t = trees!.getFast(g, kind, alive, foe);
      if (t.pStay > 0) {
        out.option(here);
        out.roll(t.pStay);
      }
      addTree(t, base);
      return span(from, out.rolls);
    }
    const t = trees!.getReroll(g, kind, alive, foe, rerolls);
    const spent = this.layer * (side === 0 ? 1 : this.R0);
    const ids = new Map<RerollChance, number>();
    const learn = (list: RerollChance[]) => {
      for (const c of list) {
        if (ids.has(c)) continue;
        const from = out.rolls;
        addTree(c, base - (rerolls - c.rerollsAfter) * spent);
        ids.set(c, out.chances.length);
        out.chances.push(span(from, out.rolls));
      }
    };
    learn(t.missRerollOptions);
    for (const b of t.hitBranches) learn(b.rerollOptions);
    const from = out.rolls;
    if (t.pMiss > 0) {
      out.option(here);
      for (const c of t.missRerollOptions) out.option(~ids.get(c)!);
      out.roll(t.pMiss);
    }
    for (const b of t.hitBranches) {
      for (const e of b.keepEnemies) out.option(base + e * step);
      for (const c of b.rerollOptions) out.option(~ids.get(c)!);
      out.roll(b.p);
    }
    return span(from, out.rolls);
  }

  private addRiftRolls(id: number, side: SideIdx, own: number, foe: number, here: number): Span {
    const out = this.rolls;
    const { arena } = this.setup.riftTrees!;
    const self = this.setup.selfTables![side];
    const ownStep = side === 0 ? this.S1 : 1;
    const foeStep = side === 0 ? 1 : this.S1;
    const base = here - own * ownStep - foe * foeStep;
    const after = (damage: number): ArrayLike<number> => {
      if (damage === 0) return [own];
      const v = self.single[own * self.stride + damage];
      return v >= 0 ? [v] : self.multi[-v - 1];
    };
    const from = out.rolls;
    if (arena.pStay[id] > 0) {
      out.option(here);
      out.roll(arena.pStay[id]);
    }
    for (let i = arena.fStart[id]; i < arena.fEnd[id]; i++) {
      const mine = after(arena.forcedSelf[i]);
      for (let o = 0; o < mine.length; o++) out.option(base + mine[o] * ownStep + arena.forcedFoe[i] * foeStep);
      out.roll(arena.forcedProb[i]);
    }
    for (let c = arena.cgStart[id]; c < arena.cgEnd[id]; c++)
      for (let i = arena.cgSpStart[c]; i < arena.cgSpEnd[c]; i++) {
        const mine = after(arena.spSelf[i]);
        for (let o = 0; o < mine.length; o++)
          for (let k = arena.cgFoeStart[c]; k < arena.cgFoeEnd[c]; k++) out.option(base + mine[o] * ownStep + arena.choiceFoe[k] * foeStep);
        out.roll(arena.spProb[i]);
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
    this.n = m0.length * m1.length;
    if (this.members.length < this.n) {
      this.members = new Int32Array(this.n);
      this.healed = new Int32Array(this.n);
    }
    let k = 0;
    for (const s0 of m0)
      for (const s1 of m1) {
        this.members[k] = this.code(s0, s1, rl);
        this.memberOf[this.members[k]] = k + 1;
        this.healed[k++] = p0.place[p0.healed[s0]] * m1.length + p1.place[p1.healed[s1]];
      }
    this.live.length = 0;
    for (let j = 0; j < this.ne; j++) {
      const g = this.cannons[j];
      const side = this.setup.groups[g].side;
      if (this.setup.codecs[side].aliveIn(side === 0 ? m0[0] : m1[0], this.local[g]) > 0) this.live.push(j);
    }
    return true;
  }

  /** Index of a position within the present block, or -1. */
  private memberAt = (code: number) => this.memberOf[code] - 1;

  /** Lists the rolls of every living group from every member. */
  private compile() {
    this.rolls.clear();
    this.spans.length = 0;
    this.open.length = 0;
    const chancesUpTo: number[] = [];
    for (const j of this.live) {
      for (let m = 0; m < this.n; m++) {
        const s = this.members[m] - this.rl * this.layer;
        const s0 = Math.floor(s / this.S1);
        this.spans.push(this.addRolls(this.cannons[j], 'cannons', s0, s - s0 * this.S1, this.rl));
      }
      chancesUpTo.push(this.rolls.chances.length);
    }
    this.work?.add(this.rolls.nOpts * WORK_PER_LISTED);
    if (this.choice.length < this.rolls.rolls) this.choice = new Uint16Array(this.rolls.p.length);
    this.choice.fill(0, 0, this.rolls.rolls);
    for (let l = 0, c = 0; l < this.live.length; l++) {
      const j = this.live[l];
      const shooter = this.setup.groups[this.cannons[j]].side;
      const D = this.def ? this.def[j + 1] : null;
      for (; c < chancesUpTo[l]; c++) this.settle(this.rolls.chances[c], shooter, this.att[j + 1], D, this.choice);
      for (let m = 0; m < this.n; m++) this.settle(this.spans[l * this.n + m], shooter, this.att[j + 1], D, this.choice);
    }
    if (this.work) {
      this.openOptions = 0;
      for (const i of this.open) this.openOptions += this.rolls.optStart[i + 1] - this.rolls.optStart[i];
    }
  }

  /** Adds up the rolls that must leave the block, choosing the best for each; the rest stay open. */
  private settle(t: Span, shooter: SideIdx, A: Float64Array, D: Float64Array | null, choice: Uint16Array) {
    const { p, optStart, opts } = this.rolls;
    t.openFrom = this.open.length;
    for (let i = t.from; i < t.to; i++) {
      let stays = false;
      for (let k = optStart[i]; k < optStart[i + 1] && !stays; k++) stays = opts[k] < 0 || this.memberOf[opts[k]] > 0;
      if (stays) {
        this.open.push(i);
        continue;
      }
      this.pick(i, shooter, A, D, choice);
      t.a += p[i] * this.pickA;
      t.d += p[i] * this.pickD;
      t.leaves += p[i];
    }
    t.openTo = this.open.length;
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
  private pick(i: number, shooter: SideIdx, A: Float64Array, D: Float64Array | null, choice: Uint16Array): boolean {
    const { optStart, opts } = this.rolls;
    const first = optStart[i];
    const end = optStart[i + 1];
    const present = first + choice[i];
    const o = opts[present];
    let best = present;
    let a = o < 0 ? this.chanceA[~o] : A[o];
    let d = !D ? 1 - a : o < 0 ? this.chanceD[~o] : D[o];
    if (end - first > 1) {
      for (let k = first; k < end; k++) {
        const o = opts[k];
        const ka = o < 0 ? this.chanceA[~o] : A[o];
        if (!D) {
          if (shooter === 0 ? ka > a + GAIN : ka < a - GAIN) {
            a = ka;
            d = 1 - ka;
            best = k;
          }
          continue;
        }
        const kd = o < 0 ? this.chanceD[~o] : D[o];
        const mine = shooter === 0 ? ka - a : kd - d;
        const theirs = shooter === 0 ? kd - d : ka - a;
        if (mine > GAIN || (mine >= -GAIN && theirs < -GAIN)) {
          a = ka;
          d = kd;
          best = k;
        }
      }
    }
    this.pickA = a;
    this.pickD = d;
    if (best === present) return false;
    choice[i] = best - first;
    return true;
  }

  /** Chances to win over the rolls of `t`, improving the shooter's choices. Results in resA and resD; returns whether one changed. */
  private evaluate(t: Span, shooter: SideIdx, A: Float64Array, D: Float64Array | null, choice: Uint16Array): boolean {
    const { p, optStart, opts, chances } = this.rolls;
    let sumA = t.a;
    let sumD = t.d;
    let changed = false;
    for (let n = t.openFrom; n < t.openTo; n++) {
      const i = this.open[n];
      if (chances.length > 0)
        for (let k = optStart[i]; k < optStart[i + 1]; k++) {
          const c = ~opts[k];
          if (c < 0 || this.chanceKnown[c] === this.stamp) continue;
          if (this.evaluate(chances[c], shooter, A, D, choice)) changed = true;
          this.chanceA[c] = this.resA;
          this.chanceD[c] = this.resD;
          this.chanceKnown[c] = this.stamp;
        }
      if (this.pick(i, shooter, A, D, choice)) changed = true;
      sumA += p[i] * this.pickA;
      sumD += p[i] * this.pickD;
    }
    this.resA = sumA;
    this.resD = sumD;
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
  private playRound(): boolean {
    this.work?.add(this.openOptions * WORK_PER_OPEN);
    this.forgetChances();
    let changed = false;
    let l = this.live.length - 1;
    for (let j = this.ne - 1; j >= 0; j--) {
      const A = this.att[j + 1];
      const D = this.def ? this.def[j + 1] : null;
      const toA = this.att[j];
      const toD = this.def ? this.def[j] : null;
      if (this.live[l] !== j) {
        for (let m = 0; m < this.n; m++) {
          const at = this.members[m];
          toA[at] = A[at];
          if (toD) toD[at] = D![at];
        }
        continue;
      }
      const shooter = this.setup.groups[this.cannons[j]].side;
      for (let m = 0; m < this.n; m++) {
        if (this.evaluate(this.spans[l * this.n + m], shooter, A, D, this.choice)) changed = true;
        toA[this.members[m]] = this.resA;
        if (toD) toD[this.members[m]] = this.resD;
      }
      l--;
    }
    return changed;
  }

  /** Sets the values at the end of a round from those at the start of the next. Returns the largest change. */
  private repairInto(x: ArrayLike<number>, d: ArrayLike<number> | null) {
    const A = this.att[this.ne];
    const D = this.def ? this.def[this.ne] : null;
    for (let m = 0; m < this.n; m++) {
      A[this.members[m]] = x[this.healed[m]];
      if (D) D[this.members[m]] = d![this.healed[m]];
    }
  }

  private startValues(layers: Float64Array[]): Float64Array {
    const x = new Float64Array(this.n);
    for (let m = 0; m < this.n; m++) x[m] = layers[0][this.members[m]];
    return x;
  }

  /**
   * Under the present choices, the round is linear in the values at its start: x = A x + b. Fills A and
   * the columns after it: b for the attacker, b for the defender, and the chance to leave the block.
   */
  private linearise(): number {
    const n = this.n;
    this.work?.add((n * n * n / 3 + this.open.length * n) * WORK_PER_CELL);
    const w = n + 3;
    let next = new Float64Array(n * w);
    let cur = new Float64Array(n * w);
    for (let m = 0; m < n; m++) next[m * w + this.healed[m]] = 1;
    const { p, optStart, opts, chances } = this.rolls;
    for (let l = this.live.length - 1; l >= 0; l--) {
      const A = this.att[this.live[l] + 1];
      const D = this.def ? this.def[this.live[l] + 1] : null;
      cur.fill(0);
      const add = (row: number, t: Span, scale: number) => {
        cur[row + n] += scale * t.a;
        cur[row + n + 1] += scale * t.d;
        cur[row + n + 2] += scale * t.leaves;
        for (let j = t.openFrom; j < t.openTo; j++) {
          const i = this.open[j];
          const o = opts[optStart[i] + this.choice[i]];
          const q = scale * p[i];
          if (o < 0) {
            add(row, chances[~o], q);
            continue;
          }
          const m = this.memberAt(o);
          if (m >= 0) for (let k = 0, src = m * w; k < w; k++) cur[row + k] += q * next[src + k];
          else {
            cur[row + n] += q * A[o];
            cur[row + n + 1] += q * (D ? D[o] : 1 - A[o]);
            cur[row + n + 2] += q;
          }
        }
      };
      for (let m = 0; m < n; m++) add(m * w, this.spans[l * n + m], 1);
      [cur, next] = [next, cur];
    }
    this.A = next;
    return w;
  }

  /**
   * Takes positions out of the system one by one, sending their traffic to the others. A pivot is the chance to go
   * anywhere else, a sum of positive terms, so it is 0 exactly when the battle can never leave that position.
   */
  private eliminate(w: number) {
    const { A, n } = this;
    if (this.pivot.length < n) this.pivot = new Float64Array(n);
    for (let i = n - 1; i >= 0; i--) {
      const row = i * w;
      let s = A[row + n + 2];
      for (let k = 0; k < i; k++) s += A[row + k];
      this.pivot[i] = s;
      for (let r = 0; r < i; r++) {
        const q = A[r * w + i];
        if (q === 0) continue;
        if (s === 0) {
          A[r * w + n + 1] += q; // never ends: the defender's
          A[r * w + n + 2] += q;
          continue;
        }
        const f = q / s;
        for (let k = 0; k < i; k++) A[r * w + k] += f * A[row + k];
        for (let k = n; k < n + 3; k++) A[r * w + k] += f * A[row + k];
      }
    }
  }

  private solveLinear(w: number): [Float64Array, Float64Array] {
    const { A, n, pivot } = this;
    const x = new Float64Array(n);
    const d = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      if (pivot[i] === 0) {
        d[i] = 1;
        continue;
      }
      let a = A[i * w + n];
      let b = A[i * w + n + 1];
      for (let k = 0; k < i; k++) {
        a += A[i * w + k] * x[k];
        b += A[i * w + k] * d[k];
      }
      x[i] = a / pivot[i];
      d[i] = b / pivot[i];
    }
    return [x, d];
  }

  private solveBlock() {
    this.states += this.n * this.live.length;
    if (this.n === 1 && !this.rift && this.rl === 0) return this.solveSingle();
    this.compile();
    const n = this.n;
    const zero = new Float64Array(n);
    const one = new Float64Array(n).fill(1);
    let x: ArrayLike<number> = zero;
    let d: ArrayLike<number> | null = this.def ? one : null;
    if (n > DIRECT_FIRST && !this.rift && this.playUntilSettled(n)) return;
    if (n <= DIRECT_MAX) {
      for (let k = 0; k < WARM_UP; k++) {
        this.repairInto(x, d);
        this.playRound();
        x = this.startValues(this.att);
        d = this.def && this.startValues(this.def);
      }
      const floor = x;
      for (let k = 0; k < MAX_IMPROVEMENTS; k++) {
        const w = this.linearise();
        this.eliminate(w);
        [x, d] = this.solveLinear(w);
        this.repairInto(x, d);
        if (this.playRound()) continue;
        const now = this.startValues(this.att);
        let ok = true;
        for (let m = 0; m < n && ok; m++) ok = Math.abs(now[m] - x[m]) <= RESIDUAL && (this.rift || x[m] >= floor[m] - RESIDUAL);
        if (ok) return;
        break;
      }
    }
    if (!this.playUntilSettled(MAX_ROUNDS)) throw new TooLargeError(this.opts.stateLimit ?? REPAIR_STATE_LIMIT);
  }

  /** Plays rounds from below and above until the two agree. Gives up when that would take more than `most` rounds. */
  private playUntilSettled(most: number): boolean {
    const n = this.n;
    let low: Float64Array = new Float64Array(n);
    let high: Float64Array = new Float64Array(n).fill(1);
    let d: Float64Array | null = this.def ? new Float64Array(n).fill(1) : null;
    let before = Infinity;
    for (let round = 0; round < most; round++) {
      let gap = 0;
      if (this.rift) {
        // Draws make the two sides' aims differ, so there are no bounds. Judge by how fast changes shrink.
        this.repairInto(low, d);
        this.playRound();
        const x = this.startValues(this.att);
        const y = this.startValues(this.def!);
        let moved = 0;
        for (let m = 0; m < n; m++) moved = Math.max(moved, Math.abs(x[m] - low[m]), Math.abs(y[m] - d![m]));
        low = x;
        d = y;
        const rate = moved / before;
        before = moved;
        gap = moved === 0 ? 0 : rate < 1 ? moved / (1 - rate) : 1;
        if (gap <= BOUND) return true;
        continue;
      }
      this.repairInto(high, null);
      this.playRound();
      high = this.startValues(this.att);
      // Last, so that the choices and values kept are those from below.
      this.repairInto(low, null);
      this.playRound();
      low = this.startValues(this.att);
      for (let m = 0; m < n; m++) gap = Math.max(gap, high[m] - low[m]);
      if (gap <= BOUND) return true;
      // Rounds still needed at the present pace.
      if (round >= 8 && round + Math.log(BOUND / gap) / Math.log(gap / before) > most) return false;
      before = gap;
    }
    return false;
  }

  /** A block of one position, without Rift weapons or rerolls: every hit leaves it. */
  private solveSingle() {
    const at = this.members[0];
    const L = this.live.length;
    let a = 0;
    let b = 1;
    const as = new Float64Array(L);
    const bs = new Float64Array(L);
    const s0 = Math.floor(at / this.S1);
    const s1 = at - s0 * this.S1;
    for (let l = L - 1; l >= 0; l--) {
      const g = this.cannons[this.live[l]];
      const side = this.setup.groups[g].side;
      const foe = side === 0 ? s1 : s0;
      const step = side === 0 ? 1 : this.S1;
      const t = this.setup.trees!.getFast(g, 'cannons', this.setup.codecs[side].aliveIn(side === 0 ? s0 : s1, this.local[g]), foe);
      const V = this.att[this.live[l] + 1];
      const base = at - foe * step;
      let sum = 0;
      for (let i = 0; i < t.forcedProb.length; i++) sum += t.forcedProb[i] * V[base + t.forcedEnemy[i] * step];
      for (let i = 0; i < t.choiceProb.length; i++) {
        let best = V[base + t.choiceEnemies[t.choiceOffsets[i]] * step];
        for (let k = t.choiceOffsets[i] + 1; k < t.choiceOffsets[i + 1]; k++) {
          const v = V[base + t.choiceEnemies[k] * step];
          if (side === 0 ? v > best : v < best) best = v;
        }
        sum += t.choiceProb[i] * best;
      }
      a = sum + t.pStay * a;
      b *= t.pStay;
      as[l] = a;
      bs[l] = b;
    }
    const x = b >= 1 ? 0 : a / (1 - b);
    this.att[this.ne][at] = x;
    for (let j = this.ne - 1, l = L - 1; j >= 0; j--) {
      if (this.live[l] === j) {
        this.att[j][at] = as[l] + bs[l] * x;
        l--;
      } else this.att[j][at] = this.att[j + 1][at];
    }
  }

  private blockId = (rl: number, c0: number, c1: number) => (rl * this.setup.parts[0].classes.length + c0) * this.setup.parts[1].classes.length + c1;

  /** Solves every position of the engagement rounds. */
  solveEngagement(keepChoices: boolean) {
    const [p0, p1] = this.setup.parts;
    let told = 0;
    for (let rl = 0; rl < this.nR; rl++)
      for (let c0 = 0; c0 < p0.classes.length; c0++) {
        for (let c1 = 0; c1 < p1.classes.length; c1++) {
          if (this.ne > 0 && this.enter(rl, c0, c1)) {
            this.solveBlock();
            if (keepChoices && this.n > 1) this.kept.set(this.blockId(rl, c0, c1), this.choice.slice(0, this.rolls.rolls));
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
    this.solveEngagement(!this.opts.oddsOnly);

    // Missiles: list the positions they can lead to, then work out the odds backwards.
    const start = this.code(codecs[0].fresh, codecs[1].fresh, this.nR - 1);
    const over = (c: number) => {
      const s = c % this.layer;
      return s < this.S1 || s % this.S1 === 0;
    };
    interface Shot {
      span: Span;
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
      for (const c of at) {
        if (over(c)) {
          next.add(c);
          continue;
        }
        const s = c % this.layer;
        const before = this.rolls.nOpts;
        step.set(c, { span: this.addRolls(g, 'missiles', Math.floor(s / this.S1), s % this.S1, Math.floor(c / this.layer)), a: 0, d: 0 });
        for (let k = before; k < this.rolls.nOpts; k++) if (this.rolls.opts[k] >= 0) next.add(this.rolls.opts[k]);
      }
      steps.push(step);
      this.states += step.size;
      at = next;
    }
    // No block here: every roll stays open.
    for (const t of [...this.rolls.chances, ...steps.flatMap((step) => [...step.values()].map((shot) => shot.span))]) {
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
      for (const [, shot] of steps[i]) {
        this.evaluate(shot.span, groups[this.missiles[i]].side, A, D, choice);
        shot.a = this.resA;
        shot.d = this.resD;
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
        if (shot) this.push(shot.span, q, choice, add);
        else add(c, q);
      }
      mass = next;
    });
    const ends = this.pushEngagement(mass);
    result.outcomes = this.collect(ends, sides);
    return result;
  }

  private push(t: Span, q: number, choice: Uint16Array, add: (code: number, q: number) => void) {
    const { p, optStart, opts, chances } = this.rolls;
    for (let i = t.from; i < t.to; i++) {
      const o = opts[optStart[i] + choice[i]];
      if (o >= 0) add(o, q * p[i]);
      else this.push(chances[~o], q * p[i], choice, add);
    }
  }

  /** Chance of every final position. */
  private pushEngagement(start: Map<number, number>): Map<number, number> {
    const { ne } = this;
    const [p0, p1] = this.setup.parts;
    const ends = new Map<number, number>();
    const end = (c: number, q: number) => ends.set(c, (ends.get(c) ?? 0) + q);
    const arriving = Array.from({ length: ne }, () => new Float64Array(this.layer * this.nR));
    const arrive = (c: number, j: number, q: number) => {
      const s = c % this.layer;
      const s0 = Math.floor(s / this.S1);
      const s1 = s - s0 * this.S1;
      if (ne === 0 || this.ended(s0, s1)) end(c, q);
      else if (j < ne) arriving[j][c] += q;
      else arriving[0][c - s + p0.healed[s0] * this.S1 + p1.healed[s1]] += q;
    };
    for (const [c, q] of start) arrive(c, 0, q);
    if (ne === 0) return ends;

    for (let rl = this.nR - 1; rl >= 0; rl--)
      for (let c0 = p0.classes.length - 1; c0 >= 0; c0--)
        for (let c1 = p1.classes.length - 1; c1 >= 0; c1--) {
          if (!this.enter(rl, c0, c1)) continue;
          const n = this.n;
          let any = false;
          for (let j = 0; j < ne && !any; j++) for (let m = 0; m < n && !any; m++) any = arriving[j][this.members[m]] > 0;
          if (!any) continue;
          this.compile();
          const kept = this.kept.get(this.blockId(rl, c0, c1));
          if (kept) this.choice.set(kept); // the rolls that leave are chosen as before, so their sums still hold
          else this.playRound(); // One position: whatever is chosen leaves it, so the best by value will do.

          /** Plays one round forwards; what stays in the block is returned after repairs. */
          const play = (q: Float64Array, withArrivals: boolean): Float64Array => {
            let cur = q;
            for (let j = 0, l = 0; j < ne; j++) {
              if (withArrivals) for (let m = 0; m < n; m++) cur[m] += arriving[j][this.members[m]];
              if (this.live[l] !== j) continue;
              const next = new Float64Array(n);
              for (let m = 0; m < n; m++) {
                if (cur[m] === 0) continue;
                this.push(this.spans[l * n + m], cur[m], this.choice, (c, dq) => {
                  const k = this.memberAt(c);
                  if (k >= 0) next[k] += dq;
                  else arrive(c, j + 1, dq);
                });
              }
              cur = next;
              l++;
            }
            const out = new Float64Array(n);
            for (let m = 0; m < n; m++) out[this.healed[m]] += cur[m];
            return out;
          };

          let e = play(new Float64Array(n), true);
          if (n > DIRECT_FIRST) {
            const most = n > DIRECT_MAX ? MAX_ROUNDS : n;
            let left = 1;
            for (let round = 0; round < most && left > 1e-14; round++) {
              e = play(e, false);
              left = e.reduce((a, b) => a + b, 0);
            }
            if (left <= 1e-14) continue;
            if (n > DIRECT_MAX) {
              for (let m = 0; m < n; m++) if (e[m] > 0) end(this.members[m], e[m]);
              continue;
            }
          }
          // How often each position starts a round, from the same elimination run the other way.
          const w = this.linearise();
          this.eliminate(w);
          const { A, pivot } = this;
          for (let i = n - 1; i > 0; i--) if (pivot[i] > 0 && e[i] > 0) for (let k = 0; k < i; k++) e[k] += (e[i] * A[i * w + k]) / pivot[i];
          const visits = new Float64Array(n);
          for (let i = 0; i < n; i++) {
            let q = e[i];
            for (let r = 0; r < i; r++) q += visits[r] * A[r * w + i];
            if (pivot[i] > 0) visits[i] = q / pivot[i];
            else if (q > 0) end(this.members[i], q); // never ends
          }
          play(visits, false);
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
export function buildRepairEndgame(battle: Battle, caps: [number[], number[]], budget: number, workLimit: number): { plain: EndgameTable | null; rift: RiftEndgameTable | null } {
  const cap = (side: Side, s: SideIdx): Side => ({ ...side, groups: side.groups.map((g, i) => ({ profile: g.profile, count: caps[s][i] })) });
  const none = { plain: null, rift: null };
  let solver: RepairSolver;
  let setup: Setup;
  try {
    setup = setUp({ attacker: cap(battle.attacker, 0), defender: cap(battle.defender, 1) }, budget, { workLimit });
    const { groups } = setup;
    const listed = (s: SideIdx) =>
      groups
        .map((_, i) => i)
        .filter((i) => groups[i].side === s)
        .sort((a, b) => groups[b].profile.initiative - groups[a].profile.initiative || a - b);
    const cannons = firingOrder(groups, listed(0), listed(1)).filter((g) => hasCannon(groups[g].profile));
    if (cannons.length === 0) return none;
    solver = new RepairSolver(setup, [], cannons, { oddsOnly: true, stateLimit: budget });
    solver.solveEngagement(false);
  } catch (err) {
    if (err instanceof TooLargeError) return none;
    throw err;
  }
  const R0 = battle.attacker.rerolls ?? 0;
  const R1 = battle.defender.rerolls ?? 0;
  const encode = (s: SideIdx, damage: number[][]): number => {
    const codec = setup.codecs[s];
    let idx = 0;
    for (let i = 0; i < damage.length; i++) if (damage[i].length > caps[s][i]) return -1;
    for (let i = 0; i < codec.nGroups; i++) {
      const r = codec.groups[i].rank.get(damage[codec.groups[i].index].join(','));
      if (r === undefined) return -1;
      idx += r * codec.radix[i];
    }
    return idx;
  };
  const lookup = (d0: number[][], d1: number[][], rl: number, j: number): [number, number] | null => {
    const s0 = encode(0, d0);
    const s1 = s0 < 0 ? -1 : encode(1, d1);
    return s1 < 0 ? null : solver.valueAt(s0, s1, rl, j);
  };
  const { states } = solver;
  return hasRift(battle)
    ? { plain: null, rift: { caps, states, lookup: (d0, d1, j) => lookup(d0, d1, 0, j) } }
    : { plain: { caps, R0, R1, states, lookup: (d0, d1, r0, r1, j) => (r0 > R0 || r1 > R1 ? null : (lookup(d0, d1, r1 * (R0 + 1) + r0, j)?.[0] ?? null)) }, rift: null };
}
