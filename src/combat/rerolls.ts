// Rerolls (Enlightened of Lyra): one die at a time, seeing each result before deciding on the next.
//
// A roll is known by how many dice of each kind show each result. From a roll the shooter keeps it, or spends a reroll
// on one die: a gamble, whose results are again rolls. Rolls and gambles that come up in several ways are shared, so
// the tree stays small however many rerolls there are.
import { categoryProbabilities } from './dice';
import { RIFT_FACES, riftDice, type SelfTable } from './rift';
import type { FlatGroup, HitEngine, HitType, SideCodec, SideIdx } from './state';
import { DIE_COLOURS, DIE_DAMAGE, type Side } from './types';

/** All ways to play one activation with rerolls left, against one enemy position. */
export interface RerollTree {
  /** Chance of a first roll that does nothing, and the gambles open after it. Always 0 in battles with Rift weapons. */
  pMiss: number;
  missGambles: Int32Array;
  /** Slot i, a roll that is kept: slotAfter[i] rerolls are left, slotSelf[i] damage goes to the shooter's own ships, and
   * the enemy ends in one of slotEnemies[slotOff[i]..slotOff[i + 1]]. */
  slotAfter: Int32Array;
  slotSelf: Int32Array;
  slotOff: Int32Array;
  slotEnemies: Int32Array;
  /** Node i, a roll to decide on: keep it (nodeSlot[i]) or take a gamble in nodeGambles[nodeOff[i]..]. */
  nodeSlot: Int32Array;
  nodeOff: Int32Array;
  nodeGambles: Int32Array;
  /** Gamble i: nodes gambleNode[k] with chances gambleProb[k], for k from gambleOff[i]. They are among the first
   * gambleNodes[i] nodes, and those lead only to gambles before i. */
  gambleOff: Int32Array;
  gambleNode: Int32Array;
  gambleProb: Float64Array;
  gambleNodes: Int32Array;
  /** The other first rolls. */
  rollProb: Float64Array;
  rollNode: Int32Array;
}

interface Result {
  p: number;
  damage: number;
  maxShield: number;
  /** Hits this one die gives. */
  hits: number;
  self: number;
}

/**
 * `anyDie`: any die may be worth rerolling, as in battles with Rift weapons, where doing less damage can be best.
 * Otherwise it is always the worst die of a colour, and never one that hits every ship.
 */
function buildRerollTree(
  engine: HitEngine,
  thresholds: number[],
  group: FlatGroup,
  kind: 'cannons' | 'missiles',
  alive: number,
  enemyIdx: number,
  rerolls: number,
  splitter: boolean,
  anyDie: boolean,
): RerollTree {
  const probs = categoryProbabilities(group.profile.computer, thresholds);
  const top = thresholds[thresholds.length - 1];

  // The kinds of dice and their results, worst first.
  const dice: { count: number; from: number; results: Result[] }[] = [];
  const results: (Result & { kind: number; type: number })[] = [];
  const addDice = (count: number, list: Result[]) => {
    if (count === 0) return;
    const possible = list.filter((r) => r.p > 0);
    const k = dice.length;
    dice.push({ count, from: results.length, results: possible });
    for (const r of possible) results.push({ ...r, kind: k, type: -1 });
  };
  for (const colour of DIE_COLOURS) {
    const split = colour === 'red' && splitter;
    addDice(
      alive * group.profile[kind][colour],
      probs.map((p, k) => ({
        p,
        damage: k === 0 ? 0 : split ? 1 : DIE_DAMAGE[colour],
        maxShield: k === 0 ? 0 : thresholds[k - 1],
        hits: k === 0 ? 0 : split ? DIE_DAMAGE.red : 1,
        self: 0,
      })),
    );
  }
  if (kind === 'cannons')
    addDice(
      alive * riftDice(group.profile),
      RIFT_FACES.map(([p, damage, self]) => ({ p, damage, maxShield: top, hits: damage > 0 ? 1 : 0, self })),
    );

  const hitTypes: HitType[] = [];
  const keyOf = (r: Result) => (r.damage << 16) | (r.maxShield + 32768);
  for (const r of results)
    if (r.hits > 0 && !hitTypes.some((t) => t.key === keyOf(r))) hitTypes.push({ damage: r.damage, maxShield: r.maxShield, key: keyOf(r) });
  hitTypes.sort((a, b) => b.damage - a.damage || a.maxShield - b.maxShield);
  for (const r of results) if (r.hits > 0) r.type = hitTypes.findIndex((t) => t.key === keyOf(r));

  const slotAfter: number[] = [];
  const slotSelf: number[] = [];
  const slotOff = [0];
  const slotEnemies: number[] = [];
  const nodeSlot: number[] = [];
  const nodeOff = [0];
  const nodeGambles: number[] = [];
  const gambleOff = [0];
  const gambleNode: number[] = [];
  const gambleProb: number[] = [];
  const gambleNodes: number[] = [];

  /** What a finished roll does. */
  const outcomes = new Map<string, { self: number; enemies: Int32Array; key: string }>();
  const hitCounts = new Int32Array(hitTypes.length);
  const outcomeOf = (roll: number[], rollKey: string) => {
    let o = outcomes.get(rollKey);
    if (!o) {
      hitCounts.fill(0);
      let self = 0;
      let hits = 0;
      for (let i = 0; i < roll.length; i++) {
        if (roll[i] === 0) continue;
        self += roll[i] * results[i].self;
        if (results[i].hits === 0) continue;
        hitCounts[results[i].type] += roll[i] * results[i].hits;
        hits += roll[i];
      }
      const enemies = hits === 0 ? Int32Array.of(enemyIdx) : engine.resolveHitCounts(enemyIdx, hitTypes, hitCounts);
      o = { self, enemies, key: self + ':' + enemies.join(',') };
      outcomes.set(rollKey, o);
    }
    return o;
  };
  const slots = new Map<string, number>();
  const slotOf = (roll: number[], rollKey: string, after: number): number => {
    const { self, enemies, key } = outcomeOf(roll, rollKey);
    const slotKey = after + ':' + key;
    let id = slots.get(slotKey);
    if (id === undefined) {
      id = slotAfter.length;
      slots.set(slotKey, id);
      slotAfter.push(after);
      slotSelf.push(self);
      for (let i = 0; i < enemies.length; i++) slotEnemies.push(enemies[i]);
      slotOff.push(slotEnemies.length);
    }
    return id;
  };

  const nodes = new Map<string, number>();
  const nodeOf = (roll: number[], after: number): number => {
    const rollKey = roll.join(',');
    const key = after + ':' + rollKey;
    let id = nodes.get(key);
    if (id === undefined) {
      const open = gamblesOf(roll, after);
      const slot = slotOf(roll, rollKey, after);
      id = nodeSlot.length;
      nodes.set(key, id);
      nodeSlot.push(slot);
      nodeGambles.push(...open);
      nodeOff.push(nodeGambles.length);
    }
    return id;
  };
  const gamblesOf = (roll: number[], after: number): number[] => {
    if (after === 0) return [];
    const open: number[] = [];
    dice.forEach((d, k) => {
      const last = d.from + d.results.length - 1;
      for (let i = d.from; i <= last; i++) {
        if (roll[i] === 0) continue;
        if (!anyDie && i === last) break;
        const kept = roll.slice();
        kept[i]--;
        open.push(gambleOf(kept, k, after - 1));
        if (!anyDie) break;
      }
    });
    return open;
  };
  const gambles = new Map<string, number>();
  /** Rolls a die of kind `k` again, next to the dice kept. */
  const gambleOf = (kept: number[], k: number, after: number): number => {
    const key = after + ':' + k + ':' + kept.join(',');
    let id = gambles.get(key);
    if (id === undefined) {
      const { from, results: faces } = dice[k];
      const to = faces.map((_, i) => {
        const roll = kept.slice();
        roll[from + i]++;
        return nodeOf(roll, after);
      });
      id = gambleNodes.length;
      gambles.set(key, id);
      to.forEach((node, i) => {
        gambleNode.push(node);
        gambleProb.push(faces[i].p);
      });
      gambleOff.push(gambleNode.length);
      gambleNodes.push(nodeSlot.length);
    }
    return id;
  };

  let pMiss = 0;
  let missGambles: number[] = [];
  const rollProb: number[] = [];
  const rollNode: number[] = [];
  const roll = new Array<number>(results.length).fill(0);
  const logFactorial = [0];
  for (const { count } of dice) while (logFactorial.length <= count) logFactorial.push(logFactorial[logFactorial.length - 1] + Math.log(logFactorial.length));
  /** Every way the dice of kind `k` and later can fall. */
  const throwDice = (k: number, p: number) => {
    if (k === dice.length) {
      if (!anyDie && roll.every((n, i) => n === 0 || results[i].hits === 0)) {
        pMiss += p;
        missGambles = gamblesOf(roll, rerolls);
        return;
      }
      rollProb.push(p);
      rollNode.push(nodeOf(roll.slice(), rerolls));
      return;
    }
    const { count, from, results: faces } = dice[k];
    const rec = (i: number, left: number, logp: number) => {
      const logFace = Math.log(faces[i].p);
      for (let n = i === faces.length - 1 ? left : 0; n <= left; n++) {
        roll[from + i] = n;
        const lp = logp + n * logFace - logFactorial[n];
        if (i === faces.length - 1) throwDice(k + 1, p * Math.exp(lp));
        else rec(i + 1, left - n, lp);
      }
      roll[from + i] = 0;
    };
    rec(0, count, logFactorial[count]);
  };
  throwDice(0, 1);

  return {
    pMiss,
    missGambles: Int32Array.from(missGambles),
    slotAfter: Int32Array.from(slotAfter),
    slotSelf: Int32Array.from(slotSelf),
    slotOff: Int32Array.from(slotOff),
    slotEnemies: Int32Array.from(slotEnemies),
    nodeSlot: Int32Array.from(nodeSlot),
    nodeOff: Int32Array.from(nodeOff),
    nodeGambles: Int32Array.from(nodeGambles),
    gambleOff: Int32Array.from(gambleOff),
    gambleNode: Int32Array.from(gambleNode),
    gambleProb: Float64Array.from(gambleProb),
    gambleNodes: Int32Array.from(gambleNodes),
    rollProb: Float64Array.from(rollProb),
    rollNode: Int32Array.from(rollNode),
  };
}

/** Reroll trees of one battle, built when first needed. */
export class RerollTrees {
  private trees = new Map<string, RerollTree>();
  private groups: FlatGroup[];
  private codecs: [SideCodec, SideCodec];
  private engines: [HitEngine, HitEngine];
  private sides: [Side, Side];
  private rift: boolean;
  /** Told the size of each new tree. */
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
  }

  /** Only for living ships that have such weapons, and living enemies. */
  get(g: number, kind: 'cannons' | 'missiles', alive: number, enemyIdx: number, rerolls: number): RerollTree {
    const key = g + kind[0] + alive + ':' + enemyIdx + ':' + rerolls;
    let t = this.trees.get(key);
    if (!t) {
      const group = this.groups[g];
      const thresholds = this.codecs[1 - group.side].livingThresholds(enemyIdx);
      const splitter = !!this.sides[group.side].antimatterSplitter;
      t = buildRerollTree(this.engines[group.side], thresholds, group, kind, alive, enemyIdx, rerolls, splitter, this.rift);
      this.trees.set(key, t);
      this.onBuild?.(t.nodeSlot.length + t.gambleNode.length);
    }
    return t;
  }
}

// ---------- Playing a tree, for battles without Rift weapons ----------

/** What every part of a tree is worth from one position. Can be used for one tree after another. */
export class RerollValues {
  slot = new Float64Array(256);
  /** The enemy position chosen in each slot. */
  slotEnemy = new Int32Array(256);
  node = new Float64Array(256);
  gamble = new Float64Array(256);

  private fit(t: RerollTree) {
    if (this.slot.length < t.slotAfter.length) {
      this.slot = new Float64Array(t.slotAfter.length * 2);
      this.slotEnemy = new Int32Array(t.slotAfter.length * 2);
    }
    if (this.node.length < t.nodeSlot.length) this.node = new Float64Array(t.nodeSlot.length * 2);
    if (this.gamble.length < t.gambleNodes.length) this.gamble = new Float64Array(t.gambleNodes.length * 2);
  }

  /** From a table: V[bases[rerolls left] + enemy position]. */
  fromTable(t: RerollTree, shooter: SideIdx, V: Float64Array, bases: Int32Array) {
    this.fit(t);
    const { slotAfter, slotOff, slotEnemies } = t;
    for (let i = 0, k = 0; i < slotAfter.length; i++) {
      const base = bases[slotAfter[i]];
      const end = slotOff[i + 1];
      let bestE = slotEnemies[k];
      let best = V[base + bestE];
      for (k++; k < end; k++) {
        const v = V[base + slotEnemies[k]];
        if (shooter === 0 ? v > best : v < best) {
          best = v;
          bestE = slotEnemies[k];
        }
      }
      this.slot[i] = best;
      this.slotEnemy[i] = bestE;
    }
    this.gambles(t, shooter);
  }

  /** `valueOf` may use other RerollValues, but not this one. */
  fromFunction(t: RerollTree, shooter: SideIdx, valueOf: (enemy: number, rerollsLeft: number) => number) {
    this.fit(t);
    const { slotAfter, slotOff, slotEnemies } = t;
    for (let i = 0; i < slotAfter.length; i++) {
      let best = 0;
      let bestE = -1;
      for (let k = slotOff[i]; k < slotOff[i + 1]; k++) {
        const v = valueOf(slotEnemies[k], slotAfter[i]);
        if (bestE < 0 || (shooter === 0 ? v > best : v < best)) {
          best = v;
          bestE = slotEnemies[k];
        }
      }
      this.slot[i] = best;
      this.slotEnemy[i] = bestE;
    }
    this.gambles(t, shooter);
  }

  private gambles(t: RerollTree, shooter: SideIdx) {
    const { nodeSlot, nodeOff, nodeGambles, gambleOff, gambleNode, gambleProb, gambleNodes } = t;
    const { slot, node, gamble } = this;
    const G = gambleNodes.length;
    for (let g = 0, n = 0; g <= G; g++) {
      const upTo = g < G ? gambleNodes[g] : nodeSlot.length;
      for (; n < upTo; n++) {
        let best = slot[nodeSlot[n]];
        for (let k = nodeOff[n], end = nodeOff[n + 1]; k < end; k++) {
          const v = gamble[nodeGambles[k]];
          if (shooter === 0 ? v > best : v < best) best = v;
        }
        node[n] = best;
      }
      if (g === G) return;
      let sum = 0;
      for (let k = gambleOff[g], end = gambleOff[g + 1]; k < end; k++) sum += gambleProb[k] * node[gambleNode[k]];
      gamble[g] = sum;
    }
  }

  /** The best gamble after a first roll that does nothing, or -1 when there is none. */
  bestMiss(t: RerollTree, shooter: SideIdx): number {
    let best = -1;
    for (let i = 0; i < t.missGambles.length; i++) {
      const g = t.missGambles[i];
      if (best < 0 || (shooter === 0 ? this.gamble[g] > this.gamble[best] : this.gamble[g] < this.gamble[best])) best = g;
    }
    return best;
  }

  /** The other first rolls, added up. */
  hits(t: RerollTree): number {
    let sum = 0;
    for (let i = 0; i < t.rollProb.length; i++) sum += t.rollProb[i] * this.node[t.rollNode[i]];
    return sum;
  }

  private nodeMass = new Float64Array(0);
  private gambleMass = new Float64Array(0);
  private slotMass = new Float64Array(0);

  /**
   * Plays the tree with these values, `mass` times. A first roll that does nothing is played only when it has a gamble
   * to take, `missGamble`; pass -1 when it is kept.
   */
  play(t: RerollTree, shooter: SideIdx, mass: number, missGamble: number, emit: (enemy: number, rerollsLeft: number, mass: number) => void) {
    const { nodeSlot, nodeOff, nodeGambles, gambleOff, gambleNode, gambleProb, gambleNodes, slotAfter } = t;
    const { slot, gamble } = this;
    const N = nodeSlot.length;
    const G = gambleNodes.length;
    if (this.nodeMass.length < N) this.nodeMass = new Float64Array(N * 2);
    if (this.gambleMass.length < G) this.gambleMass = new Float64Array(G * 2);
    if (this.slotMass.length < slotAfter.length) this.slotMass = new Float64Array(slotAfter.length * 2);
    const { nodeMass, gambleMass, slotMass } = this;
    nodeMass.fill(0, 0, N);
    gambleMass.fill(0, 0, G);
    slotMass.fill(0, 0, slotAfter.length);

    if (missGamble >= 0) gambleMass[missGamble] = mass * t.pMiss;
    for (let i = 0; i < t.rollProb.length; i++) nodeMass[t.rollNode[i]] += mass * t.rollProb[i];
    for (let g = G - 1, n = N - 1; g >= -1; g--) {
      const downTo = g >= 0 ? gambleNodes[g] : 0;
      for (; n >= downTo; n--) {
        const m = nodeMass[n];
        if (m === 0) continue;
        let best = slot[nodeSlot[n]];
        let take = -1;
        for (let k = nodeOff[n]; k < nodeOff[n + 1]; k++) {
          const v = gamble[nodeGambles[k]];
          if (shooter === 0 ? v > best + 1e-15 : v < best - 1e-15) {
            best = v;
            take = nodeGambles[k];
          }
        }
        if (take >= 0) gambleMass[take] += m;
        else slotMass[nodeSlot[n]] += m;
      }
      if (g < 0 || gambleMass[g] === 0) continue;
      for (let k = gambleOff[g]; k < gambleOff[g + 1]; k++) nodeMass[gambleNode[k]] += gambleMass[g] * gambleProb[k];
    }
    for (let i = 0; i < slotAfter.length; i++) if (slotMass[i] > 0) emit(this.slotEnemy[i], slotAfter[i], slotMass[i]);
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

/** The chances to win from every part of a tree, and the choices made. Can be used for one tree after another. */
export class RerollOdds {
  /** Best position in each slot, and whether a slot has positions in the present block. */
  private slotTo = new Int32Array(256);
  slotStays = new Uint8Array(256);
  private slotA = new Float64Array(256);
  private slotD = new Float64Array(256);
  nodeA = new Float64Array(256);
  nodeD = new Float64Array(256);
  /** The gamble each node takes, or -1 to keep the roll. */
  private nodeTakes = new Int32Array(256);
  gambleA = new Float64Array(256);
  gambleD = new Float64Array(256);
  nodeMass = new Float64Array(256);
  gambleMass = new Float64Array(256);
  private slotMass = new Float64Array(256);
  /** Options compared by the last evaluation. */
  compared = 0;

  /** `D` is null without draws: the defender then gets what the attacker doesn't. */
  evaluate(t: RerollTree, shooter: SideIdx, A: Float64Array, D: Float64Array | null, at: RerollPlace, memberOf: Int32Array) {
    const S = t.slotAfter.length;
    const N = t.nodeSlot.length;
    const G = t.gambleNodes.length;
    if (this.slotA.length < S) {
      this.slotA = new Float64Array(S * 2);
      this.slotD = new Float64Array(S * 2);
      this.slotMass = new Float64Array(S * 2);
      this.slotTo = new Int32Array(S * 2);
      this.slotStays = new Uint8Array(S * 2);
    }
    if (this.nodeA.length < N) {
      this.nodeA = new Float64Array(N * 2);
      this.nodeD = new Float64Array(N * 2);
      this.nodeMass = new Float64Array(N * 2);
      this.nodeTakes = new Int32Array(N * 2);
    }
    if (this.gambleA.length < G) {
      this.gambleA = new Float64Array(G * 2);
      this.gambleD = new Float64Array(G * 2);
      this.gambleMass = new Float64Array(G * 2);
    }
    this.compared = t.slotEnemies.length + t.nodeGambles.length + t.gambleNode.length;

    const { slotAfter, slotSelf, slotOff, slotEnemies } = t;
    const one = [0];
    for (let i = 0; i < S; i++) {
      const base = at.base - (at.rerolls - slotAfter[i]) * at.spent;
      const enc = slotSelf[i] === 0 ? at.own : at.self!.single[at.own * at.self!.stride + slotSelf[i]];
      let owns: ArrayLike<number> = one;
      if (enc >= 0) one[0] = enc;
      else owns = at.self!.multi[-enc - 1];
      const mayStay = slotAfter[i] === at.rerolls;
      let stays = 0;
      let to = -1;
      let a = 0;
      let d = 0;
      for (let o = 0; o < owns.length; o++) {
        const row = base + owns[o] * at.ownStep;
        for (let k = slotOff[i]; k < slotOff[i + 1]; k++) {
          const p = row + slotEnemies[k] * at.enemyStep;
          if (mayStay && memberOf[p] > 0) stays = 1;
          const ka = A[p];
          const kd = D ? D[p] : 1 - ka;
          if (to < 0 || (shooter === 0 ? ka > a + GAIN || (ka >= a - GAIN && kd < d - GAIN) : kd > d + GAIN || (kd >= d - GAIN && ka < a - GAIN))) {
            to = p;
            a = ka;
            d = kd;
          }
        }
      }
      this.slotTo[i] = to;
      this.slotStays[i] = stays;
      this.slotA[i] = a;
      this.slotD[i] = d;
    }

    const { nodeSlot, nodeOff, nodeGambles, gambleOff, gambleNode, gambleProb, gambleNodes } = t;
    const { slotA, slotD, nodeA, nodeD, nodeTakes, gambleA, gambleD } = this;
    for (let g = 0, n = 0; g <= G; g++) {
      const upTo = g < G ? gambleNodes[g] : N;
      for (; n < upTo; n++) {
        const take = this.best(nodeGambles, nodeOff[n], nodeOff[n + 1], shooter);
        let a = slotA[nodeSlot[n]];
        let d = slotD[nodeSlot[n]];
        nodeTakes[n] = -1;
        if (take >= 0 && this.prefers(shooter, gambleA[take], gambleD[take], a, d)) {
          a = gambleA[take];
          d = gambleD[take];
          nodeTakes[n] = take;
        }
        nodeA[n] = a;
        nodeD[n] = d;
      }
      if (g === G) return;
      let a = 0;
      let d = 0;
      for (let k = gambleOff[g], end = gambleOff[g + 1]; k < end; k++) {
        a += gambleProb[k] * nodeA[gambleNode[k]];
        d += gambleProb[k] * nodeD[gambleNode[k]];
      }
      gambleA[g] = a;
      gambleD[g] = d;
    }
  }

  private prefers(shooter: SideIdx, a: number, d: number, a0: number, d0: number): boolean {
    return shooter === 0 ? a > a0 + GAIN || (a >= a0 - GAIN && d < d0 - GAIN) : d > d0 + GAIN || (d >= d0 - GAIN && a < a0 - GAIN);
  }

  /** The best of gambles list[from..to], or -1 when there are none. */
  best(list: Int32Array, from: number, to: number, shooter: SideIdx): number {
    if (from === to) return -1;
    let best = list[from];
    for (let k = from + 1; k < to; k++) {
      const g = list[k];
      if (this.prefers(shooter, this.gambleA[g], this.gambleD[g], this.gambleA[best], this.gambleD[best])) best = g;
    }
    return best;
  }

  clearMass(t: RerollTree) {
    this.nodeMass.fill(0, 0, t.nodeSlot.length);
    this.gambleMass.fill(0, 0, t.gambleNodes.length);
    this.slotMass.fill(0, 0, t.slotAfter.length);
  }

  /** Sends what is in nodeMass and gambleMass to the positions it ends in. */
  play(t: RerollTree, emit: (position: number, mass: number) => void) {
    const { nodeSlot, gambleOff, gambleNode, gambleProb, gambleNodes } = t;
    const { nodeMass, gambleMass, slotMass, nodeTakes } = this;
    for (let g = gambleNodes.length - 1, n = nodeSlot.length - 1; g >= -1; g--) {
      const downTo = g >= 0 ? gambleNodes[g] : 0;
      for (; n >= downTo; n--) {
        if (nodeMass[n] === 0) continue;
        if (nodeTakes[n] >= 0) gambleMass[nodeTakes[n]] += nodeMass[n];
        else slotMass[nodeSlot[n]] += nodeMass[n];
      }
      if (g < 0 || gambleMass[g] === 0) continue;
      for (let k = gambleOff[g]; k < gambleOff[g + 1]; k++) nodeMass[gambleNode[k]] += gambleMass[g] * gambleProb[k];
    }
    for (let i = 0; i < t.slotAfter.length; i++) if (slotMass[i] > 0) emit(this.slotTo[i], slotMass[i]);
  }
}
