// Runs the exact solver off the main thread.
import { solveBattle } from './combat/solver';
import { TooLargeError, type Battle, type BattleResult } from './combat/types';
import { sayReady } from './workerLife';

export type WorkerRequest = { id: number; battle: Battle; oddsOnly?: boolean };
export type WorkerResponse =
  | { id: number; type: 'progress'; states: number }
  | { id: number; type: 'done'; result: BattleResult; ms: number }
  | { id: number; type: 'error'; message: string; tooLarge: boolean };

self.onmessage = (e: MessageEvent<WorkerRequest>) => {
  const { id, battle, oddsOnly } = e.data;
  const t0 = performance.now();
  try {
    const result = solveBattle(battle, {
      allowApproximate: true,
      oddsOnly,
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
