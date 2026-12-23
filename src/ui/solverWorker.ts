// Starts a solver worker and notices when it dies. Nothing can tell when the browser runs so short of memory
// that it ends the whole page. An array too large to allocate is an ordinary error, which the worker reports itself.
import type { WorkerRequest, WorkerResponse } from '../worker';
import { READY } from '../workerLife';

export interface SolverWorker {
  send: (ask: WorkerRequest) => void;
  onmessage: (msg: WorkerResponse) => void;
  /** It died and must be replaced. `started`: false if its code never ran, most likely as it couldn't be loaded. */
  ondeath: (started: boolean) => void;
  stop: () => void;
}

let made = 0;

export function startSolver(): SolverWorker {
  const name = `solver-${crypto.randomUUID?.() ?? `${Date.now()}-${Math.random()}`}-${++made}`;
  const w = new Worker(new URL('../worker.ts', import.meta.url), { type: 'module', name });
  let started = false, over = false;
  /** Asked for before the worker held its lock. Work sent earlier could keep it from ever getting there. */
  let waiting: WorkerRequest[] = [];
  const died = () => {
    if (over) return;
    me.stop();
    me.ondeath(started);
  };
  const me: SolverWorker = {
    send: (ask) => (started ? w.postMessage(ask) : void waiting.push(ask)),
    onmessage: () => {},
    ondeath: () => {},
    stop: () => {
      over = true;
      w.terminate();
    },
  };
  w.onerror = died;
  w.onmessage = (e: MessageEvent<WorkerResponse | { type: typeof READY }>) => {
    if (over) return;
    if (e.data.type !== READY) return me.onmessage(e.data);
    started = true;
    navigator.locks?.request(name, died).catch(() => {});
    for (const ask of waiting) w.postMessage(ask);
    waiting = [];
  };
  return me;
}
