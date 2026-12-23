// Battles solved with a limit on damaged ships, and the steps that use them.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { exactIsSlow, focusedSize, solveBattle, solveFocused } from '../src/combat/solver';
import { buildFlatGroup, HitEngine, SideCodec } from '../src/combat/state';
import { solveInSteps } from '../src/combat/steps';
import { TooLargeError, type Battle, type BattleResult, type CombatProfile, type DiceCounts, type Side } from '../src/combat/types';
import { ship } from './testkit';

type Kind = 'plain' | 'shields' | 'missiles' | 'splitter' | 'lyra' | 'neutral';

/** Random battles, the same every time, with between `min` and `max` states without a limit. */
function randomBattles(kind: Kind, seed: number, n: number, min = 5_000, max = 250_000): Battle[] {
  let a = seed;
  const random = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (lo: number, hi: number) => lo + Math.floor(random() * (hi - lo + 1));
  const dice = (count: number) => {
    const d: Partial<DiceCounts> = {};
    for (let i = 0; i < count; i++) {
      const c = (['yellow', 'yellow', 'orange', 'orange', 'blue', 'red'] as const)[int(0, 5)];
      d[c] = (d[c] ?? 0) + 1;
    }
    return d;
  };
  const group = (size: number, maxCount: number, hull: [number, number], maxDice: number) => ({
    count: int(0, maxCount),
    profile: ship({
      size, hull: int(...hull), shield: kind === 'shields' ? int(0, 2) : 0, computer: int(0, 3), initiative: int(1, 5),
      cannons: dice(int(1, maxDice)), missiles: kind === 'missiles' && int(0, 1) ? dice(int(1, 2)) : {},
    }),
  });
  const player = (): Side => ({
    isNeutral: false,
    groups: [group(2, 4, [0, 2], 1), group(4, 3, [1, 4], 2), group(5, 2, [2, 6], 3)].filter((g) => g.count > 0),
    antimatterSplitter: kind === 'splitter' && random() < 0.7,
    rerolls: kind === 'lyra' ? int(0, 1) : 0,
  });
  const neutral = (): Side => ({
    isNeutral: true,
    groups: [
      { count: int(2, 4), profile: ship({ size: 2, hull: int(1, 2), computer: 1, initiative: 2, cannons: int(0, 1) ? { yellow: 2 } : { orange: 1 } }) },
      { count: int(0, 1), profile: ship({ size: 6, hull: 7, computer: 2, cannons: { yellow: 4 } }) },
    ].filter((g) => g.count > 0),
  });
  const out: Battle[] = [];
  while (out.length < n) {
    const b: Battle = { attacker: player(), defender: kind === 'neutral' ? neutral() : player() };
    if (!b.attacker.groups.length || !b.defender.groups.length) continue;
    const { states } = focusedSize(b, 99);
    if (states >= min && states <= max && !focusedSize(b, 1).complete) out.push(b);
  }
  return out;
}

const KINDS: Kind[] = ['plain', 'shields', 'missiles', 'splitter', 'lyra', 'neutral'];
const median = (xs: number[]) => xs.sort((a, b) => a - b)[Math.floor(xs.length / 2)];

function expectSurvivorsToMatch(r: BattleResult) {
  const sum = (winner: string) => r.outcomes.filter((o) => o.winner === winner).reduce((t, o) => t + o.probability, 0);
  expect(sum('attacker')).toBeCloseTo(r.attackerWin, 9);
  expect(sum('defender')).toBeCloseTo(r.defenderWin, 9);
}

const cruiser = (extra: Partial<CombatProfile> = {}) => ({ ...ship({ label: 'C', size: 4, hull: 4, computer: 1, initiative: 2, cannons: { yellow: 1, orange: 1 } }), ...extra });
const side = (...groups: [CombatProfile, number][]): Side => ({ isNeutral: false, groups: groups.map(([profile, count]) => ({ profile, count })) });
const cruisers = (n: number): Battle => ({ attacker: side([cruiser({ initiative: 3 }), n]), defender: side([cruiser(), n]) });

describe('solving with a limit on damaged ships', () => {
  it.each(KINDS)('is close to exact: %s', (kind) => {
    const off1: number[] = [], off2: number[] = [];
    for (const b of randomBattles(kind, 20261224, 16)) {
      const exact = solveBattle(b, { oddsOnly: true }).attackerWin;
      off1.push(Math.abs(solveFocused(b, 1, { oddsOnly: true }).attackerWin - exact));
      off2.push(Math.abs(solveFocused(b, 2, { oddsOnly: true }).attackerWin - exact));
    }
    expect(Math.max(...off1)).toBeLessThan(0.08);
    expect(Math.max(...off2)).toBeLessThan(0.01);
    expect(median(off1)).toBeLessThan(0.001);
    expect(median(off2)).toBeLessThan(0.0001);
  }, 30_000);

  it.each(KINDS)('never helps the side it limits: %s', (kind) => {
    for (const b of randomBattles(kind, 7, 8)) {
      const odds = (onlySide?: 'attacker' | 'defender') =>
        (onlySide ? solveFocused(b, 1, { oddsOnly: true, onlySide }) : solveBattle(b, { oddsOnly: true })).attackerWin;
      expect(odds('attacker')).toBeLessThanOrEqual(odds() + 1e-9);
      expect(odds('defender')).toBeGreaterThanOrEqual(odds() - 1e-9);
    }
  }, 30_000);

  it.each(KINDS)('gives survivors that match the odds: %s', (kind) => {
    for (const b of randomBattles(kind, 11, 4)) for (const k of [1, 2] as const) expectSurvivorsToMatch(solveFocused(b, k));
  }, 30_000);

  it('is exact, and says so, when the limit leaves nothing out', () => {
    const b = cruisers(2);
    const exact = solveBattle(b), focused = solveFocused(b, 2);
    expect(focused.approximate).toBeUndefined();
    expect(focused.attackerWin).toBeCloseTo(exact.attackerWin, 12);
    expect(focused.outcomes.length).toBe(exact.outcomes.length);
    focused.outcomes.forEach((o, i) => expect(o.probability).toBeCloseTo(exact.outcomes[i].probability, 12));
    expect(solveFocused(b, 1).approximate).toEqual({ method: 'focused', maxDamaged: 1 });
  });

  it('leaves fleets shot at by neutral ships unlimited', () => {
    const ancients: Side = { ...side([ship({ size: 2, hull: 1, computer: 1, initiative: 2, cannons: { yellow: 2 } }), 1]), isNeutral: true };
    expect(focusedSize({ attacker: side([cruiser(), 4]), defender: ancients }, 1).complete).toBe(true);
    expect(focusedSize({ attacker: ancients, defender: side([cruiser(), 4]) }, 1).complete).toBe(true);
  });

  it('counts the states it will need, over all firing orders', () => {
    const b = cruisers(3);
    expect(solveFocused(b, 1).states).toBeLessThanOrEqual(focusedSize(b, 1).states);
    expect(() => solveFocused(b, 1, { stateLimit: focusedSize(b, 1).states - 1 })).toThrow(TooLargeError);
    const two = (label: string, initiative: number) => [cruiser({ label, initiative }), 2] as [CombatProfile, number];
    const states = (initiative: number) => focusedSize({ attacker: side(two('A', 4), two('B', initiative)), defender: side([cruiser(), 2]) }, 1).states;
    expect(states(4)).toBe(2 * states(3)); // tied groups may fire either way round
  });

  it('lets one roll damage two ships on the way to destroying both', () => {
    const damages = [1, 4];
    const group = (limit: number) => buildFlatGroup(1, 0, ship({ hull: 4 }), 2, damages, 0, limit);
    const codec = new SideCodec([group(1)]);
    const engine = new HitEngine(codec, false, false, new SideCodec([group(Infinity)]));
    const hit = (damage: number) => ({ damage, maxShield: 0, key: damage });
    expect([...engine.resolveHitCounts(codec.fresh, [hit(4), hit(1)], Int32Array.of(2, 2))]).toEqual([0]);
  });
});

describe('the steps to good odds', () => {
  afterEach(() => vi.unstubAllGlobals());
  const b = cruisers(4);
  const run = (opts: Parameters<typeof solveInSteps>[1], battle = b) => {
    const estimates: BattleResult[] = [];
    const result = solveInSteps(battle, { mcSamples: 1000, mcSeed: 1, onEstimate: (r) => estimates.push(r), ...opts });
    return { result, estimates: estimates.map((r) => r.approximate), all: estimates };
  };
  const close = { method: 'focused', maxDamaged: 1 }, closer = { method: 'focused', maxDamaged: 2 };

  it('stops at exact odds', () => {
    const { result, estimates } = run({});
    expect(result.approximate).toBeUndefined();
    expect(estimates).toEqual([]);
    expect(result.attackerWin).toBe(solveBattle(b).attackerWin);
  });

  it('gives close odds first, then closer ones', () => {
    const { result, estimates, all } = run({ stateLimit: 100 });
    expect(estimates).toEqual([close]);
    expect(result.approximate).toEqual(closer);
    expect(result.order).toBeDefined();
    all.concat(result).forEach(expectSurvivorsToMatch);
  });

  it('stays at close odds when the closer ones are too big, or not asked for', () => {
    const tooBig = run({ stateLimit: 100, focusLimit: focusedSize(b, 2).states - 1 });
    expect(tooBig.result.approximate).toEqual(close);
    expect(tooBig.estimates).toEqual([]);
    expect(run({ stateLimit: 100, onEstimate: undefined }).result.approximate).toEqual(close);
  });

  it('stays at close odds when there is no memory for the closer ones', () => {
    const onEstimate = vi.fn(() => {
      vi.stubGlobal('Float64Array', class { constructor() { throw new RangeError('Array buffer allocation failed'); } });
    });
    const result = solveInSteps(b, { stateLimit: 100, onEstimate });
    expect(onEstimate).toHaveBeenCalledOnce();
    expect(result.approximate).toEqual(close);
  });

  it('tries an exact solve that takes long only when the closer odds are too big', () => {
    // Only missiles do odd damage, so an exact solve can't use its tables: it looks up states until there are too many.
    const armed = (initiative: number) => cruiser({ initiative, cannons: ship({ cannons: { orange: 1 } }).cannons, missiles: ship({ missiles: { yellow: 1 } }).missiles });
    const big: Battle = { attacker: side([armed(4), 4], [armed(3), 2]), defender: side([armed(2), 4], [armed(1), 2]) };
    expect(exactIsSlow(big)).toBe(true);
    expect(exactIsSlow(b)).toBe(false);
    const go = (opts: Parameters<typeof solveInSteps>[1]) => {
      const onProgress = vi.fn();
      return { ...run({ stateLimit: 30_000, oddsOnly: true, onProgress, ...opts }, big), reports: onProgress.mock.calls.length };
    };
    const fits = go({});
    expect(fits.estimates).toEqual([close]);
    expect(fits.result.approximate).toEqual(closer);
    const focusLimit = focusedSize(big, 2).states - 1;
    const tooBig = go({ focusLimit });
    expect(tooBig.estimates).toEqual([close]);
    expect(tooBig.result.approximate).toEqual(close);
    // The exact solve reports its progress before it runs into the limit, on top of what the close odds report.
    expect(tooBig.reports).toBeGreaterThan(go({ focusLimit, onEstimate: undefined }).reports);
  });

  it('samples only what is too big for close odds', () => {
    const { result, estimates } = run({ stateLimit: 100, focusLimit: focusedSize(b, 1).states - 1 });
    expect(result.approximate?.method).toBe('sampled');
    expect(estimates).toEqual([]);
  });

  it.each([['Rift', { rift: 1 }], ['repair', { repair: 1 }]])('samples big battles with %s', (_, extra) => {
    const battle = { ...b, attacker: side([cruiser(extra), 4]) };
    const { result, estimates } = run({ stateLimit: 100 }, battle);
    expect(result.approximate?.method).toBe('sampled');
    expect(estimates).toEqual([]);
  });
});
