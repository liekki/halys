// A link that opens the battle's state machine in StateForge (https://stateforge.vercel.app), an online
// automaton editor. The whole machine is in the part after #, which browsers don't send to the server.
//
// Its binary format, from src/lib/url.ts in github.com/Royal-lobster/stateforge: version, mode, states
// (flags, name, x, y), arrows (from, to, symbols), no grammar; then "B" and base64url.
import { buildAutomaton, type Automaton } from '../../combat/automaton';
import type { ActivationOrder, Battle } from '../../combat/types';
import { layoutAutomaton } from './layout';
import { ENDING_NAMES, hasRerolls, REROLLS_MESSAGE, tooLargeMessage } from './text';

const VERSION = 1;
const DFA = 0;
const NFA = 1;
const INITIAL = 1;
const ACCEPTING = 2;
/** StateForge's boxes and labels need more room than our circles. */
const SPREAD = 1.8;

const LETTERS = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
/** One character per roll of a state: "a" when nothing hits, then b, c, … from the likeliest. */
const symbolOf = (roll: number) => LETTERS[roll] ?? String.fromCodePoint(0x400 + roll - LETTERS.length);

export function stateForgeUrl(a: Automaton): string {
  const { nodes } = layoutAutomaton(a);
  const bytes: number[] = [];
  const uint = (n: number) => {
    for (; n > 127; n = Math.floor(n / 128)) bytes.push((n % 128) | 128);
    bytes.push(n);
  };
  const int = (n: number) => uint(n < 0 ? -2 * n - 1 : 2 * n);
  const text = (s: string) => {
    const utf8 = new TextEncoder().encode(s);
    uint(utf8.length);
    bytes.push(...utf8);
  };

  // A choice makes one roll lead to several states, which is what makes the machine nondeterministic.
  const choices = a.states.some((s) => s.rolls.some((r) => r.targets.length > 1));
  bytes.push(VERSION, choices ? NFA : DFA);
  uint(a.states.length);
  a.states.forEach((s, i) => {
    bytes.push((i === 0 ? INITIAL : 0) | (s.ending === 'attacker' ? ACCEPTING : 0));
    text(s.ending ? ENDING_NAMES[s.ending] : 'q' + i);
    int(Math.round(nodes[i].x * SPREAD));
    int(Math.round(nodes[i].y * SPREAD));
  });
  uint(a.transitions.length);
  for (const t of a.transitions) {
    const symbols = a.states[t.from].rolls.flatMap((r, i) => (r.targets.includes(t.to) ? [symbolOf(i)] : []));
    uint(t.from);
    uint(t.to);
    uint(symbols.length);
    symbols.forEach(text);
  }
  bytes.push(0);

  const binary = bytes.map((b) => String.fromCharCode(b)).join('');
  return 'https://stateforge.vercel.app/#B' + btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** The link for a battle, or why there is none. */
export function battleInStateForge(battle: Battle, order?: ActivationOrder): { url: string } | { message: string } {
  if (hasRerolls(battle)) return { message: REROLLS_MESSAGE };
  const a = buildAutomaton(battle, order);
  return 'tooLarge' in a ? { message: tooLargeMessage(a.tooLarge) } : { url: stateForgeUrl(a) };
}
