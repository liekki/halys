// Runs the solver off the main thread.
import { PREVIEW_FOCUS_STATE_LIMIT, solveInSteps } from './combat/steps';
import { TooLargeError, type Battle, type BattleResult } from './combat/types';
import { sayReady } from './workerLife';

/** `preview`: only the odds, and quickly. */
export type WorkerRequest = { id: number; battle: Battle; preview?: boolean };
export type WorkerResponse =
  | { id: number; type: 'progress'; states: number }
  /** Close odds, while better ones are worked out. */
  | { id: number; type: 'estimate'; result: BattleResult; ms: number }
  | { id: number; type: 'done'; result: BattleResult; ms: number }
  | { id: number; type: 'error'; message: string; tooLarge: boolean };

self.onmessage = (e: MessageEvent<WorkerRequest>) => {
  const { id, battle, preview } = e.data;
  const t0 = performance.now();
  try {
    const result = solveInSteps(battle, {
      ...(preview
        ? { oddsOnly: true, focusLimit: PREVIEW_FOCUS_STATE_LIMIT }
        : { onEstimate: (close) => postMessage({ id, type: 'estimate', result: close, ms: performance.now() - t0 } satisfies WorkerResponse) }),
      onProgress: (states) => postMessage({ id, type: 'progress', states } satisfies WorkerResponse),
    });
    postMessage({ id, type: 'done', result, ms: performance.now() - t0 } satisfies WorkerResponse);
  } catch (err) {
    postMessage({
      id,
      type: 'error',
      message: err instanceof Error ? err.message : String(err),
      tooLarge: err instanceof TooLargeError,
    } satisfies WorkerResponse);
  }
};

sayReady();
