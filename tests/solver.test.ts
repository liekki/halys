import { describe, expect, it } from 'vitest';
import { enumerateAssignments, neutralBest } from '../src/combat/assign';
import { NEUTRALS } from '../src/data/neutrals';
import { solveRepairBattle } from '../src/combat/repair';
import { solveRiftBattle } from '../src/combat/rift';
import { solveBattle } from '../src/combat/solver';
import { TooLargeError, type Battle, type CombatProfile, type Side } from '../src/combat/types';
import { mulberry32, simulate } from './montecarlo';
import { ion, ship, sampled } from './testkit';

const side = (groups: [CombatProfile, number][], extra: Partial<Side> = {}): Side => ({
  groups: groups.map(([profile, count]) => ({ profile, count })),
  isNeutral: false,
  ...extra,
});

describe('closed-form duels', () => {
  it('equal 1-shot ships: defender shoots first and wins 6/11', () => {
    const r = solveBattle({ attacker: side([[ion(), 1]]), defender: side([[ion(), 1]]) });
    expect(r.defenderWin).toBeCloseTo(6 / 11, 14);
  });

  it('higher initiative shoots first', () => {
    const r = solveBattle({ attacker: side([[ion({ initiative: 3 }), 1]]), defender: side([[ion({ initiative: 2 }), 1]]) });
    expect(r.attackerWin).toBeCloseTo(6 / 11, 14);
  });

  it('neutral ships fire by initiative, however they are listed', () => {
    const group = (id: string, count: number): [CombatProfile, number] => [NEUTRALS.find((n) => n.id === id)!.profile, count];
    const cruiser = ion({ label: 'Cruiser', size: 4, hull: 1, computer: 1, initiative: 2 });
    const ancients = group('ancient_adv', 2);
    const guardian = group('guardian', 1);
    for (const solve of [solveBattle, solveRiftBattle, solveRepairBattle])
      for (const groups of [[ancients, guardian], [guardian, ancients]]) {
        const r = solve({ attacker: side([[cruiser, 4]]), defender: side(groups, { isNeutral: true }) });
        expect(r.firingOrder).toEqual(['Defender: Guardian', 'Attacker: Cruiser', 'Defender: Ancient (advanced)']);
        expect(r.attackerWin).toBeCloseTo(0.06148121711430834, 12);
      }
  });

  it('asymmetric computers: closed form p1 / (1 - (1-p1)(1-p2))', () => {
    // attacker +2 computer (p=1/2) but shoots second; defender p=1/6 shoots first
    const r = solveBattle({ attacker: side([[ion({ computer: 2 }), 1]]), defender: side([[ion(), 1]]) });
    const p1 = 1 / 6;
    const p2 = 1 / 2;
    const defWins = p1 / (1 - (1 - p1) * (1 - p2));
    expect(r.defenderWin).toBeCloseTo(defWins, 14);
  });

  it('two hulls: needs two hits (exact recursion by hand)', () => {
    // attacker has hull 1 (takes 2 hits), defender hull 0; both p = 1/6, defender first.
    // Let q = 1/6. States (attacker damage d). From d=0: defender hits w.p. q -> d=1.
    // Solve V(d) = P(attacker wins) at round start.
    const q = 1 / 6;
    // V1 = (1-q) q / (1 - (1-q)^2)
    const V1 = ((1 - q) * q) / (1 - (1 - q) ** 2);
    // V0 = q*V1' + (1-q)*(q + (1-q) V0)  where V1' = value at d=1 mid-round (attacker fires next)
    // mid-round at d=1, attacker to fire: W = q + (1-q) * V1
    const W = q + (1 - q) * V1;
    const V0 = (q * W + (1 - q) * q) / (1 - (1 - q) ** 2);
    const r = solveBattle({ attacker: side([[ion({ hull: 1 }), 1]]), defender: side([[ion(), 1]]) });
    expect(r.attackerWin).toBeCloseTo(V0, 14);
  });
});

describe('rules', () => {
  it('stalemate (no cannons anywhere) is a defender win', () => {
    const r = solveBattle({ attacker: side([[ship({}), 2]]), defender: side([[ship({}), 1]]) });
    expect(r.attackerWin).toBe(0);
  });

  it('missiles fire exactly once', () => {
    const r = solveBattle({
      attacker: side([[ship({ missiles: { yellow: 1 } }), 1]]),
      defender: side([[ship({}), 1]]),
    });
    expect(r.attackerWin).toBeCloseTo(1 / 6, 14);
  });

  it('two missile dice: 1 - (5/6)^2', () => {
    const r = solveBattle({
      attacker: side([[ship({ missiles: { yellow: 2 } }), 1]]),
      defender: side([[ship({ hull: 0 }), 1]]),
    });
    expect(r.attackerWin).toBeCloseTo(1 - (5 / 6) ** 2, 14);
  });

  it('neutral targeting matches the rulebook example (p. 19)', () => {
    // Interceptor (hull 0) and Dreadnought (hull 2); two 1-damage hits.
    const targets = [
      { hull: 0, shield: 0, size: 2 },
      { hull: 2, shield: 0, size: 5 },
    ];
    const start = [[0], [0]];
    const hits = [
      { damage: 1, maxShield: 0 },
      { damage: 1, maxShield: 0 },
    ];
    const best = neutralBest(targets, start, enumerateAssignments(targets, start, hits));
    expect(best).toEqual([[[], [1]]]);
  });

  it('antimatter splitter lets one red hit kill four ships', () => {
    const killer = ship({ cannons: { red: 1 }, computer: 5, initiative: 9 });
    const deadly = ship({ cannons: { yellow: 6 }, computer: 5 });
    const battle = (split: boolean): Battle => ({
      attacker: side([[killer, 1]], { antimatterSplitter: split }),
      defender: side([[deadly, 4]]),
    });
    expect(solveBattle(battle(true)).attackerWin).toBeGreaterThan(0.83);
    expect(solveBattle(battle(false)).attackerWin).toBeLessThan(0.01);
  });

  it('Lyra rerolls strictly help', () => {
    const b = (rerolls: number): Battle => ({
      attacker: side([[ion({ hull: 1 }), 2]], { rerolls }),
      defender: side([[ion({ hull: 2, computer: 1 }), 2]]),
    });
    const base = solveBattle(b(0)).attackerWin;
    const one = solveBattle(b(1)).attackerWin;
    const two = solveBattle(b(2)).attackerWin;
    expect(one).toBeGreaterThan(base);
    expect(two).toBeGreaterThan(one);
  });

  it('survivor distribution sums to 1 and matches win probability', () => {
    const r = solveBattle({ attacker: side([[ion({ hull: 1 }), 3]]), defender: side([[ion({ hull: 2 }), 2]]) });
    const total = r.outcomes.reduce((a, o) => a + o.probability, 0);
    expect(total).toBeCloseTo(1, 12);
    const att = r.outcomes.filter((o) => o.winner === 'attacker').reduce((a, o) => a + o.probability, 0);
    expect(att).toBeCloseTo(r.attackerWin, 12);
  });

  it('respects stateLimit with TooLargeError', () => {
    const b: Battle = {
      attacker: side([[ion({ hull: 1 }), 3]]),
      defender: side([[ion({ hull: 2 }), 2]]),
    };
    expect(() => solveBattle(b, { stateLimit: 10 })).toThrow(TooLargeError);
  });

  it('handles sparse missile-vs-cannon damage divergence and Lyra rerolls on both sides', () => {
    const mShip = ship({ missiles: { yellow: 1 }, cannons: { red: 1 }, hull: 4, initiative: 2 });
    const dShip = ship({ cannons: { red: 1 }, hull: 4, initiative: 1 });
    const r = solveBattle({
      attacker: side([[mShip, 1]], { rerolls: 1 }),
      defender: side([[dShip, 1]], { rerolls: 1 }),
    });
    const total = r.outcomes.reduce((a, o) => a + o.probability, 0);
    const att = r.outcomes.filter((o) => o.winner === 'attacker').reduce((a, o) => a + o.probability, 0);
    expect(total).toBeCloseTo(1, 12);
    expect(att).toBeCloseTo(r.attackerWin, 12);
    expect(r.attackerWin).toBeGreaterThan(0.5);
  });

  it('gives the same answer from the dense and sparse solvers when missiles add damage values', () => {
    const mShip = ship({ missiles: { yellow: 1 }, cannons: { red: 1 }, hull: 4, initiative: 2 });
    const dShip = ship({ cannons: { red: 1 }, hull: 4, initiative: 1 });
    // The limits admit the reachable states but not the whole dense space, which forces sparse.
    for (const [rerolls, stateLimit] of [[0, 18], [1, 70]]) {
      const b: Battle = {
        attacker: side([[mShip, 1]], { rerolls }),
        defender: side([[dShip, 1]], { rerolls }),
      };
      const dense = solveBattle(b);
      const sparse = solveBattle(b, { stateLimit });
      expect(sparse.states).toBeLessThan(dense.states);
      expect(sparse.attackerWin).toBeCloseTo(dense.attackerWin, 13);
      expect(sparse.outcomes.length).toBe(dense.outcomes.length);
    }
  });

  it('handles mixed armed and unarmed ships (partial stalemate)', () => {
    const unarmed = ship({ hull: 2, initiative: 0 });
    const r = solveBattle({
      attacker: side([[ion(), 1], [unarmed, 1]]),
      defender: side([[ion(), 1], [unarmed, 1]]),
    });
    const total = r.outcomes.reduce((a, o) => a + o.probability, 0);
    const att = r.outcomes.filter((o) => o.winner === 'attacker').reduce((a, o) => a + o.probability, 0);
    expect(total).toBeCloseTo(1, 12);
    expect(att).toBeCloseTo(r.attackerWin, 12);
    // Equal ships, defender shoots first -> defender favored
    expect(r.defenderWin).toBeGreaterThan(0.5);
  });

  it('handles defender-side 1-hit DP axis selection (defender Antimatter Splitter)', () => {
    const amDre = ship({ cannons: { red: 2 }, computer: 2, hull: 2, initiative: 1, size: 5 });
    const r = solveBattle({
      attacker: side([[ion({ hull: 0, initiative: 3 }), 3], [ion({ hull: 1, initiative: 2 }), 2]]),
      defender: side([[amDre, 2]], { antimatterSplitter: true }),
    });
    const total = r.outcomes.reduce((a, o) => a + o.probability, 0);
    const att = r.outcomes.filter((o) => o.winner === 'attacker').reduce((a, o) => a + o.probability, 0);
    expect(total).toBeCloseTo(1, 12);
    expect(att).toBeCloseTo(r.attackerWin, 12);
    expect(r.defenderWin).toBeGreaterThan(0.9);
  });

  it('falls back to Rao-Blackwellized hybrid MC when allowApproximate is set', () => {
    const int = ship({ label: 'Int', cannons: { yellow: 1 }, initiative: 3, hull: 0, size: 2 });
    const cru = ship({ label: 'Cru', cannons: { yellow: 1 }, computer: 1, initiative: 2, hull: 1, size: 4 });
    const dre = ship({ label: 'Dre', cannons: { yellow: 2 }, computer: 1, initiative: 1, hull: 2, size: 5 });

    // Trigger fallback via low stateLimit on a battle whose exact answer we know
    const b: Battle = {
      attacker: side([[int, 4], [cru, 2], [dre, 1]]),
      defender: side([[int, 3], [cru, 2], [dre, 1]]),
    };
    const exact = solveBattle(b);
    const approx = solveBattle(b, { stateLimit: 100, allowApproximate: true, mcSamples: 2000, mcSeed: 123 });
    expect(approx.approximate).toBeDefined();
    expect(sampled(approx).samples).toBeGreaterThanOrEqual(2000);
    expect(sampled(approx).exactEndgameStates).toBeGreaterThan(0);
    expect(Math.abs(approx.attackerWin - exact.attackerWin)).toBeLessThan(0.01);
    const total = approx.outcomes.reduce((a, o) => a + o.probability, 0);
    const att = approx.outcomes.filter((o) => o.winner === 'attacker').reduce((a, o) => a + o.probability, 0);
    expect(total).toBeCloseTo(1, 12);
    expect(att).toBeCloseTo(approx.attackerWin, 12);

    // Oversized battle exceeding DEFAULT_STATE_LIMIT resolves quickly via hybrid fallback
    const huge: Battle = {
      attacker: side([[int, 10], [cru, 6], [dre, 4]]),
      defender: side([[int, 10], [cru, 6], [dre, 4]]),
    };
    const hugeRes = solveBattle(huge, { allowApproximate: true, mcSamples: 2000, mcSeed: 456 });
    expect(hugeRes.approximate).toBeDefined();
    expect(hugeRes.attackerWin).toBeGreaterThan(0.3);
    expect(hugeRes.attackerWin).toBeLessThan(0.5);
    expect(hugeRes.outcomes.reduce((a, o) => a + o.probability, 0)).toBeCloseTo(1, 12);
  });
});

describe('optimal assignment', () => {
  // Attacker fires first with two near-certain hits. The defender's survivors are deadly.
  const sniper = ship({ cannons: { yellow: 2 }, computer: 5, initiative: 9, hull: 0 });
  const deadly = ship({ cannons: { yellow: 8 }, computer: 5, hull: 0 });

  it('spreads hits across two one-hit ships', () => {
    const r = solveBattle({ attacker: side([[sniper, 1]]), defender: side([[deadly, 2]]) });
    expect(r.attackerWin).toBeGreaterThan((5 / 6) ** 2);
    expect(r.attackerWin).toBeLessThan((5 / 6) ** 2 + 0.01);
  });

  it('focuses both hits on the dangerous two-hit ship and ignores the harmless one', () => {
    const tough = ship({ cannons: { yellow: 8 }, computer: 5, hull: 1, size: 5 });
    const harmless = ship({ hull: 0, size: 2 });
    const r = solveBattle({ attacker: side([[sniper, 1]]), defender: side([[tough, 1], [harmless, 1]]) });
    // Both hits on the tough ship: (5/6)^2, then the harmless ship is cleaned up for free.
    expect(r.attackerWin).toBeGreaterThan((5 / 6) ** 2);
  });
});

describe('Monte Carlo cross-check (forced-assignment matchups)', () => {
  const rng = mulberry32(2026);
  const ri = (lo: number, hi: number) => lo + Math.floor(rng() * (hi - lo + 1));
  const randomShip = (oneHit: boolean): CombatProfile =>
    ship({
      hull: oneHit ? 0 : ri(0, 3),
      shield: ri(0, 2),
      computer: ri(0, 2),
      initiative: ri(0, 3),
      cannons: { yellow: ri(0, 2), orange: ri(0, 1), red: rng() < 0.15 ? 1 : 0 },
      missiles: rng() < 0.3 ? { orange: ri(1, 2) } : {},
    });

  for (let i = 0; i < 12; i++) {
    const multiA = rng() < 0.5;
    const multiD = rng() < 0.5;
    const a = randomShip(multiA);
    const d = randomShip(multiD);
    if (Object.values(a.cannons).every((v) => v === 0)) a.cannons.yellow = 1;
    const battle: Battle = {
      attacker: side([[a, multiA ? ri(2, 3) : 1]]),
      defender: side([[d, multiD ? ri(2, 3) : 1]]),
    };
    it(`random matchup #${i + 1}`, () => {
      const exact = solveBattle(battle).attackerWin;
      const N = 40000;
      const est = simulate(battle, N, mulberry32(i + 1));
      const sigma = Math.sqrt(Math.max(exact * (1 - exact), 1e-6) / N);
      expect(Math.abs(est - exact)).toBeLessThan(4 * sigma + 1e-9);
    });
  }
});

describe('oddsOnly mode', () => {
  const int = ship({ label: 'Int', cannons: { yellow: 1 }, initiative: 3, hull: 0, size: 1 });
  const cru = ship({ label: 'Cru', cannons: { yellow: 1 }, computer: 1, initiative: 2, hull: 1, size: 3 });
  const dre = ship({ label: 'Dre', cannons: { yellow: 2 }, computer: 1, initiative: 1, hull: 2, size: 5 });
  const rInt = { ...ship({ label: 'RInt', initiative: 3, hull: 0, size: 1 }), rift: 1 };
  const rCru = { ...ship({ label: 'RCru', cannons: { yellow: 1 }, computer: 1, initiative: 2, hull: 1, size: 3 }), rift: 1 };

  it('matches exact regular odds and skips outcomes', () => {
    const b: Battle = {
      attacker: side([[int, 3], [cru, 2]]),
      defender: side([[int, 2], [cru, 2]]),
    };
    const full = solveBattle(b);
    const fast = solveBattle(b, { oddsOnly: true });
    expect(fast.attackerWin).toBe(full.attackerWin);
    expect(fast.defenderWin).toBe(full.defenderWin);
    expect(fast.outcomes).toEqual([]);
  });

  it('matches exact Rift odds on both attacker-Rift and defender-Rift axes', () => {
    const attRift: Battle = {
      attacker: side([[rInt, 3], [rCru, 2]]),
      defender: side([[int, 3], [cru, 2], [dre, 1]]),
    };
    const defRift: Battle = { attacker: attRift.defender, defender: attRift.attacker };
    for (const b of [attRift, defRift]) {
      const full = solveBattle(b);
      const fast = solveBattle(b, { oddsOnly: true });
      expect(fast.attackerWin).toBe(full.attackerWin);
      expect(fast.defenderWin).toBe(full.defenderWin);
      expect(fast.outcomes).toEqual([]);
      expect(full.outcomes.reduce((s, o) => s + o.probability, 0)).toBeCloseTo(1, 12);
    }
  });

  it('matches hybrid MC Rao-Blackwellized odds identically for regular and Rift battles', () => {
    const reg: Battle = {
      attacker: side([[int, 4], [cru, 2], [dre, 1]]),
      defender: side([[int, 3], [cru, 2], [dre, 1]]),
    };
    const riftB: Battle = {
      attacker: side([[rInt, 4], [rCru, 2], [dre, 1]]),
      defender: side([[int, 3], [cru, 2], [dre, 1]]),
    };
    for (const b of [reg, riftB]) {
      const full = solveBattle(b, { stateLimit: 100, allowApproximate: true, mcSamples: 1000, mcSeed: 77 });
      const fast = solveBattle(b, { stateLimit: 100, allowApproximate: true, mcSamples: 1000, mcSeed: 77, oddsOnly: true });
      expect(fast.attackerWin).toBe(full.attackerWin);
      expect(fast.defenderWin).toBe(full.defenderWin);
      expect(fast.outcomes).toEqual([]);
    }

    // Exercise Rift first-activation stratification (Rift opener with highest initiative)
    const fastRift = { ...ship({ label: 'FRInt', initiative: 5, hull: 0, size: 1 }), rift: 1 };
    const riftFirst: Battle = {
      attacker: side([[fastRift, 3], [cru, 2]]),
      defender: side([[int, 3], [cru, 2]]),
    };
    const rfExact = solveBattle(riftFirst);
    const rfApprox = solveBattle(riftFirst, { stateLimit: 50, allowApproximate: true, mcSamples: 2000, mcSeed: 99 });
    const rfOdds = solveBattle(riftFirst, { stateLimit: 50, allowApproximate: true, mcSamples: 2000, mcSeed: 99, oddsOnly: true });
    expect(Math.abs(rfApprox.attackerWin - rfExact.attackerWin)).toBeLessThan(0.015);
    expect(rfOdds.attackerWin).toBe(rfApprox.attackerWin);
    expect(rfOdds.defenderWin).toBe(rfApprox.defenderWin);
    expect(rfOdds.outcomes).toEqual([]);
  });
});
