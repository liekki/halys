// Runs the exact solver off the main thread.
import { solveBattle } from './combat/solver';
import { TooLargeError, type Battle, type BattleResult } from './combat/types';

export type WorkerRequest = { battle: Battle };
export type WorkerResponse =
  | { type: 'progress'; states: number }
  | { type: 'done'; result: BattleResult; ms: number }
  | { type: 'error'; message: string; tooLarge: boolean };

self.onmessage = (e: MessageEvent<WorkerRequest>) => {
  const t0 = performance.now();
  try {
    const result = solveBattle(e.data.battle, {
      onProgress: (states) => postMessage({ type: 'progress', states } satisfies WorkerResponse),
    });
    postMessage({ type: 'done', result, ms: performance.now() - t0 } satisfies WorkerResponse);
  } catch (err) {
    postMessage({
      type: 'error',
      message: err instanceof Error ? err.message : String(err),
      tooLarge: err instanceof TooLargeError,
    } satisfies WorkerResponse);
  }
};
