// The battle written out as a finite-state machine: every reachable state and every transition the rules
// allow. See docs/specs/2026-12-22-fight-automaton-design.md.
//
// Checks the solver's odds in small battles; not made for speed. Unlike the solver it keeps choices that are never worth
// making, so it works from the plain rules (assign.ts, dice.ts) and not from the solver's pruned trees.
import { enumerateAssignments, keyOf, neutralBest, type GroupDamage, type Hit, type TargetGroup } from '../src/combat/assign';
import { categoryProbabilities, compositions } from '../src/combat/dice';
import { RIFT_FACES, riftDice, selfDamageOptions } from '../src/combat/rift';
import { hasDice } from '../src/combat/state';
import { DIE_COLOURS, DIE_DAMAGE, type ActivationOrder, type Battle, type GroupSlot, type Side } from '../src/combat/types';

export type Ending = 'attacker' | 'defender' | 'draw';

export interface Roll {
  p: number;
  /** States the shooter may pick from after this roll. */
  targets: number[];
}

export interface AutomatonState {
  /** Set on end states only. */
  ending?: Ending;
  /** Damage on every living ship, as a key: turn states with the same key differ only in who fires. */
  damage: string;
  /** Position in the activation order: missiles first, then cannons. */
  turn: number;
  /** The side that fires, and so chooses. */
  shooter: 0 | 1;
  /** Which of its groups fires, and what. Unset on end states. */
  fires?: { index: number; kind: 'missiles' | 'cannons' };
  /** Distinct rolls; empty on end states. */
  rolls: Roll[];
}

export interface Transition {
  from: number;
  to: number;
  /** Total chance of the rolls that permit it. */
  p: number;
  /** For some of those rolls the shooter could have gone elsewhere. */
  choice: boolean;
}

export interface Automaton {
  /** State 0 is the start; end states come last. */
  states: AutomatonState[];
  transitions: Transition[];
}

export interface AutomatonLimits {
  states: number;
  transitions: number;
}

export const LIMITS: AutomatonLimits = { states: 1500, transitions: 20_000 };

type Fleets = [GroupDamage[], GroupDamage[]];
type Kind = 'missiles' | 'cannons';

const ENDINGS: Ending[] = ['attacker', 'defender', 'draw'];

/** By initiative, ties to the defender, then as listed. */
function defaultOrder(battle: Battle): ActivationOrder {
  const slots = ([battle.attacker, battle.defender] as const).flatMap((s, side) =>
    s.groups.map((g, index) => ({ side: side as 0 | 1, index, profile: g.profile, count: g.count })),
  );
  const sorted = slots.filter((x) => x.count > 0).sort((a, b) => b.profile.initiative - a.profile.initiative || b.side - a.side || a.index - b.index);
  const pick = (has: (x: (typeof sorted)[number]) => boolean) => sorted.filter(has).map(({ side, index }) => ({ side, index }));
  return {
    missiles: pick((x) => hasDice(x.profile.missiles)),
    cannons: pick((x) => hasDice(x.profile.cannons) || riftDice(x.profile) > 0),
  };
}

/** Every distinct result of the dice: hits on the enemy and points of damage to the shooter's own ships. */
function rollDice(side: Side, index: number, kind: Kind, alive: number, shields: number[]): { p: number; hits: Hit[]; self: number }[] {
  const { profile } = side.groups[index];
  let acc = [{ p: 1, hits: [] as Hit[], self: 0 }];
  const combine = (parts: typeof acc) => {
    acc = acc.flatMap((a) => parts.map((b) => ({ p: a.p * b.p, hits: [...a.hits, ...b.hits], self: a.self + b.self })));
  };
  const probs = categoryProbabilities(profile.computer, shields);
  for (const colour of DIE_COLOURS) {
    const n = alive * profile[kind][colour];
    if (n === 0) continue;
    const split = colour === 'red' && !!side.antimatterSplitter;
    combine(
      compositions(n, probs).map(({ counts, p }) => ({
        p,
        self: 0,
        hits: shields.flatMap((maxShield, k) =>
          Array.from({ length: counts[k + 1] * (split ? DIE_DAMAGE.red : 1) }, () => ({ damage: split ? 1 : DIE_DAMAGE[colour], maxShield })),
        ),
      })),
    );
  }
  const rift = kind === 'cannons' ? alive * riftDice(profile) : 0;
  if (rift > 0) {
    combine(
      compositions(rift, RIFT_FACES.map((f) => f[0])).map(({ counts, p }) => ({
        p,
        self: counts.reduce((sum, n, f) => sum + n * RIFT_FACES[f][2], 0),
        hits: counts.flatMap((n, f) => (RIFT_FACES[f][1] > 0 ? Array.from({ length: n }, () => ({ damage: RIFT_FACES[f][1], maxShield: Infinity })) : [])),
      })),
    );
  }
  return acc;
}

export function buildAutomaton(battle: Battle, order: ActivationOrder = defaultOrder(battle), limits = LIMITS): Automaton | { tooLarge: 'states' | 'transitions' } {
  const sides = [battle.attacker, battle.defender] as const;
  const targets = sides.map((s) => s.groups.map((g): TargetGroup => ({ hull: g.profile.hull, shield: g.profile.shield, size: g.profile.size })));
  const armedWithRift = sides.map((s) => s.groups.map((g) => riftDice(g.profile) > 0));
  const turns: (GroupSlot & { kind: Kind })[] = [
    ...order.missiles.map((s) => ({ ...s, kind: 'missiles' as const })),
    ...order.cannons.map((s) => ({ ...s, kind: 'cannons' as const })),
  ];
  const firstCannon = order.missiles.length;

  const states: AutomatonState[] = [];
  const fleetsOf: Fleets[] = [];
  const ids = new Map<string, number>();
  const endIds = new Map<Ending, number>(); // negative until end states are numbered

  const end = (e: Ending): number => {
    if (!endIds.has(e)) endIds.set(e, -1 - ENDINGS.indexOf(e));
    return endIds.get(e)!;
  };

  /** Every living ship's damage after its repairs at the end of an engagement round. */
  const repaired = (fleets: Fleets): Fleets =>
    fleets.map((f, s) => f.map((ships, g) => ships.map((d) => Math.max(0, d - (sides[s].groups[g].profile.repair ?? 0))))) as Fleets;

  /** The state after `fleets` stand as they do and the turn passes to position `from` or the next that can fire. */
  const arrive = (fleets: Fleets, from: number): number => {
    const [a, d] = fleets.map((f) => f.some((g) => g.length > 0));
    if (!a) return end(d ? 'defender' : 'draw');
    if (!d) return end('attacker');
    const canFire = (t: number) => fleets[turns[t].side][turns[t].index].length > 0;
    let turn = from;
    while (turn < turns.length && !canFire(turn)) turn++;
    if (turn === turns.length) {
      turn = firstCannon;
      while (turn < turns.length && !canFire(turn)) turn++;
      if (turn === turns.length) return end('defender'); // nobody left can shoot
      fleets = repaired(fleets);
    }
    const damage = fleets.map(keyOf).join('|');
    const key = turn + '#' + damage;
    let id = ids.get(key);
    if (id === undefined) {
      id = states.length;
      ids.set(key, id);
      states.push({ damage, turn, shooter: turns[turn].side, fires: { index: turns[turn].index, kind: turns[turn].kind }, rolls: [] });
      fleetsOf.push(fleets);
    }
    return id;
  };

  const overLimit = () => states.length + endIds.size > limits.states;
  const transitions: Transition[] = [];

  arrive(sides.map((s) => s.groups.map((g) => new Array<number>(g.count).fill(0))) as Fleets, 0);
  for (let id = 0; id < states.length; id++) {
    const { turn, shooter } = states[id];
    const { index, kind } = turns[turn];
    const foe = (1 - shooter) as 0 | 1;
    const own = fleetsOf[id][shooter];
    const enemy = fleetsOf[id][foe];
    const shields = [...new Set(targets[foe].filter((_, g) => enemy[g].length > 0).map((t) => t.shield))].sort((x, y) => x - y);

    const rolls = new Map<string, Roll>();
    const assigned = new Map<string, GroupDamage[][]>();
    for (const { p, hits, self } of rollDice(sides[shooter], index, kind, own[index].length, shields)) {
      const hitKey = hits.map((h) => h.damage + ':' + h.maxShield).sort().join(',');
      let enemies = assigned.get(hitKey);
      if (!enemies) {
        enemies = enumerateAssignments(targets[foe], enemy, hits);
        if (sides[shooter].isNeutral) enemies = neutralBest(targets[foe], enemy, enemies);
        assigned.set(hitKey, enemies);
      }
      const next = new Set<number>();
      for (const o of selfDamageOptions(targets[shooter], armedWithRift[shooter], own, self))
        for (const e of enemies) next.add(arrive(shooter === 0 ? [o, e] : [e, o], turn + 1));
      if (overLimit()) return { tooLarge: 'states' };
      const to = [...next].sort((x, y) => x - y);
      const rollKey = to.join(',');
      const same = rolls.get(rollKey);
      if (same) same.p += p;
      else rolls.set(rollKey, { p, targets: to });
    }
    states[id].rolls = [...rolls.values()];

    const out = new Map<number, Transition>();
    for (const r of states[id].rolls)
      for (const to of r.targets) {
        const t = out.get(to) ?? { from: id, to, p: 0, choice: false };
        t.p += r.p;
        t.choice ||= r.targets.length > 1;
        out.set(to, t);
      }
    transitions.push(...out.values());
    if (transitions.length > limits.transitions) return { tooLarge: 'transitions' };
  }

  // Number the end states after all the others.
  const final = new Map<number, number>();
  for (const e of ENDINGS)
    if (endIds.has(e)) {
      final.set(endIds.get(e)!, states.length);
      states.push({ ending: e, damage: e, turn: 0, shooter: 0, rolls: [] });
    }
  const renumber = (id: number) => (id < 0 ? final.get(id)! : id);
  for (const s of states) for (const r of s.rolls) r.targets = r.targets.map(renumber);
  for (const t of transitions) t.to = renumber(t.to);
  return { states, transitions };
}
