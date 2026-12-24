// Draws one shared battle's picture, writes it to stdout and ends: a process of its own, so that its memory is
// given back at once, and a battle that takes too long can be stopped. Arguments: the battle's code, and "plain" to leave out the odds.
import { join } from 'node:path';
import { solveInSteps } from '../src/combat/steps';
import { decodeBattle } from '../src/state/battleCode';
import { toBattle } from '../src/state/toBattle';
import { drawPicture } from './picture';

/** Far less than the app allows itself. Battles beyond this get close odds instead of exact ones, marked ≈ as in the app. */
const LIMITS = { preview: true, oddsOnly: true, stateLimit: 2_000_000, focusLimit: 1_000_000, workLimit: 3e8 };

const [, , code, how] = process.argv;
const read = decodeBattle(code);
if ('problem' in read) throw new Error(`The code is ${read.problem}`);
const built = how === 'plain' ? null : toBattle(read.battle);
const result = built && typeof built !== 'string' ? solveInSteps(built.battle, LIMITS) : null;
const here = import.meta.dirname;
const picture = await drawPicture(read.battle, result, { art: join(here, 'art'), font: (f) => join(here, 'fonts', f), icon: join(here, 'icon.svg') });
process.stdout.write(picture);
