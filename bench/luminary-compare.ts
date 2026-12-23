// Head-to-head benchmark: our exact solver vs Luminary's exact minimax solver
// (resources/reference/luminary, MIT). Both sides target optimally; Luminary runs with no
// time budget and raised caps so it never falls back to heuristics or Monte Carlo.
//
// Setup (the clone is gitignored):
//   git clone --depth 1 https://github.com/fivethirty/luminary.git resources/reference/luminary
// Run: npx vitest run --config bench/vitest.config.ts
import { afterAll, describe, it } from 'vitest';
import { solveBattle } from '../src/combat/solver';
import type { CombatProfile, DiceCounts, DieColour } from '../src/combat/types';
import { ship } from '../tests/testkit';
import { BattleModel } from 'src/engine/battle-state';
import { WinProbabilitySolver } from 'src/engine/win-probability-solver';
import { Ship, ShipType, type ShipConfig, type WeaponType } from 'src/engine/ship';

type Grp = { profile: CombatProfile; count: number; type: ShipType };
type Scenario = { name: string; attacker: Grp[]; defender: Grp[]; neutralDefender?: boolean };

const WEAPON: Record<DieColour, WeaponType> = { yellow: 'ion', orange: 'plasma', blue: 'soliton', red: 'antimatter' };
const weapons = (d: DiceCounts) =>
  Object.fromEntries(Object.entries(d).filter(([, n]) => n > 0).map(([c, n]) => [WEAPON[c as DieColour], n]));
const toConfig = (p: CombatProfile): ShipConfig => ({
  hull: p.hull, computers: p.computer, shields: p.shield, initiative: p.initiative,
  cannons: weapons(p.cannons), missiles: weapons(p.missiles), rift: p.rift ?? 0, heal: p.repair ?? 0,
});
const toShips = (gs: Grp[]) => gs.flatMap((g) => Array.from({ length: g.count }, () => new Ship(g.type, toConfig(g.profile))));

const I = ShipType.Interceptor, C = ShipType.Cruiser, D = ShipType.Dreadnought;
// Distinct initiatives within a side, so neither engine's tie-ordering convention matters.
const int = ship({ label: 'Int', cannons: { yellow: 1 }, initiative: 3, size: 2 });
const cru = ship({ label: 'Cru', cannons: { yellow: 1 }, initiative: 2, hull: 1, size: 4 });
const dre = ship({ label: 'Dre', cannons: { orange: 1 }, initiative: 1, hull: 2, size: 5 });
const cruC = ship({ label: 'Cru+', cannons: { yellow: 1 }, computer: 1, initiative: 2, hull: 1, size: 4 });
const dreC = ship({ label: 'Dre+', cannons: { yellow: 2 }, computer: 1, initiative: 1, hull: 2, size: 5 });
const missileCru = ship({ label: 'MCru', cannons: { yellow: 1 }, missiles: { orange: 2 }, computer: 2, initiative: 2, hull: 1, size: 4 });
const shieldInt = ship({ label: 'SInt', cannons: { orange: 1 }, shield: 1, initiative: 4, size: 2 });
const ancient = ship({ label: 'Anc', cannons: { yellow: 2 }, computer: 1, initiative: 2, hull: 1, size: 2 });
// Rift weapons: one Rift die per ship, fired with the cannons; ignores computers and shields.
const withRift = (p: CombatProfile, rift: number): CombatProfile => ({ ...p, rift });
const riftCru = withRift(ship({ label: 'RCru', initiative: 2, hull: 1, size: 4 }), 1);
const riftInt = withRift(ship({ label: 'RInt', initiative: 3, size: 2 }), 1);
const riftDre = withRift(ship({ label: 'RDre', cannons: { yellow: 2 }, initiative: 1, hull: 2, size: 5 }), 1);

// Morph Shield: 1 shield, 1 initiative and 1 repair.
const morph = (p: CombatProfile): CombatProfile => ({ ...p, shield: p.shield + 1, initiative: p.initiative + 1, repair: 1 });
const cru3 = ship({ label: 'Cru3', cannons: { orange: 1 }, computer: 1, initiative: 2, hull: 3, size: 4 });
const dre5 = ship({ label: 'Dre5', cannons: { yellow: 2 }, computer: 1, initiative: 0, hull: 5, size: 5 });

const g = (profile: CombatProfile, count: number, type: ShipType): Grp => ({ profile, count, type });
const mirror = (name: string, gs: Grp[]): Scenario => ({ name, attacker: gs, defender: gs });

const scenarios: Scenario[] = [
  mirror('1 int mirror', [g(int, 1, I)]),
  mirror('int + cru mirror', [g(int, 1, I), g(cru, 1, C)]),
  mirror('3 int + 1 cru mirror', [g(int, 3, I), g(cru, 1, C)]),
  mirror('10 int mirror', [g(int, 10, I)]),
  { name: 'missile cru vs 3 int', attacker: [g(missileCru, 1, C)], defender: [g(int, 3, I)] },
  { name: '4 shield int vs 2 cru + 1 dre', attacker: [g(shieldInt, 4, I)], defender: [g(cru, 2, C), g(dre, 1, D)] },
  { name: '8 int vs 3 ancients (NPC)', attacker: [g(int, 8, I)], defender: [g(ancient, 3, ShipType.Ancient)], neutralDefender: true },
  { name: '4i2c1d vs 3i2c1d', attacker: [g(int, 4, I), g(cruC, 2, C), g(dreC, 1, D)], defender: [g(int, 3, I), g(cruC, 2, C), g(dreC, 1, D)] },
  mirror('8 int + 4 cru mirror', [g(int, 8, I), g(cru, 4, C)]),
  mirror('8i4c2d mirror', [g(int, 8, I), g(cru, 4, C), g(dre, 2, D)]),
  // Rift weapons (self-damage, possible draws).
  // Smallest known disagreement: a Rift ship fighting alongside a regular-cannon ship.
  { name: '1 int + 1 rift cru vs 1 cru', attacker: [g(int, 1, I), g(riftCru, 1, C)], defender: [g(cruC, 1, C)] },
  { name: 'rift cru vs 3 int', attacker: [g(riftCru, 1, C)], defender: [g(int, 3, I)] },
  mirror('2 rift cru mirror', [g(riftCru, 2, C)]),
  { name: 'rift+ion dre vs 2 cru', attacker: [g(riftDre, 1, D)], defender: [g(cruC, 2, C)] },
  { name: '4 rift int vs 2 ancients (NPC)', attacker: [g(riftInt, 4, I)], defender: [g(ancient, 2, ShipType.Ancient)], neutralDefender: true },
  // Repair (Morph Shield).
  { name: 'repair: 1 cru vs 1 cru', attacker: [g(morph(cru3), 1, C)], defender: [g(cru3, 1, C)] },
  { name: 'repair: 2 cru vs 2 ancients (NPC)', attacker: [g(morph(cruC), 2, C)], defender: [g(ancient, 2, ShipType.Ancient)], neutralDefender: true },
  { name: 'repair: 2 cru + 1 dre vs 2 cru + 1 dre', attacker: [g(cru3, 2, C), g(dre5, 1, D)], defender: [g(morph(cru3), 2, C), g(dreC, 1, D)] },
  { name: 'repair: 2 int + missile cru vs 2 dre', attacker: [g(int, 2, I), g(morph(missileCru), 1, C)], defender: [g(dre5, 2, D)] },
  { name: 'repair: both sides', attacker: [g(morph(cru3), 2, C)], defender: [g(morph(dre5), 1, D), g(int, 1, I)] },
  { name: 'repair: rift cru vs 1 cru', attacker: [g(morph(withRift(cru3, 1)), 1, C)], defender: [g(cru3, 1, C)] },
  { name: '3 int + 2 rift cru vs 2 cru + 1 dre', attacker: [g(int, 3, I), g(riftCru, 2, C)], defender: [g(cruC, 2, C), g(dreC, 1, D)] },
];

function ours(s: Scenario) {
  const side = (gs: Grp[], isNeutral = false) => ({ groups: gs.map(({ profile, count }) => ({ profile, count })), isNeutral });
  const r = solveBattle({ attacker: side(s.attacker), defender: side(s.defender, s.neutralDefender) });
  return { p: r.attackerWin, states: r.states };
}

function theirs(s: Scenario) {
  const model = new BattleModel(toShips(s.attacker), toShips(s.defender), false, false);
  const solver = new WinProbabilitySolver(model, {
    perspective: 'A',
    assignments: 'minimax',
    caps: { maxStates: 50_000_000, maxOutcomesPerSlot: 50_000_000, maxSweeps: 100_000, convergence: 1e-12, maxMillis: Infinity },
  });
  const r = solver.solve();
  if (!r.ok) throw new Error(r.reason ?? 'luminary solve failed');
  return { p: r.winProbability, states: r.states };
}

// Warm up once, then take the median of up to 3 timed runs (1 run if a solve takes >5 s).
function time<T>(f: () => T) {
  let res = f();
  const ms: number[] = [];
  for (let i = 0; i < 3; i++) {
    const t0 = performance.now();
    res = f();
    ms.push(performance.now() - t0);
    if (ms[0] > 5000) break;
  }
  ms.sort((a, b) => a - b);
  return { res, ms: ms[Math.floor(ms.length / 2)] };
}

// State counts as 484, 67.8K, 10.9M, 1.2B.
const compact = (n: number) =>
  new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 }).format(n);
const fmt = (ms: number) => (ms < 10 ? ms.toFixed(1) : Math.round(ms).toLocaleString('en-US')) + ' ms';
const rows: string[][] = [];
const speedups: number[] = [];

describe('ours vs luminary (exact, optimal targeting)', () => {
  for (const s of scenarios) {
    it(s.name, () => {
      let a: ReturnType<typeof time<ReturnType<typeof ours>>> | undefined, b: typeof a;
      try { a = time(() => ours(s)); } catch { /* shown as "—" */ }
      try { b = time(() => theirs(s)); } catch { /* shown as "—" */ }
      const result =
        // If either engine gave up, its time cell is already "—", which says which one.
        !a || !b ? '—'
        : Math.abs(a.res.p - b.res.p) < 1e-9 ? 'same'
        : `DIFFERENT (${a.res.p.toFixed(4)} vs ${b.res.p.toFixed(4)})`;
      rows.push([
        s.name,
        a ? compact(a.res.states) : '—',
        b ? compact(b.res.states) : '—',
        result,
        a ? fmt(a.ms) : '—',
        b ? fmt(b.ms) : '—',
        a && b ? Math.round(b.ms / a.ms) + 'x faster' : '—',
      ]);
      if (a && b) speedups.push(b.ms / a.ms);
    }, 1_800_000);
  }
  afterAll(() => {
    // Merge the two state counts into one "ours vs Luminary" cell, aligned on "vs".
    const wo = Math.max(...rows.map((r) => r[1].length));
    const wl = Math.max(...rows.map((r) => r[2].length));
    const merged = rows.map(([name, so, sl, ...rest]) => [name, `${so.padStart(wo)} vs ${sl.padEnd(wl)}`, ...rest]);
    const head = ['Scenario', 'States', 'Result', 'Ours', 'Luminary', 'Speedup'];
    const all = [head, ...merged];
    const w = head.map((_, i) => Math.max(...all.map((r) => r[i].length)));
    // Text columns (Scenario, Result) left-aligned, number columns right-aligned.
    const line = (r: string[]) => r.map((c, i) => (i === 0 || i === 2 ? c.padEnd(w[i]) : c.padStart(w[i]))).join('   ');
    const rule = w.map((n) => '─'.repeat(n)).join('   ');
    // Overall speedup: geometric mean over the scenarios both engines solved.
    const geo = Math.exp(speedups.reduce((t, x) => t + Math.log(x), 0) / speedups.length);
    const summary = `Overall: ours is ${Math.round(geo)}x faster (geometric mean of ${speedups.length} scenarios both engines solved).`;
    const note = 'States column: ours vs Luminary.';
    console.log(['', line(head), rule, ...merged.map(line), rule, summary, note, ''].join('\n'));
  });
});
