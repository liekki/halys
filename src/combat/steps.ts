// The steps a battle goes through until its odds are good enough: exact if it fits, otherwise two solves with
// ever milder limits on how shots are spread, and sampling only when even the first of those is too big.
// See docs/specs/2026-12-24-focus-fire-design.md.
import { solveHybrid } from './hybrid';
import { hasRepair, REPAIR_STATE_LIMIT } from './repair';
import { hasRift, RIFT_STATE_LIMIT } from './rift';
import { DEFAULT_STATE_LIMIT, exactIsSlow, focusedSize, solveBattle, solveFocused, type SolveOptions } from './solver';
import { TooLargeError, type Battle, type BattleResult } from './types';

/** The most states for each focused solve, the same on every device, and for previews, which are solved by the dozen. */
function focusLimits(battle: Battle): { close: number; closer: number; preview: number } {
  const rift = hasRift(battle);
  if (!rift && !hasRepair(battle)) return { close: DEFAULT_STATE_LIMIT, closer: DEFAULT_STATE_LIMIT, preview: DEFAULT_STATE_LIMIT / 4 };
  const close = hasRepair(battle) ? REPAIR_STATE_LIMIT : RIFT_STATE_LIMIT;
  // With Rift weapons, the closer odds would take minutes at the full limit.
  return { close, closer: rift ? close / 4 : close, preview: close / 4 };
}

export interface StepOptions extends Pick<SolveOptions, 'stateLimit' | 'onProgress' | 'oddsOnly' | 'mcSamples' | 'mcSeed'> {
  /** The most states for a focused solve, instead of the usual limits. */
  focusLimit?: number;
  /** Quick rather than as good as possible. */
  preview?: boolean;
  /** Called with close odds when better ones may be on their way. */
  onEstimate?: (result: BattleResult) => void;
}

export function solveInSteps(battle: Battle, opts: StepOptions = {}): BattleResult {
  const { focusLimit, preview, onEstimate, ...solve } = opts;
  const exact = () => ifItFits(() => solveBattle(battle, solve));
  const sampled = () => solveHybrid(battle, solve);

  // An exact solve that would take long, and may well fail, waits until there are odds to show.
  const slow = exactIsSlow(battle);
  const quick = slow ? null : exact();
  if (quick) return quick;

  const limits = focusLimits(battle);
  const focused = (maxDamaged: 1 | 2, stateLimit: number) => {
    if (focusedSize(battle, maxDamaged).states > stateLimit) return null;
    return ifItFits(() => solveFocused(battle, maxDamaged, { ...solve, stateLimit }));
  };
  const close = focused(1, focusLimit ?? (preview ? limits.preview : limits.close));
  if (!close) return (slow && !preview ? exact() : null) ?? sampled();
  if (!close.approximate || preview) return close;

  const closerLimit = focusLimit ?? limits.closer;
  const closerFits = focusedSize(battle, 2).states <= closerLimit;
  if (!closerFits && !slow) return close;
  onEstimate?.(close);
  // Slow battles with Rift weapons mostly do get exact odds in the end; others that are slow mostly don't.
  if (slow && (hasRift(battle) || !closerFits)) {
    const result = exact();
    if (result) return result;
  }
  return focused(2, closerLimit) ?? close;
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
