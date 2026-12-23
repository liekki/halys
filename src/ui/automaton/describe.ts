// What each state of a state machine means, in words: one line per fleet, then who fires.
import type { Automaton, AutomatonState } from '../../combat/automaton';
import type { Battle, Side } from '../../combat/types';
import { plural } from '../../state/toBattle';

/** Group names of each fleet, in the order of its groups. */
export type Labels = [string[], string[]];

const FLEETS = ['Lower fleet', 'Upper fleet'];
const ENDINGS = { attacker: 'The lower fleet wins.', defender: 'The upper fleet wins.', draw: 'Both fleets are destroyed.' };

/** `damage`: the living ships' damage per group, as in AutomatonState.damage. */
function describeFleet(side: Side, labels: string[], damage: string): string {
  const alive = damage.split('/').map((g) => (g === '' ? [] : g.split(',').map(Number)));
  const parts = side.groups.flatMap((g, i) => {
    const name = labels[i];
    const lost = g.count - alive[i].length;
    const out: string[] = [];
    if (lost > 0) out.push(lost === g.count ? `${plural(name, lost)} destroyed` : `${lost} of ${g.count} ${plural(name, g.count)} destroyed`);
    for (const d of [...new Set(alive[i])].filter((x) => x > 0)) {
      const n = alive[i].filter((x) => x === d).length;
      out.push(g.count === 1 ? `${name} has ${d} damage` : `${n} ${plural(name, n)} ${n === 1 ? 'has' : 'have'} ${d} damage`);
    }
    return out;
  });
  return parts.length ? parts.join(', ') : 'undamaged';
}

function describe(s: AutomatonState, battle: Battle, labels: Labels): string[] {
  if (s.ending) return [ENDINGS[s.ending]];
  const sides = [battle.attacker, battle.defender];
  const { index, kind } = s.fires!;
  const alive = s.damage.split('|')[s.shooter].split('/')[index].split(',').length;
  return [
    ...s.damage.split('|').map((d, i) => `${FLEETS[i]}: ${describeFleet(sides[i], labels[i], d)}`),
    `Next to fire${kind === 'missiles' ? ' missiles' : ''}: ${plural(labels[s.shooter][index], alive)} (${FLEETS[s.shooter].toLowerCase()})`,
  ];
}

export const describeStates = (a: Automaton, battle: Battle, labels: Labels): string[][] => a.states.map((s) => describe(s, battle, labels));
