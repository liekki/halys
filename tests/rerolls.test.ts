// Lyra rerolls: one die at a time, seeing each result before the next. Compared with the brute-force solver in brute.ts and
// with cases worked out by hand, with and without Rift weapons.
import { describe, expect, it } from 'vitest';
import { solveHybrid } from '../src/combat/hybrid';
import { solveRepairBattle } from '../src/combat/repair';
import { solveBattle } from '../src/combat/solver';
import { solveInSteps } from '../src/combat/steps';
import type { Battle, BattleResult, CombatProfile, Side } from '../src/combat/types';
import { bruteOdds } from './brute';
import { mulberry32 } from './montecarlo';
import { ion, ship } from './testkit';

const side = (groups: [CombatProfile, number][], extra: Partial<Side> = {}): Side => ({
  groups: groups.map(([profile, count]) => ({ profile, count })),
  isNeutral: false,
  ...extra,
});
const rift = (extra: Parameters<typeof ship>[0] = {}, dice = 1): CombatProfile => ({ ...ship(extra), rift: dice });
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

  // Without rerolls the die wins 1/2, and draws and loses 1/4 each. With some, 4 and 5 win, 1 and 6 are rerolled, and after
  // 2 and 3 it is better to wait for the next round. So a = 1/3 + 1/3 * (a with one less) + 1/3 * a.
  it.each([[0, 1 / 2], [1, 3 / 4], [2, 7 / 8], [3, 15 / 16]])('one Rift die against a ship that cannot shoot back: %i rerolls', (rerolls, win) => {
    const r = solveBattle({ attacker: side([[rift(), 1]], { rerolls }), defender: side([[target, 1]]) });
    expect(r.attackerWin).toBeCloseTo(win, 12);
    expect(r.defenderWin).toBeCloseTo((1 - win) / 2, 12);
    expect(total(r, 'draw')).toBeCloseTo((1 - win) / 2, 12);
  });
});

describe('agrees with brute force', () => {
  const WANTED = 30;
  it.each(['cannons', 'repair', 'Rift', 'Rift and repair'])(`${WANTED} random battles: %s`, (kind) => {
    const rng = mulberry32(29);
    const pick = <T,>(xs: T[]) => xs[Math.floor(rng() * xs.length)];
    const withRift = kind.startsWith('Rift');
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
      ...(withRift && rng() < 0.6 ? { rift: 1 } : {}),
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
      if ((withRift && !ships.some((p) => p.rift)) || (withRepair && !ships.some((p) => p.repair))) continue;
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

describe('best choices that go in circles', () => {
  // With draws possible, the two fleets' best choices follow each other for ever in these.
  const battles: [string, Side, Side][] = [
    ['a Rift ship and an ion ship', side([[rift({ size: 5, hull: 2 }), 1], [ion({ size: 5, hull: 1, computer: 1 }), 1]], { rerolls: 1 }), side([[rift({ size: 5, computer: 1, initiative: 1, cannons: { orange: 1 } }), 1]], { rerolls: 1 })],
    ['a shielded ion ship and a Rift ship', side([[ion({ size: 5, shield: 1, computer: 1, initiative: 2 }), 1], [rift({ size: 2, hull: 2, computer: 1, initiative: 2 }), 1]], { rerolls: 1 }), side([[rift({ size: 2, computer: 1, initiative: 1, cannons: { orange: 1 } }), 1]], { rerolls: 1 })],
    ['one Rift ship against three', side([[rift({ size: 5, computer: 1, initiative: 2 }), 1]], { rerolls: 1 }), side([[rift({ size: 5, initiative: 1 }), 1], [ship({ size: 5, hull: 2, initiative: 2, cannons: { orange: 1 } }), 2]], { rerolls: 1 })],
  ];
  it.each(battles)('are averaged quickly, with survivors that fit the odds: %s', (_, attacker, defender) => {
    const r = solveBattle({ attacker, defender });
    expect(bruteOdds({ attacker, defender }, r.order!, { maxSweeps: 1000 })).toBeNull(); // never settles
    expect(r.approximate).toBeUndefined();
    expectSurvivorsToMatch(r);
  });
});

describe('estimates with Rift weapons and rerolls', () => {
  const fleet = (counts: number[], riftDice: number, rerolls: number) =>
    side(
      [
        [ion({ label: 'I', initiative: 3, size: 2 }), counts[0]],
        [{ ...ion({ label: 'C', computer: 1, initiative: 2, hull: 1, size: 4 }), rift: riftDice }, counts[1]],
        [{ ...ship({ label: 'D', cannons: { yellow: 2 }, computer: 1, initiative: 1, hull: 2, size: 5 }), rift: riftDice }, counts[2]],
      ],
      { rerolls },
    );

  it('are given for battles too big for exact odds', () => {
    const r = solveInSteps({ attacker: fleet([8, 4, 2], 1, 3), defender: fleet([8, 4, 2], 0, 2) }, { preview: true, mcSamples: 2000 });
    expect(r.approximate).toBeDefined();
    expect(r.attackerWin).toBeGreaterThan(0.5);
    expect(total(r, 'attacker') + total(r, 'defender') + total(r, 'draw')).toBeCloseTo(1, 6);
  });

  it('are near the exact odds', () => {
    const battle = { attacker: fleet([2, 2, 0], 1, 2), defender: fleet([2, 2, 0], 0, 0) };
    const exact = solveBattle(battle);
    const rough = solveHybrid(battle, { mcSamples: 20_000 });
    expect(Math.abs(rough.attackerWin - exact.attackerWin)).toBeLessThan(0.05);
  });
});

describe('multi-color, multi-shield, and mirror rerolls agree across solvers', () => {
  it('matches repair solver on multi-color cannons vs multi-shield and Lyra mirror', () => {
    const int = ship({ label: 'I', cannons: { yellow: 1 }, initiative: 3, size: 2 });
    const cru = ship({ label: 'C', cannons: { orange: 1 }, computer: 1, initiative: 2, hull: 1, shield: 1, size: 4 });
    const dre = ship({ label: 'D', cannons: { yellow: 1, orange: 1, red: 1 }, computer: 2, initiative: 1, hull: 2, shield: 2, size: 5 });
    const multi: Battle = { attacker: side([[dre, 2]], { rerolls: 4 }), defender: side([[int, 1], [cru, 1], [dre, 1]]) };
    const rMulti = solveBattle(multi);
    expectSurvivorsToMatch(rMulti);
    expect(rMulti.attackerWin).toBeCloseTo(solveRepairBattle(multi, { oddsOnly: true }).attackerWin, 10);

    const mirror: Battle = {
      attacker: side([[int, 4], [cru, 1]], { rerolls: 3 }),
      defender: side([[int, 4], [cru, 1]], { rerolls: 3 }),
    };
    const rMirror = solveBattle(mirror);
    expectSurvivorsToMatch(rMirror);
    expect(rMirror.attackerWin).toBeCloseTo(solveRepairBattle(mirror, { oddsOnly: true }).attackerWin, 10);
  });
});
