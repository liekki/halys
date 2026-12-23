// Words shared by the drawing of a state machine and its export.
import { DRAW_LIMITS } from '../../combat/automaton';
import type { Battle } from '../../combat/types';

export const ENDING_NAMES = { attacker: 'A wins', defender: 'D wins', draw: 'Draw' };
export const count = (n: number) => n.toLocaleString('en-US');

export const hasRerolls = (b: Battle) => (b.attacker.rerolls ?? 0) + (b.defender.rerolls ?? 0) > 0;
export const REROLLS_MESSAGE = 'Lyra rerolls can’t be drawn yet. Set them to 0 to see the machine.';
export const tooLargeMessage = (what: 'states' | 'transitions') =>
  `This machine has more than ${count(DRAW_LIMITS[what])} ${what}, too many to draw. Try fewer ships.`;
