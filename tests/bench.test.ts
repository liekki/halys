import { describe, it } from 'vitest';
import { solveBattle } from '../src/combat/solver';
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
