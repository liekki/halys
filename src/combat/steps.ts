// The steps a battle goes through until its odds are good enough: exact if it fits, otherwise two solves with
// ever milder limits on how shots are spread, and sampling only when even the first of those is too big.
import { solveHybrid } from './hybrid';
import { hasRepair, needsRepairSolver, REPAIR_STATE_LIMIT } from './repair';
import { hasRift, RIFT_STATE_LIMIT } from './rift';
import { DEFAULT_STATE_LIMIT, exactIsSlow, focusedSize, hasRerolls, solveBattle, solveFocused, type SolveOptions } from './solver';
import { TooLargeError, type Battle, type BattleResult } from './types';

/** The most states for each focused solve, the same on every device, and for previews, which are solved by the dozen. */
function focusLimits(battle: Battle): { close: number; closer: number; preview: number } {
  const rift = hasRift(battle);
  if (!rift && !hasRepair(battle)) {
    return {
      close: DEFAULT_STATE_LIMIT,
      closer: DEFAULT_STATE_LIMIT,
      preview: hasRerolls(battle) ? 2_000_000 : DEFAULT_STATE_LIMIT / 4,
    };
  }
  const close = needsRepairSolver(battle) ? REPAIR_STATE_LIMIT : RIFT_STATE_LIMIT;
  // With Rift weapons, the closer odds would take minutes at the full limit.
  return { close, closer: rift ? close / 4 : close, preview: close / 4 };
}

/**
 * The most work for each focused solve of a battle with Rift weapons (see Work): about 2 seconds on an M1 Pro, 10 for the
 * closer odds, which come while others are shown, and half a second for previews.
 */
const RIFT_WORK = { close: 2e9, closer: 1e10, preview: 5e8 };

export interface StepOptions extends Pick<SolveOptions, 'stateLimit' | 'onProgress' | 'oddsOnly' | 'mcSamples' | 'mcSeed'> {
  /** The most states for a focused solve, instead of the usual limits. */
  focusLimit?: number;
  /** The most work for a focused solve with Rift weapons, instead of the usual limits. */
  workLimit?: number;
  /** Quick rather than as good as possible. */
  preview?: boolean;
  /** Called with an estimate when better odds may be on their way. */
  onEstimate?: (result: BattleResult) => void;
}

export function solveInSteps(battle: Battle, opts: StepOptions = {}): BattleResult {
  const { focusLimit, workLimit, preview, onEstimate, ...solve } = opts;
  const exact = () => ifItFits(() => solveBattle(battle, solve));
  const sampled = () => solveHybrid(battle, solve);

  const limits = focusLimits(battle);
  const previewCap = focusLimit ?? limits.preview;
  // An exact solve that would take long, and may well fail, waits until there are odds to show.
  // Previews also skip exact solves above their preview cap so they stay quick.
  const slow = exactIsSlow(battle);
  const skipExact = slow || (!!preview && focusedSize(battle, Infinity).states > previewCap);
  const quick = skipExact ? null : exact();
  if (quick) return quick;

  const focused = (maxDamaged: 1 | 2, stateLimit: number, work: number) => {
    if (focusedSize(battle, maxDamaged).states > stateLimit) return null;
    return ifItFits(() => solveFocused(battle, maxDamaged, { ...solve, stateLimit, workLimit: workLimit ?? work }));
  };
  const close = preview
    ? focused(1, previewCap, RIFT_WORK.preview)
    : focused(1, focusLimit ?? limits.close, RIFT_WORK.close);
  if (!close) {
    const rough = sampled();
    if (!slow || preview) return rough;
    onEstimate?.(rough);
    return exact() ?? rough;
  }
  if (!close.approximate || preview) return close;

  const closerLimit = focusLimit ?? limits.closer;
  const closerFits = focusedSize(battle, 2).states <= closerLimit;
  if (!closerFits && !slow) return close;
  onEstimate?.(close);
  // Slow battles with Rift weapons, repair, or rerolls mostly do get exact odds in the end; others that are slow mostly don't.
  if (slow && (hasRift(battle) || hasRepair(battle) || hasRerolls(battle) || !closerFits)) {
    const result = exact();
    if (result) return result;
  }
  return focused(2, closerLimit, RIFT_WORK.closer) ?? close;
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
