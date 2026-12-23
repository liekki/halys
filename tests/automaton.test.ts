import { describe, expect, it } from 'vitest';
import { buildAutomaton, type Automaton } from '../src/combat/automaton';
import { solveBattle } from '../src/combat/solver';
import type { Battle, CombatProfile, Side } from '../src/combat/types';
import { NEUTRALS } from '../src/data/neutrals';
import { defaultBattle, playerSide } from '../src/state/battle';
import { toBattle } from '../src/state/toBattle';
import { describeStates } from '../src/ui/automaton/describe';
import { layoutAutomaton } from '../src/ui/automaton/layout';
import { ion, ship } from './testkit';

const side = (groups: [CombatProfile, number][], extra: Partial<Side> = {}): Side => ({
  groups: groups.map(([profile, count]) => ({ profile, count })),
  isNeutral: false,
  ...extra,
});
const neutral = (id: string) => NEUTRALS.find((n) => n.id === id)!.profile;
const rift = (p: CombatProfile, n = 1): CombatProfile => ({ ...p, rift: n });

function build(battle: Battle): Automaton {
  const a = buildAutomaton(battle, solveBattle(battle).order);
  if ('tooLarge' in a) throw new Error('too large: ' + a.tooLarge);
  return a;
}

/** Chances of [attacker wins, defender wins] from the machine alone, each shooter picking its best target per roll. */
function odds({ states }: Automaton): [number, number] {
  const a = states.map((s): number => (s.ending === 'attacker' ? 1 : 0));
  const d = states.map((s): number => (s.ending === 'defender' ? 1 : 0));
  for (let sweep = 0; sweep < 100_000; sweep++) {
    let moved = 0;
    for (let i = states.length - 1; i >= 0; i--) {
      const s = states[i];
      if (s.ending) continue;
      const [mine, theirs] = s.shooter === 0 ? [a, d] : [d, a];
      let na = 0;
      let nd = 0;
      for (const r of s.rolls) {
        let best = r.targets[0];
        for (const t of r.targets)
          if (mine[t] > mine[best] + 1e-13 || (Math.abs(mine[t] - mine[best]) <= 1e-13 && theirs[t] < theirs[best])) best = t;
        na += r.p * a[best];
        nd += r.p * d[best];
      }
      moved = Math.max(moved, Math.abs(na - a[i]), Math.abs(nd - d[i]));
      a[i] = na;
      d[i] = nd;
    }
    if (moved < 1e-14) return [a[0], d[0]];
  }
  throw new Error('did not settle');
}

const int = ship({ label: 'Int', cannons: { yellow: 1 }, initiative: 3, size: 2 });
const cru = ship({ label: 'Cru', cannons: { yellow: 1 }, computer: 1, initiative: 2, hull: 1, size: 4 });
const dre = ship({ label: 'Dre', cannons: { orange: 1 }, initiative: 1, hull: 2, size: 5 });
const shielded = ship({ label: 'Sh', cannons: { yellow: 1 }, shield: 2, computer: 1, initiative: 2, hull: 1, size: 4 });
const start = toBattle(defaultBattle());
if (typeof start === 'string') throw new Error(start);

const duel: Battle = { attacker: side([[ion({ initiative: 1 }), 1]]), defender: side([[ion(), 1]]) };
const CASES: Record<string, Battle> = {
  'one on one': { attacker: side([[cru, 1]]), defender: side([[dre, 1]]) },
  'the default battle': start.battle,
  missiles: {
    attacker: side([[ship({ label: 'M', cannons: { yellow: 1 }, missiles: { orange: 2 }, computer: 1, initiative: 3 }), 2]]),
    defender: side([[cru, 1], [int, 2]]),
  },
  'missiles only, on both sides': {
    attacker: side([[ship({ missiles: { yellow: 2 }, initiative: 2 }), 1]]),
    defender: side([[ship({ missiles: { yellow: 1 }, hull: 1 }), 2]]),
  },
  'mixed shields': { attacker: side([[ship({ cannons: { yellow: 1, orange: 1 }, computer: 2, hull: 1 }), 2]]), defender: side([[shielded, 1], [int, 2]]) },
  'neutrals of two sizes against two sizes': {
    attacker: side([[int, 2], [dre, 1]]),
    defender: side([[neutral('ancient'), 1], [neutral('guardian_adv'), 1]], { isNeutral: true }),
  },
  'Antimatter Splitter': {
    attacker: side([[ship({ cannons: { red: 1 }, computer: 2, hull: 1 }), 1]], { antimatterSplitter: true }),
    defender: side([[int, 3], [cru, 1]]),
  },
  'tied initiatives': {
    attacker: side([[ship({ label: 'X', cannons: { yellow: 2 }, computer: 1 }), 1], [ship({ label: 'Y', cannons: { orange: 1 }, hull: 1, size: 4 }), 1]]),
    defender: side([[ship({ label: 'P', cannons: { yellow: 1 } }), 1], [ship({ label: 'Q', cannons: { orange: 1 }, computer: 2, hull: 2, size: 5 }), 1]]),
  },
  'a stalemate': { attacker: side([[ship({ missiles: { yellow: 1 } }), 1]]), defender: side([[ship({}), 1]]) },
  'an unarmed fleet': { attacker: side([[int, 1]]), defender: side([[ship({ hull: 2 }), 2]]) },
  'Rift attacker': { attacker: side([[rift(ship({ initiative: 3 })), 2], [cru, 1]]), defender: side([[int, 1], [cru, 1]]) },
  'Rift defender': { attacker: side([[int, 1], [cru, 1]]), defender: side([[rift(ship({ hull: 1, initiative: 2, cannons: { yellow: 1 } })), 2]]) },
  'Rift on both sides': { attacker: side([[rift(ship({ initiative: 3 })), 1]]), defender: side([[rift(ship({ hull: 1 }), 2), 1]]) },
};

describe('the fight as a state machine', () => {
  it('a bare duel: two turns, two endings, 6/11', () => {
    const a = build(duel);
    expect(a.states).toHaveLength(4);
    expect(a.transitions.map((t) => [t.from, t.to, t.choice])).toEqual(expect.arrayContaining([[0, 1, false], [0, 2, false], [1, 0, false], [1, 3, false]]));
    expect(a.transitions).toHaveLength(4);
    expect(odds(a)[0]).toBeCloseTo(6 / 11, 12);
  });

  describe.each(Object.entries(CASES))('%s', (_, battle) => {
    const a = build(battle);

    it("gives the solver's odds", () => {
      const r = solveBattle(battle);
      const [att, def] = odds(a);
      expect(att).toBeCloseTo(r.attackerWin, 9);
      expect(def).toBeCloseTo(r.defenderWin, 9);
    });

    it('is well formed', () => {
      const seen = new Set([0]);
      for (const s of seen) for (const r of a.states[s].rolls) r.targets.forEach((t) => seen.add(t));
      expect(seen.size).toBe(a.states.length);
      const firstEnd = a.states.findIndex((s) => s.ending);
      a.states.forEach((s, i) => {
        expect(!!s.ending).toBe(i >= firstEnd);
        if (s.ending) expect(s.rolls).toEqual([]);
        else expect(s.rolls.reduce((sum, r) => sum + r.p, 0)).toBeCloseTo(1, 12);
      });
    });

    it('is laid out without overlaps, every arrow between damage situations pointing right', () => {
      const { nodes } = layoutAutomaton(a);
      for (let i = 0; i < nodes.length; i++)
        for (let j = i + 1; j < nodes.length; j++) expect(Math.hypot(nodes[i].x - nodes[j].x, nodes[i].y - nodes[j].y)).toBeGreaterThan(nodes[i].r + nodes[j].r);
      for (const t of a.transitions) if (a.states[t.from].damage !== a.states[t.to].damage) expect(nodes[t.to].x).toBeGreaterThan(nodes[t.from].x);
    });
  });

  it('Rift weapons can end in a draw', () => {
    expect(build(CASES['Rift on both sides']).states.some((s) => s.ending === 'draw')).toBe(true);
  });

  it('says in words what each state means', () => {
    const terran = toBattle({ ...defaultBattle(), attacker: playerSide('terran', { interceptor: 2, cruiser: 1 }), defender: { kind: 'neutral', groups: [{ neutralId: 'ancient', count: 2 }] } });
    if (typeof terran === 'string') throw new Error(terran);
    const { battle, attackerLabels, defenderLabels } = terran;
    const a = build(battle);
    const notes = describeStates(a, battle, [attackerLabels, defenderLabels]);
    const about = (damage: string, turn: number) => notes[a.states.findIndex((s) => s.damage === damage && s.turn === turn)];
    expect(notes[0]).toEqual(['Lower fleet: undamaged', 'Upper fleet: undamaged', 'Next to fire: Interceptors (lower fleet)']);
    expect(about('0/0|1', 1)).toEqual(['Lower fleet: 1 of 2 Interceptors destroyed', 'Upper fleet: 1 of 2 Ancients destroyed, 1 Ancient has 1 damage', 'Next to fire: Ancient (upper fleet)']);
    expect(about('/1|1,1', 2)).toEqual(['Lower fleet: Interceptors destroyed, Cruiser has 1 damage', 'Upper fleet: 2 Ancients have 1 damage', 'Next to fire: Cruiser (lower fleet)']);
    expect(notes.slice(-2)).toEqual([['The lower fleet wins.'], ['The upper fleet wins.']]);
    const m = CASES.missiles;
    expect(describeStates(build(m), m, [['Cruiser'], ['Starbase', 'Interceptor']])[0][2]).toBe('Next to fire missiles: Cruisers (lower fleet)');
  });

  it('without an order, goes by initiative with ties to the defender', () => {
    const a = buildAutomaton({ attacker: side([[ion(), 1]]), defender: side([[ion(), 1]]) });
    if ('tooLarge' in a) throw new Error();
    expect(a.states[0].shooter).toBe(1);
  });

  it('stops at either limit', () => {
    expect(buildAutomaton(duel, undefined, { states: 3, transitions: 99 })).toEqual({ tooLarge: 'states' });
    expect(buildAutomaton(duel, undefined, { states: 4, transitions: 3 })).toEqual({ tooLarge: 'transitions' });
    expect(buildAutomaton(duel, undefined, { states: 4, transitions: 4 })).toHaveProperty('states');
  });
});
