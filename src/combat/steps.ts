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
  /** Called with close odds, once or twice, when better ones are on their way. Without it, the first close ones are the answer. */
  onEstimate?: (result: BattleResult) => void;
}

export function solveInSteps(battle: Battle, opts: StepOptions = {}): BattleResult {
  const { focusLimit = FOCUS_STATE_LIMIT, onEstimate, ...solve } = opts;
  const exact = () => ifItFits(() => solveBattle(battle, solve));
  const sampled = () => solveHybrid(battle, solve);
  if (hasRift(battle) || hasRepair(battle)) return exact() ?? sampled();

  // An exact solve that would take long, and may well fail, waits until there are close odds to show.
  const exactLast = exactIsSlow(battle);
  const first = exactLast ? null : exact();
  if (first) return first;

  const focused = (maxDamaged: 1 | 2) =>
    ifItFits(() => solveFocused(battle, maxDamaged, { ...solve, stateLimit: focusLimit }));
  let best = focused(1);
  if (!best) return (exactLast ? exact() : null) ?? sampled();
  if (!best.approximate || !onEstimate) return best;
  if (focusedSize(battle, 2).states <= focusLimit) {
    onEstimate(best);
    best = focused(2) ?? best;
  }
  if (!best.approximate || !exactLast) return best;
  onEstimate(best);
  return exact() ?? best;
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
