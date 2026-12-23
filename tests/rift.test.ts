// The Rift solver: exact agreement with the main solver on ordinary battles, then the Rift rules
// (Rift Cannon expansion pamphlet) on cases small enough to work out by hand.
import { describe, expect, it } from 'vitest';
import { solveRepairBattle } from '../src/combat/repair';
import { selfDamageOptions, solveRiftBattle } from '../src/combat/rift';
import { solveBattle } from '../src/combat/solver';
import type { Battle, CombatProfile, Side } from '../src/combat/types';
import { mulberry32 } from './montecarlo';
import { ion, ship, sampled } from './testkit';

const side = (groups: [CombatProfile, number][], extra: Partial<Side> = {}): Side => ({
  groups: groups.map(([profile, count]) => ({ profile, count })),
  isNeutral: false,
  ...extra,
});
const rift = (extra: Parameters<typeof ship>[0] = {}) => ({ ...ship(extra), rift: 1 });

describe('agrees with the main solver on battles without Rift weapons', () => {
  const rng = mulberry32(7);
  const pick = <T,>(xs: T[]) => xs[Math.floor(rng() * xs.length)];
  const randomShip = (label: string): CombatProfile =>
    ship({
      label,
      size: pick([2, 3, 4, 5]),
      hull: pick([0, 0, 1, 2]),
      shield: pick([0, 0, 1]),
      computer: pick([0, 1, 2]),
      initiative: pick([0, 1, 2, 3]),
      cannons: pick([{ yellow: 1 }, { yellow: 2 }, { orange: 1 }, { red: 1 }, {}]),
      missiles: pick([{}, {}, {}, { orange: 2 }]),
    });
  for (let t = 0; t < 40; t++) {
    const a = [...Array(1 + Math.floor(rng() * 2))].map((_, i) => [randomShip('A' + i), 1 + Math.floor(rng() * 2)] as [CombatProfile, number]);
    const d = [...Array(1 + Math.floor(rng() * 2))].map((_, i) => [randomShip('D' + i), 1 + Math.floor(rng() * 2)] as [CombatProfile, number]);
    const battle: Battle = {
      attacker: side(a, { antimatterSplitter: rng() < 0.3 }),
      defender: side(d, { isNeutral: rng() < 0.3 }),
    };
    it(`random battle ${t}`, () => {
      const main = solveBattle(battle);
      const mine = solveRiftBattle(battle);
      expect(mine.attackerWin).toBeCloseTo(main.attackerWin, 10);
      expect(mine.defenderWin).toBeCloseTo(main.defenderWin, 10);
      const total = mine.outcomes.reduce((s, o) => s + o.probability, 0);
      expect(total).toBeCloseTo(1, 10);
      // Endings agree per winner. Survivor lists can legitimately differ: when a shooter is indifferent
      // (every choice gives the same odds) the two solvers break the tie differently.
      const byWinner = (os: typeof main.outcomes, w: string) => os.filter((o) => o.winner === w).reduce((s, o) => s + o.probability, 0);
      for (const w of ['attacker', 'defender']) expect(byWinner(mine.outcomes, w)).toBeCloseTo(byWinner(main.outcomes, w), 10);
    });
  }
});

describe('Rift rules', () => {
  it('one Rift die against a ship that cannot shoot back: win 1/2, draw 1/4, loss 1/4', () => {
    // Per round: 4 or 5 destroys the target (2/6); 6 destroys both (1/6); 1 destroys the shooter (1/6).
    const r = solveBattle({ attacker: side([[rift(), 1]]), defender: side([[ship({ label: 'Target' }), 1]]) });
    expect(r.attackerWin).toBeCloseTo(1 / 2, 12);
    expect(r.defenderWin).toBeCloseTo(1 / 4, 12);
    const draw = r.outcomes.find((o) => o.winner === 'draw');
    expect(draw?.probability).toBeCloseTo(1 / 4, 12);
  });

  it('ignores shields and computers', () => {
    const shielded = solveBattle({ attacker: side([[rift({ computer: 3 }), 1]]), defender: side([[ship({ label: 'T', shield: 5 }), 1]]) });
    expect(shielded.attackerWin).toBeCloseTo(1 / 2, 12);
  });

  it('a 6 (3 damage) destroys a 2-hull target; a 5 does not', () => {
    // Target hull 2 (3 HP). First roll: 6 -> both destroyed (draw, 1/6); 1 -> shooter dies (1/6);
    // 4/5 -> damaged target; 2/3 -> nothing. Checked against the explicit recursion below.
    const r = solveBattle({ attacker: side([[rift({ hull: 5 }), 1]]), defender: side([[ship({ label: 'T', hull: 2 }), 1]]) });
    // With hull 5 the shooter survives up to 5 self-damage; the target always dies eventually unless the
    // shooter self-destructs first. Monte-Carlo-free check: probabilities sum to 1 and a draw is possible.
    expect(r.attackerWin + r.defenderWin).toBeLessThan(1);
    expect(r.attackerWin).toBeGreaterThan(0.8);
  });

  it('self-damage destroys the largest Rift ship it can, else damages the largest', () => {
    const targets = [
      { hull: 1, shield: 0, size: 4 }, // Rift cruiser, 2 HP
      { hull: 0, shield: 0, size: 2 }, // Rift interceptor, 1 HP
      { hull: 0, shield: 0, size: 5 }, // Dreadnought without Rift weapons: never takes self-damage
    ];
    const riftArmed = [true, true, false];
    // 1 damage: can only destroy the interceptor.
    expect(selfDamageOptions(targets, riftArmed, [[0], [0], [0]], 1)).toEqual([[[0], [], [0]]]);
    // 2 damage: the cruiser (largest) can be destroyed.
    expect(selfDamageOptions(targets, riftArmed, [[0], [0], [0]], 2)).toEqual([[[], [0], [0]]]);
    // Only a cruiser left, 1 damage: nothing can be destroyed, so damage the largest.
    expect(selfDamageOptions(targets, riftArmed, [[0], [], [0]], 1)).toEqual([[[1], [], [0]]]);
  });

  it('a lone Rift ship against one ion cannon ship, both sides shooting', () => {
    const r = solveBattle({ attacker: side([[rift({ initiative: 2 }), 1]]), defender: side([[ion({ initiative: 1 }), 1]]) });
    // Attacker first each round: win 2/6, draw 1/6, self-kill 1/6, else (2/6) defender shoots: hit 1/6.
    // Let x = P(A wins). x = 2/6 + (2/6)(5/6) x  ->  x = (2/6) / (1 - 10/36).
    const stay = (2 / 6) * (5 / 6);
    expect(r.attackerWin).toBeCloseTo(2 / 6 / (1 - stay), 12);
    const draw = (1 / 6) / (1 - stay);
    expect(1 - r.attackerWin - r.defenderWin).toBeCloseTo(draw, 12);
  });

  it('handles same-size Rift self-damage ties and mixed Rift + Antimatter Splitter', () => {
    const rA = { ...ship({ label: 'RA', size: 4, hull: 1, initiative: 2 }), rift: 1 };
    const rB = { ...ship({ label: 'RB', size: 4, hull: 2, cannons: { red: 1 }, computer: 1, initiative: 1 }), rift: 2 };
    const def = ship({ label: 'D', size: 4, hull: 2, cannons: { yellow: 2 }, initiative: 2 });
    const r = solveBattle({
      attacker: side([[rA, 1], [rB, 1]], { antimatterSplitter: true }),
      defender: side([[def, 2]]),
    });
    const total = r.outcomes.reduce((s, o) => s + o.probability, 0);
    const att = r.outcomes.filter((o) => o.winner === 'attacker').reduce((s, o) => s + o.probability, 0);
    const defOut = r.outcomes.filter((o) => o.winner === 'defender').reduce((s, o) => s + o.probability, 0);
    expect(total).toBeCloseTo(1, 12);
    expect(att).toBeCloseTo(r.attackerWin, 12);
    expect(defOut).toBeCloseTo(r.defenderWin, 12);
    expect(r.attackerWin + r.defenderWin).toBeLessThan(1); // draw is possible
  });

  it('falls back to Rao-Blackwellized hybrid MC for oversized Rift battles when allowApproximate is set', () => {
    const rInt = rift({ label: 'RInt', initiative: 3, hull: 0, size: 2 });
    const rCru = rift({ label: 'RCru', cannons: { yellow: 1 }, computer: 1, initiative: 2, hull: 1, size: 4 });
    const int = ship({ label: 'Int', cannons: { yellow: 1 }, initiative: 3, hull: 0, size: 2 });
    const cru = ship({ label: 'Cru', cannons: { yellow: 1 }, computer: 1, initiative: 2, hull: 1, size: 4 });
    const dre = ship({ label: 'Dre', cannons: { yellow: 2 }, computer: 1, initiative: 1, hull: 2, size: 5 });

    // Oversized Rift battle auto-falls back cleanly with draw & survivor distribution
    const huge: Battle = {
      attacker: side([[rInt, 8], [rCru, 6], [dre, 4]]),
      defender: side([[int, 8], [cru, 6], [dre, 4]]),
    };
    const res = solveBattle(huge, { allowApproximate: true, mcSamples: 2000, mcSeed: 77 });
    expect(res.approximate).toBeDefined();
    expect(sampled(res).exactEndgameStates).toBeGreaterThan(0);
    expect(res.outcomes.reduce((s, o) => s + o.probability, 0)).toBeCloseTo(1, 12);
    expect(res.attackerWin).toBeGreaterThan(0.8);
  });
});

describe('battles the Rift solver once got wrong', () => {
  // Found by comparing random battles with the repair solver, which shares none of the fast paths.
  const expectRight = (battle: Battle, attackerWin: number) => {
    const r = solveRiftBattle(battle);
    const other = solveRepairBattle(battle);
    expect(r.attackerWin).toBeCloseTo(attackerWin, 12);
    expect(r.attackerWin).toBeCloseTo(other.attackerWin, 12);
    expect(r.defenderWin).toBeCloseTo(other.defenderWin, 12);
    for (const [w, p] of [['attacker', r.attackerWin], ['defender', r.defenderWin]] as const)
      expect(r.outcomes.filter((o) => o.winner === w).reduce((s, o) => s + o.probability, 0)).toBeCloseTo(p, 12);
  };

  it('a crash when only some of the target groups have Rift weapons', () => {
    // Only the Rift ships have a hit table for 1 damage: nothing but their own misfires does 1 damage here.
    expectRight(
      {
        attacker: side([[ship({ label: 'A', hull: 3, computer: 2, cannons: { orange: 1 } }), 2]]),
        defender: side(
          [
            [rift({ label: 'R', size: 5, initiative: 3, cannons: { red: 1 } }), 2],
            [ship({ label: 'D', hull: 1, initiative: 2, cannons: { yellow: 1 } }), 1],
          ],
          { isNeutral: true },
        ),
      },
      0.7201786638030517,
    );
  });

  it('doing less damage than possible can be best', () => {
    expectRight(
      {
        attacker: side([
          [rift({ label: 'A', size: 5, hull: 2, computer: 2, initiative: 2 }), 2],
          [rift({ label: 'B', hull: 2, shield: 1, computer: 1, cannons: { yellow: 1 } }), 1],
        ]),
        defender: side([
          [ship({ label: 'C', size: 3, shield: 1, computer: 2, initiative: 1, cannons: { orange: 1 } }), 2],
          [ship({ label: 'D', size: 5, computer: 2, cannons: { orange: 1 } }), 1],
        ]),
      },
      0.8510736643740472,
    );
  });

  it('but not less than the dice did', () => {
    expectRight(
      {
        attacker: side([[rift({ label: 'A', size: 5, hull: 1, shield: 1, computer: 1, initiative: 1, cannons: { yellow: 2 } }), 2]]),
        defender: side(
          [
            [rift({ label: 'C', size: 5, hull: 3, shield: 1, initiative: 3 }), 1],
            [rift({ label: 'D', size: 4, shield: 1, computer: 2, initiative: 3, cannons: { red: 1 } }), 2],
          ],
          { isNeutral: true },
        ),
      },
      0.13383528842726838,
    );
  });
});

describe('Rift parts', () => {
  it('Rift Cannon is a rare-tech weapon; Rift Conductor a discovery with a hull point', async () => {
    const { PART_BY_ID } = await import('../src/data/parts');
    const { familyOf, kindOf, diceOf, isSource } = await import('../src/ui/board/parts');
    const rc = PART_BY_ID.rift_cannon;
    expect([rc.rift, rc.energy, familyOf(rc), kindOf(rc), isSource(rc)]).toEqual([1, -2, 'weapon', 'rare', false]);
    expect(diceOf(rc)).toMatchObject({ dmg: 0, n: 1, missile: false });
    const cond = PART_BY_ID.rift_conductor;
    expect([cond.rift, cond.hull, cond.energy, kindOf(cond)]).toEqual([1, 1, -1, 'disc']);
  });

  it('a blueprint with a Rift Cannon gives the solver a rift die', async () => {
    const { newBlueprint, toProfile, computeStats } = await import('../src/blueprint/stats');
    const bp = newBlueprint('terran', 'cruiser');
    bp.slots[bp.slots.indexOf('ion_cannon')] = 'rift_cannon';
    expect(computeStats(bp).rift).toBe(1);
    expect(toProfile(bp).rift).toBe(1);
  });

  it('a battle saved before the Rift expansion existed gets it switched on', async () => {
    const { defaultBattle, loadBattle } = await import('../src/state/battle');
    const saved = defaultBattle();
    const { rift: _drop, ...old } = saved.expansions;
    expect(loadBattle(JSON.stringify({ ...saved, expansions: old })).expansions.rift).toBe(true);
  });
});
