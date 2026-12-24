// Lyra rerolls: one die at a time, seeing each result before the next. Compared with the brute-force solver in brute.ts and
// with cases worked out by hand.
import { describe, expect, it } from 'vitest';
import { solveRepairBattle } from '../src/combat/repair';
import { solveBattle } from '../src/combat/solver';
import type { Battle, BattleResult, CombatProfile, Side } from '../src/combat/types';
import { bruteOdds } from './brute';
import { mulberry32 } from './montecarlo';
import { ship } from './testkit';

const side = (groups: [CombatProfile, number][], extra: Partial<Side> = {}): Side => ({
  groups: groups.map(([profile, count]) => ({ profile, count })),
  isNeutral: false,
  ...extra,
});
const target = ship({ label: 'Target' });
const total = (r: BattleResult, winner: string) => r.outcomes.reduce((sum, o) => sum + (o.winner === winner ? o.probability : 0), 0);

function expectSurvivorsToMatch(r: BattleResult) {
  expect(total(r, 'attacker')).toBeCloseTo(r.attackerWin, 9);
  expect(total(r, 'defender')).toBeCloseTo(r.defenderWin, 9);
  expect(total(r, 'attacker') + total(r, 'defender') + total(r, 'draw')).toBeCloseTo(1, 9);
}

describe('by hand', () => {
  it.each([0, 1, 2, 5])('a missile die can be rerolled again and again: %i rerolls', (rerolls) => {
    const shooter = ship({ missiles: { yellow: 1 } });
    const r = solveBattle({ attacker: side([[shooter, 1]], { rerolls }), defender: side([[target, 1]]) });
    expect(r.attackerWin).toBeCloseTo(1 - (5 / 6) ** (rerolls + 1), 12);
  });
});

describe('agrees with brute force', () => {
  const WANTED = 30;
  it.each(['cannons', 'repair'])(`${WANTED} random battles: %s`, (kind) => {
    const rng = mulberry32(29);
    const pick = <T,>(xs: T[]) => xs[Math.floor(rng() * xs.length)];
    const withRepair = kind.endsWith('repair');
    const randomShip = (label: string): CombatProfile => ({
      ...ship({
        label,
        size: pick([2, 4, 5]),
        hull: pick([0, 0, 1, 2]),
        shield: pick([0, 0, 1, 2]),
        computer: pick([0, 1, 2]),
        initiative: pick([0, 1, 2, 3]),
        cannons: pick([{}, { yellow: 1 }, { yellow: 1, orange: 1 }, { orange: 1 }, { red: 1 }]),
        missiles: pick([{}, {}, {}, { orange: 1 }, { yellow: 1, blue: 1 }]),
      }),
      ...(withRepair && rng() < 0.4 ? { repair: 1 } : {}),
    });
    const randomSide = (label: string) =>
      side(Array.from({ length: pick([1, 1, 2]) }, (_, i) => [randomShip(label + i), pick([1, 1, 2])]), {
        antimatterSplitter: rng() < 0.3,
        rerolls: pick([0, 1, 1, 2, 3]),
      });
    let compared = 0;
    while (compared < WANTED) {
      const battle: Battle = { attacker: randomSide('A'), defender: randomSide('D') };
      const ships = [...battle.attacker.groups, ...battle.defender.groups].map((g) => g.profile);
      if (!battle.attacker.rerolls && !battle.defender.rerolls) continue;
      if (withRepair && !ships.some((p) => p.repair)) continue;
      const r = solveBattle(battle);
      expectSurvivorsToMatch(r);
      const odds = bruteOdds(battle, r.order!, { maxStates: 300, maxDice: 3, maxSweeps: 200 });
      if (!odds) continue;
      compared++;
      expect(r.attackerWin, JSON.stringify(battle)).toBeCloseTo(odds[0], 9);
      expect(r.defenderWin, JSON.stringify(battle)).toBeCloseTo(odds[1], 9);
      if (kind === 'cannons') expect(solveRepairBattle(battle).attackerWin).toBeCloseTo(r.attackerWin, 10);
    }
  }, 60_000);
});
