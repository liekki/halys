// Slow, independent odds for small battles, rerolls included: single dice with six faces each, every order of rerolls,
// and round after round until nothing changes. Shares only the assignment of hits and Rift self-damage with the solvers.
import { enumerateAssignments, keyOf, type GroupDamage, type Hit } from '../src/combat/assign';
import { selfDamageOptions } from '../src/combat/rift';
import { DIE_COLOURS, DIE_DAMAGE, type ActivationOrder, type Battle } from '../src/combat/types';

type Fleets = [GroupDamage[], GroupDamage[]];
interface Face {
  hits: Hit[];
  self: number;
}
/** [attacker wins, defender wins] */
type Odds = [number, number];

const ATTACKER = 0;
const DEFENDER = 1;
const DRAW = 2;
const EVERY_SHIP = 1e6;
const RIFT_DIE: Face[] = [1, 2, 3, 4, 5, 6].map((face) => ({
  hits: face >= 4 ? [{ damage: face - 3, maxShield: EVERY_SHIP }] : [],
  self: face === 1 || face === 6 ? 1 : 0,
}));

/** Null when the battle has too many dice or positions, or never settles. For players only: neutral ships aim by a rule. */
export function bruteOdds(battle: Battle, order: ActivationOrder, { maxStates = 3000, maxDice = 4, maxSweeps = 3000 } = {}): Odds | null {
  const sides = [battle.attacker, battle.defender];
  const ships = sides.map((s) => s.groups.map(({ profile: { hull, shield, size } }) => ({ hull, shield, size })));
  const withRift = sides.map((s) => s.groups.map((g) => (g.profile.rift ?? 0) > 0));
  const turns = [...order.missiles.map((x) => ({ ...x, kind: 'missiles' as const })), ...order.cannons.map((x) => ({ ...x, kind: 'cannons' as const }))];

  // Positions 0 to 2 are the endings.
  const ids = new Map<string, number>();
  const states: { fleets: Fleets; turn: number; rerolls: [number, number] }[] = new Array(3);
  const odds: Odds[] = [[1, 0], [0, 1], [0, 0]];
  const arrive = (fleets: Fleets, from: number, rerolls: [number, number]): number => {
    const [a, d] = fleets.map((f) => f.some((g) => g.length > 0));
    if (!a) return d ? DEFENDER : DRAW;
    if (!d) return ATTACKER;
    const next = (t: number) => {
      while (t < turns.length && fleets[turns[t].side][turns[t].index].length === 0) t++;
      return t;
    };
    let turn = next(from);
    if (turn === turns.length) {
      turn = next(order.missiles.length);
      if (turn === turns.length) return DEFENDER;
      fleets = fleets.map((f, s) => f.map((g, i) => g.map((x) => Math.max(0, x - (sides[s].groups[i].profile.repair ?? 0))))) as Fleets;
    }
    const key = turn + '#' + fleets.map(keyOf).join('|') + '#' + rerolls;
    let id = ids.get(key);
    if (id === undefined) {
      id = states.length;
      ids.set(key, id);
      states.push({ fleets, turn, rerolls });
      odds.push([0, 1]); // a battle without end is the defender's
    }
    return id;
  };

  const start = arrive(
    sides.map((s) => s.groups.map((g) => new Array<number>(g.count).fill(0))) as Fleets,
    0,
    [battle.attacker.rerolls ?? 0, battle.defender.rerolls ?? 0],
  );
  /** For every position: leads[rerolls used][how the dice fell, as a base 6 number] = positions to choose from. */
  const plays: { shooter: 0 | 1; dice: number; leads: number[][][] }[] = new Array(3);
  for (let id = 3; id < states.length; id++) {
    if (states.length > maxStates) return null;
    const { fleets, turn, rerolls } = states[id];
    const { side, index, kind } = turns[turn];
    const foe = (1 - side) as 0 | 1;
    const { profile } = sides[side].groups[index];
    const alive = fleets[side][index].length;
    const dice: Face[][] = [];
    for (const colour of DIE_COLOURS) {
      const split = colour === 'red' && sides[side].antimatterSplitter;
      const die = [1, 2, 3, 4, 5, 6].map((face) => ({
        self: 0,
        hits: Array.from({ length: face === 1 ? 0 : split ? 4 : 1 }, () => ({
          damage: split ? 1 : DIE_DAMAGE[colour],
          maxShield: face === 6 ? EVERY_SHIP : face + profile.computer - 6,
        })),
      }));
      for (let i = 0; i < alive * profile[kind][colour]; i++) dice.push(die);
    }
    if (kind === 'cannons') for (let i = 0; i < alive * (profile.rift ?? 0); i++) dice.push(RIFT_DIE);
    if (dice.length > maxDice) return null;

    const assigned = new Map<string, GroupDamage[][]>();
    const leads: number[][][] = [];
    for (let used = 0; used <= rerolls[side]; used++) {
      const left: [number, number] = [...rerolls];
      left[side] -= used;
      leads.push(
        Array.from({ length: 6 ** dice.length }, (_, fell) => {
          const faces = dice.map((d, i) => d[Math.floor(fell / 6 ** i) % 6]);
          const hits = faces.flatMap((f) => f.hits).filter((h) => ships[foe].some((t, g) => fleets[foe][g].length > 0 && t.shield <= h.maxShield));
          const key = hits.map((h) => h.damage + ':' + h.maxShield).sort().join();
          let foes = assigned.get(key);
          if (!foes) assigned.set(key, (foes = enumerateAssignments(ships[foe], fleets[foe], hits)));
          const to = new Set<number>();
          for (const own of selfDamageOptions(ships[side], withRift[side], fleets[side], faces.reduce((n, f) => n + f.self, 0)))
            for (const enemy of foes) to.add(arrive(side === 0 ? [own, enemy] : [enemy, own], turn + 1, left));
          return [...to];
        }),
      );
    }
    plays[id] = { shooter: side, dice: dice.length, leads };
  }

  for (let sweep = 0; sweep < maxSweeps; sweep++) {
    let moved = 0;
    for (let id = states.length - 1; id >= 3; id--) {
      const { shooter, dice, leads } = plays[id];
      const better = (x: Odds, y: Odds) => {
        const mine = x[shooter] - y[shooter];
        return mine > 1e-13 || (mine >= -1e-13 && x[1 - shooter] < y[1 - shooter] - 1e-13);
      };
      const best = (options: Odds[]) => options.reduce((x, y) => (better(y, x) ? y : x));
      let values: Odds[] = [];
      for (let used = leads.length - 1; used >= 0; used--) {
        const after = values;
        values = leads[used].map((to) => best(to.map((t) => odds[t])));
        if (used === leads.length - 1) continue;
        for (let die = 0; die < dice; die++) {
          const unit = 6 ** die;
          values = values.map((keep, fell) => {
            const others = fell - (Math.floor(fell / unit) % 6) * unit;
            const again: Odds = [0, 0];
            for (let face = 0; face < 6; face++) for (const w of [0, 1]) again[w] += after[others + face * unit][w] / 6;
            return best([keep, again]);
          });
        }
      }
      const now: Odds = [0, 1].map((w) => values.reduce((sum, v) => sum + v[w], 0) / values.length) as Odds;
      moved = Math.max(moved, Math.abs(now[0] - odds[id][0]), Math.abs(now[1] - odds[id][1]));
      odds[id] = now;
    }
    if (moved < 1e-14) return odds[start];
  }
  return null;
}
