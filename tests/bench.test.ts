import { describe, it } from 'vitest';
import { solveBattle, solveFocused } from '../src/combat/solver';
import { ship } from './testkit';
const S = (groups: any[], extra = {}) => ({ groups: groups.map(([profile, count]: any) => ({ profile, count })), isNeutral: false, ...extra });
const interceptor = ship({ label: 'Int', cannons: { yellow: 1 }, initiative: 3, hull: 0, size: 2 });
const cruiser = ship({ label: 'Cru', cannons: { yellow: 1 }, computer: 1, initiative: 2, hull: 1, size: 4 });
const dread = ship({ label: 'Dre', cannons: { yellow: 2 }, computer: 1, initiative: 1, hull: 2, size: 5 });
const ancient = ship({ label: 'Anc', cannons: { yellow: 2 }, computer: 1, initiative: 2, hull: 1, size: 2 });
// Opt-in: BENCH=1 npx vitest run tests/bench.test.ts --silent=false
const t = (name: string, b: any) => describe.skipIf(!(globalThis as any).process?.env?.BENCH)('bench', () => it(name, () => { const t0 = performance.now(); const r = solveBattle(b); console.log(name, r.attackerWin.toFixed(6), 'states', r.states, Math.round(performance.now() - t0) + 'ms', r.outcomes.slice(0, 3).map(o => o.winner + o.survivors + ':' + o.probability.toFixed(4)).join(' ')); }, 600000));
t('8 int vs 3 ancients', { attacker: S([[interceptor, 8]]), defender: S([[ancient, 3]], { isNeutral: true }) });
t('2 cru vs 2 ancients', { attacker: S([[cruiser, 2]]), defender: S([[ancient, 2]], { isNeutral: true }) });
t('mixed 4i2c1d vs 3i2c1d', { attacker: S([[interceptor, 4], [cruiser, 2], [dread, 1]]), defender: S([[interceptor, 3], [cruiser, 2], [dread, 1]]) });
t('big 6i4c2d vs 6i4c2d', { attacker: S([[interceptor, 6], [cruiser, 4], [dread, 2]]), defender: S([[interceptor, 6], [cruiser, 4], [dread, 2]]) });
// Too big to solve exactly: see docs/specs/2026-12-24-focus-fire-design.md.
const fleet = (hulls: number[], counts: number[], initiative: number) => S([
  [ship({ label: 'I', cannons: { yellow: 1 }, computer: 1, initiative: initiative + 3, hull: hulls[0], size: 2 }), counts[0]],
  [ship({ label: 'C', cannons: { yellow: 1, orange: 1 }, computer: 1, initiative: initiative + 2, hull: hulls[1], size: 4 }), counts[1]],
  [ship({ label: 'D', cannons: { orange: 2 }, computer: 2, initiative: initiative + 1, hull: hulls[2], size: 5 }), counts[2]],
]);
const f = (name: string, b: any, k: 1 | 2) => describe.skipIf(!(globalThis as any).process?.env?.BENCH)('bench', () => it(name, () => { const t0 = performance.now(); const r = solveFocused(b, k); console.log(name, r.attackerWin.toFixed(6), 'states', r.states, Math.round(performance.now() - t0) + 'ms'); }, 600000));
const cd = { attacker: fleet([1, 4, 6], [0, 4, 2], 0.5), defender: fleet([1, 4, 6], [0, 4, 2], 0) };
const icd = { attacker: fleet([1, 2, 4], [4, 3, 2], 0.5), defender: fleet([1, 2, 4], [4, 3, 2], 0) };
f('focus 1: 4c2d vs 4c2d', cd, 1);
f('focus 2: 4c2d vs 4c2d', cd, 2);
f('focus 1: 4i3c2d vs 4i3c2d', icd, 1);
