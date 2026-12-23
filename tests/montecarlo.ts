// Test-only Monte Carlo simulator. Deliberately simple and independent of the solver.
// Valid only for battles where hit assignment is forced (one target ship, or identical
// one-hit ships): it assigns each hit to the most damaged ship it can hit.
import { DIE_COLOURS, DIE_DAMAGE, type Battle, type CombatProfile } from '../src/combat/types';

interface Ship {
  side: 0 | 1;
  p: CombatProfile;
  dmg: number;
  alive: boolean;
  group: number;
}

export function simulate(battle: Battle, trials: number, rng = mulberry32(12345)): number {
  let wins = 0;
  for (let t = 0; t < trials; t++) if (runOnce(battle, rng)) wins++;
  return wins / trials;
}

function runOnce(battle: Battle, rng: () => number): boolean {
  const ships: Ship[] = [];
  const groups: { side: 0 | 1; p: CombatProfile }[] = [];
  [battle.attacker, battle.defender].forEach((side, s) =>
    side.groups.forEach((g) => {
      const gi = groups.length;
      groups.push({ side: s as 0 | 1, p: g.profile });
      for (let i = 0; i < g.count; i++) ships.push({ side: s as 0 | 1, p: g.profile, dmg: 0, alive: true, group: gi });
    }),
  );
  // Initiative descending; ties: defender first; otherwise listed order.
  const order = groups
    .map((g, i) => ({ ...g, i }))
    .sort((a, b) => b.p.initiative - a.p.initiative || b.side - a.side || a.i - b.i);
  const alive = (s: 0 | 1) => ships.some((x) => x.side === s && x.alive);

  const fire = (g: number, kind: 'cannons' | 'missiles') => {
    const shooters = ships.filter((x) => x.group === g && x.alive);
    if (shooters.length === 0) return;
    const prof = groups[g].p;
    const enemySide = groups[g].side === 0 ? 1 : 0;
    for (const colour of DIE_COLOURS) {
      const n = shooters.length * prof[kind][colour];
      for (let d = 0; d < n; d++) {
        const face = 1 + Math.floor(rng() * 6);
        if (face === 1) continue;
        const targets = ships.filter(
          (x) => x.side === enemySide && x.alive && (face === 6 || face + prof.computer - x.p.shield >= 6),
        );
        if (targets.length === 0) continue;
        targets.sort((a, b) => b.dmg - a.dmg);
        const t = targets[0];
        t.dmg += DIE_DAMAGE[colour];
        if (t.dmg > t.p.hull) t.alive = false;
      }
    }
  };

  for (const g of order) {
    if (!alive(0) || !alive(1)) break;
    fire(g.i, 'missiles');
  }
  const hasCannon = (x: Ship) => DIE_COLOURS.some((c) => x.p.cannons[c] > 0);
  for (let round = 0; round < 10000; round++) {
    if (!alive(0)) return false;
    if (!alive(1)) return true;
    if (!ships.some((x) => x.alive && hasCannon(x))) return false; // stalemate
    for (const g of order) {
      if (!alive(0) || !alive(1)) break;
      fire(g.i, 'cannons');
    }
    for (const x of ships) if (x.alive) x.dmg = Math.max(0, x.dmg - (x.p.repair ?? 0));
  }
  return alive(0) && !alive(1);
}

export function mulberry32(seed: number): () => number {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
