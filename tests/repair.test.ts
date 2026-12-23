// The repair solver: exact agreement with the other solvers on battles without repair, then repair itself.
import { describe, expect, it } from 'vitest';
import { buildAutomaton } from '../src/combat/automaton';
import { solveHybrid } from '../src/combat/hybrid';
import { solveRepairBattle } from '../src/combat/repair';
import { solveBattle } from '../src/combat/solver';
import type { Battle, BattleResult, CombatProfile, Side } from '../src/combat/types';
import { mulberry32, simulate } from './montecarlo';
import { computeStats, newBlueprint, toProfile } from '../src/blueprint/stats';
import { layoutAutomaton } from '../src/ui/automaton/layout';
import { ship } from './testkit';

const side = (groups: [CombatProfile, number][], extra: Partial<Side> = {}): Side => ({
  groups: groups.map(([profile, count]) => ({ profile, count })),
  isNeutral: false,
  ...extra,
});
const repairing = (p: CombatProfile, repair = 1): CombatProfile => ({ ...p, repair });
const byWinner = (r: BattleResult, w: string) => r.outcomes.filter((o) => o.winner === w).reduce((s, o) => s + o.probability, 0);

function expectConsistent(r: BattleResult) {
  expect(byWinner(r, 'attacker')).toBeCloseTo(r.attackerWin, 9);
  expect(byWinner(r, 'defender')).toBeCloseTo(r.defenderWin, 9);
  expect(r.outcomes.reduce((s, o) => s + o.probability, 0)).toBeCloseTo(1, 9);
}

/** Random battles of up to two groups a side. */
function randomBattle(rng: () => number, kind: 'plain' | 'rerolls' | 'rift'): Battle {
  const pick = <T,>(xs: T[]) => xs[Math.floor(rng() * xs.length)];
  const randomShip = (label: string): CombatProfile => ({
    ...ship({
      label,
      size: pick([2, 3, 4, 5]),
      hull: pick([0, 1, 2, 3]),
      shield: pick([0, 0, 1]),
      computer: pick([0, 1, 2]),
      initiative: pick([0, 1, 2, 3]),
      cannons: pick([{ yellow: 1 }, { yellow: 2 }, { orange: 1 }, { red: 1 }, {}]),
      missiles: pick([{}, {}, {}, { orange: 2 }]),
    }),
    ...(kind === 'rift' && rng() < 0.5 ? { rift: 1 } : {}),
  });
  const groups = (name: string) =>
    [...Array(1 + Math.floor(rng() * 2))].map((_, i) => [randomShip(name + i), 1 + Math.floor(rng() * 2)] as [CombatProfile, number]);
  const isNeutral = rng() < 0.3;
  return {
    attacker: side(groups('A'), { antimatterSplitter: rng() < 0.3, ...(kind === 'rerolls' ? { rerolls: 1 } : {}) }),
    defender: side(groups('D'), { isNeutral, ...(kind === 'rerolls' && !isNeutral ? { rerolls: pick([0, 1]) } : {}) }),
  };
}

describe('agrees with the other solvers on battles without repair', () => {
  for (const [kind, n] of [['plain', 40], ['rerolls', 15], ['rift', 25]] as const) {
    const rng = mulberry32(11);
    for (let t = 0; t < n; t++) {
      const battle = randomBattle(rng, kind);
      it(`${kind}, random battle ${t}`, () => {
        const main = solveBattle(battle);
        const mine = solveRepairBattle(battle);
        expect(mine.attackerWin).toBeCloseTo(main.attackerWin, 10);
        expect(mine.defenderWin).toBeCloseTo(main.defenderWin, 10);
        expectConsistent(mine);
      });
    }
  }
});

/**
 * Chances of [attacker wins, defender wins] from the drawn machine alone, or null if they are slow to settle.
 * A battle that never ends is the defender's, so its chance starts at 1 and is worked down.
 */
function machineOdds(battle: Battle, r: BattleResult): [number, number] | null {
  const machine = buildAutomaton(battle, r.order, { states: 500, transitions: 20_000 });
  if ('tooLarge' in machine) return null;
  const { states } = machine;
  const a = states.map((s): number => (s.ending === 'attacker' ? 1 : 0));
  const d = states.map((s): number => (!s.ending || s.ending === 'defender' ? 1 : 0));
  for (let sweep = 0; sweep < 1000; sweep++) {
    let moved = 0;
    for (let i = states.length - 1; i >= 0; i--) {
      const s = states[i];
      if (s.ending) continue;
      const [mine, theirs] = s.shooter === 0 ? [a, d] : [d, a];
      let na = 0;
      let nd = 0;
      for (const roll of s.rolls) {
        let best = roll.targets[0];
        for (const t of roll.targets)
          if (mine[t] > mine[best] + 1e-13 || (Math.abs(mine[t] - mine[best]) <= 1e-13 && theirs[t] < theirs[best])) best = t;
        na += roll.p * a[best];
        nd += roll.p * d[best];
      }
      moved = Math.max(moved, Math.abs(na - a[i]), Math.abs(nd - d[i]));
      a[i] = na;
      d[i] = nd;
    }
    if (moved < 1e-14) return [a[0], d[0]];
  }
  return null;
}

/** Gives some groups repair, at least one of them on a ship with hull. */
function withRepair(battle: Battle, rng: () => number): Battle {
  const groups = [...battle.attacker.groups, ...battle.defender.groups];
  for (const g of groups) if (rng() < 0.4) g.profile.repair = rng() < 0.8 ? 1 : 2;
  const one = groups[Math.floor(rng() * groups.length)].profile;
  one.repair = 1;
  one.hull = Math.max(1, one.hull);
  return battle;
}

describe('repair by hand', () => {
  const gun = ship({ label: 'Gun', cannons: { yellow: 1 } });
  const wins = (a: CombatProfile, d: CombatProfile) => {
    const r = solveBattle({ attacker: side([[a, 1]]), defender: side([[d, 1]]) });
    expectConsistent(r);
    return r.attackerWin;
  };

  it('two hits must land in the same round: 6/41', () => {
    // Every die hits on a 6. x = 1/36 + 35/36 * 5/6 * x
    expect(wins(ship({ cannons: { yellow: 2 }, initiative: 1 }), repairing({ ...gun, hull: 1 }))).toBeCloseTo(6 / 41, 12);
  });

  it('two hits of 2 in rounds next to each other: 30/271', () => {
    // From undamaged x, from 1 damage y: x = 1/6 * 5/6 * y + 5/6 * 5/6 * x and y = 1/6 + 5/6 * 5/6 * x
    expect(wins(ship({ cannons: { orange: 1 }, initiative: 1 }), repairing({ ...gun, hull: 2 }))).toBeCloseTo(30 / 271, 12);
  });

  it('a ship that repairs faster than it can be hurt never falls, and the defender wins', () => {
    expect(wins(gun, repairing(ship({ hull: 1 })))).toBe(0);
    expect(wins(repairing({ ...gun, hull: 1 }), repairing({ ...gun, hull: 1 }))).toBe(0);
  });

  it('nothing is repaired after the missiles: 1/36', () => {
    expect(wins(ship({ cannons: { yellow: 1 }, missiles: { yellow: 1 } }), repairing(ship({ hull: 1 })))).toBeCloseTo(1 / 36, 12);
  });

  it('repairing more than the damage leaves 0', () => {
    expect(wins(ship({ cannons: { yellow: 2 }, initiative: 1 }), repairing({ ...gun, hull: 1 }, 5))).toBeCloseTo(6 / 41, 12);
  });

  it("doesn't matter to a ship without hull", () => {
    const b = (p: CombatProfile): Battle => ({ attacker: side([[p, 2]]), defender: side([[gun, 2]]) });
    expect(solveBattle(b(repairing(gun)))).toEqual(solveBattle(b(gun)));
  });
});

describe('Morph Shield on a ship', () => {
  it('gives shield, initiative and 1 repair; a second one no more repair', () => {
    const bp = newBlueprint('terran', 'cruiser');
    const before = computeStats(bp);
    const fit = (n: number) => ({ ...bp, slots: bp.slots.map((x, i) => (i < n ? 'morph_shield' : x)) });
    const bare = computeStats({ ...bp, slots: bp.slots.map((x, i) => (i < 2 ? null : x)) });
    const two = computeStats(fit(2));
    expect(before.repair).toBe(0);
    expect(toProfile(bp)).not.toHaveProperty('repair');
    expect([two.shield, two.initiative, two.repair]).toEqual([bare.shield + 2, bare.initiative + 2, 1]);
    expect(toProfile(fit(1)).repair).toBe(1);
  });
});

describe('repair agrees with the drawn machine', () => {
  for (const kind of ['plain', 'rift'] as const) {
    it(`${kind}: 60 random battles`, () => {
      const rng = mulberry32(23);
      let compared = 0;
      for (let t = 0; compared < 60; t++) {
        const battle = withRepair(randomBattle(rng, kind), rng);
        const r = solveBattle(battle);
        expectConsistent(r);
        const odds = machineOdds(battle, r);
        if (!odds) continue;
        compared++;
        expect(r.attackerWin, `battle ${t}`).toBeCloseTo(odds[0], 9);
        expect(r.defenderWin, `battle ${t}`).toBeCloseTo(odds[1], 9);
      }
    }, 60_000);
  }

  it('a Rift shooter may prefer to do less damage', () => {
    // Misfires must first destroy the enemy's own weakest ship. Found by comparing with the machine.
    const rift = (p: CombatProfile) => ({ ...p, rift: 1 });
    const battle: Battle = {
      attacker: side([[rift(ship({ label: 'A', size: 3, hull: 2, computer: 1, initiative: 2, cannons: { orange: 1 }, missiles: { orange: 2 } })), 1]]),
      defender: side([
        [rift(ship({ label: 'P', size: 4, hull: 3, initiative: 3, cannons: { red: 1 } })), 2],
        [rift(ship({ label: 'Q', size: 4, hull: 3, cannons: { yellow: 1 } })), 2],
      ]),
    };
    expect(solveRepairBattle(battle).attackerWin).toBeCloseTo(0.0006707697526905695, 12);
  });

  it('is drawn without overlaps, with repairs pointing left', () => {
    const battle: Battle = { attacker: side([[ship({ cannons: { orange: 1 }, initiative: 1 }), 2]]), defender: side([[repairing(ship({ hull: 3, cannons: { yellow: 1 } })), 1]]) };
    const machine = buildAutomaton(battle, solveBattle(battle).order);
    if ('tooLarge' in machine) throw new Error();
    const { nodes } = layoutAutomaton(machine);
    for (let i = 0; i < nodes.length; i++)
      for (let j = i + 1; j < nodes.length; j++) expect(Math.hypot(nodes[i].x - nodes[j].x, nodes[i].y - nodes[j].y)).toBeGreaterThan(nodes[i].r + nodes[j].r);
    const between = machine.transitions.filter((t) => machine.states[t.from].damage !== machine.states[t.to].damage);
    expect(between.every((t) => nodes[t.to].x !== nodes[t.from].x)).toBe(true);
    expect(between.some((t) => nodes[t.to].x < nodes[t.from].x)).toBe(true);
  });
});

describe('repair agrees with a simulation', () => {
  // One target a side, so that hits are assigned in the only way there is.
  const TRIALS = 40_000;
  const rng = mulberry32(5);
  const pick = <T,>(xs: T[]) => xs[Math.floor(rng() * xs.length)];
  const randomShip = () =>
    ship({
      hull: pick([1, 2, 3, 4]),
      shield: pick([0, 1]),
      computer: pick([1, 2, 3]),
      initiative: pick([0, 1, 2, 3]),
      cannons: pick([{ yellow: 2 }, { yellow: 3 }, { orange: 1 }, { orange: 2 }, { yellow: 1, blue: 1 }]),
      missiles: pick([{}, {}, { orange: 2 }]),
    });
  for (let t = 0; t < 12; t++) {
    const battle: Battle = {
      attacker: side([[t % 3 === 0 ? randomShip() : repairing(randomShip()), 1]]),
      defender: side([[t % 3 === 1 ? randomShip() : repairing(randomShip()), 1]]),
    };
    it(`random duel ${t}`, () => {
      const p = solveBattle(battle).attackerWin;
      const sd = Math.sqrt(Math.max(p * (1 - p), 1e-4) / TRIALS);
      expect(Math.abs(simulate(battle, TRIALS, mulberry32(100 + t)) - p)).toBeLessThan(4 * sd);
    }, 30_000);
  }
});

describe('the estimate with repair', () => {
  const int = ship({ label: 'Int', cannons: { yellow: 1 }, initiative: 3, size: 2 });
  const cru = ship({ label: 'Cru', cannons: { orange: 1 }, computer: 1, initiative: 2, hull: 3, size: 4 });
  const dre = ship({ label: 'Dre', cannons: { yellow: 2 }, computer: 1, initiative: 1, hull: 2, size: 5 });

  it('is close to the exact odds in a battle too big for its endgame table', () => {
    const battle: Battle = { attacker: side([[cru, 4], [dre, 2]]), defender: side([[{ ...repairing(cru), label: 'R' }, 3], [dre, 2]]) };
    const exact = solveBattle(battle);
    expect(exact.approximate).toBeUndefined();
    const est = solveHybrid(battle);
    expect(est.approximate!.exactEndgameStates).toBeLessThan(exact.states);
    // Until the endgame it aims by a rule of thumb that knows nothing of repair. That costs up to 5 points here
    // (2 without repair), which the margin, for sampling error only, doesn't show.
    expect(Math.abs(est.attackerWin - exact.attackerWin)).toBeLessThan(0.06);
  }, 30_000);

  it('takes over from the exact solver in battles that are too big', () => {
    const battle: Battle = { attacker: side([[int, 8], [repairing(cru), 4], [dre, 2]]), defender: side([[int, 8], [cru, 4], [dre, 2]]) };
    const r = solveBattle(battle, { allowApproximate: true, oddsOnly: true });
    expect(r.approximate).toBeDefined();
    expect(r.attackerWin).toBeGreaterThan(0.5);
  }, 30_000);

  it('counts battles without end for the defender', () => {
    const wall = repairing(ship({ label: 'Wall', cannons: { yellow: 1 }, hull: 4, size: 4 }));
    const r = solveHybrid({ attacker: side([[wall, 1]]), defender: side([[wall, 1]]) }, { mcSamples: 400 });
    expect(r.attackerWin).toBe(0);
    expect(r.defenderWin).toBe(1);
  });
});
