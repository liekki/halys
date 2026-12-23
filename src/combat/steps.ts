// The steps a battle goes through until its odds are good enough: exact if it fits, otherwise two solves with
// ever milder limits on how shots are spread, and sampling only when even the first of those is too big.
// See docs/specs/2026-12-24-focus-fire-design.md.
import { solveHybrid } from './hybrid';
import { hasRepair } from './repair';
import { hasRift } from './rift';
import { DEFAULT_STATE_LIMIT, exactIsSlow, focusedSize, solveBattle, solveFocused, type SolveOptions } from './solver';
import { TooLargeError, type Battle, type BattleResult } from './types';

/** The most states a focused solve may have. The same on every device. */
export const FOCUS_STATE_LIMIT = DEFAULT_STATE_LIMIT;
/** The same for previews, which are solved by the dozen. */
export const PREVIEW_FOCUS_STATE_LIMIT = 6_000_000;

export interface StepOptions extends Pick<SolveOptions, 'stateLimit' | 'onProgress' | 'oddsOnly' | 'mcSamples' | 'mcSeed'> {
  focusLimit?: number;
  /** Called with close odds when better ones may be on their way. Without it, the close ones are the answer. */
  onEstimate?: (result: BattleResult) => void;
}

export function solveInSteps(battle: Battle, opts: StepOptions = {}): BattleResult {
  const { focusLimit = FOCUS_STATE_LIMIT, onEstimate, ...solve } = opts;
  const exact = () => ifItFits(() => solveBattle(battle, solve));
  const sampled = () => solveHybrid(battle, solve);
  if (hasRift(battle) || hasRepair(battle)) return exact() ?? sampled();

  // An exact solve that would take long, and may well fail, is only tried when there are no closer odds than the first.
  const slow = exactIsSlow(battle);
  const quick = slow ? null : exact();
  if (quick) return quick;

  const focused = (maxDamaged: 1 | 2) =>
    ifItFits(() => solveFocused(battle, maxDamaged, { ...solve, stateLimit: focusLimit }));
  const close = focused(1);
  if (!close) return (slow ? exact() : null) ?? sampled();
  const closerFits = focusedSize(battle, 2).states <= focusLimit;
  if (!close.approximate || !onEstimate || !(closerFits || slow)) return close;
  onEstimate(close);
  return (closerFits ? focused(2) : exact()) ?? close;
}

/** Null when the battle has too many states, or its tables can't be allocated. */
function ifItFits(solve: () => BattleResult): BattleResult | null {
  try {
    return solve();
  } catch (err) {
    if (err instanceof TooLargeError || err instanceof RangeError) return null;
    throw err;
  }
}
