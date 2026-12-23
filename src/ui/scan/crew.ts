// The workers that read pictures, each with its own job so that none waits for another.
import type { TilesFile } from '../../scan/references';
import type { Answer, Job, Jobs } from '../../scan/worker';

export type Who = 'reader' | 'aligner' | 'checker';
export interface Crew {
  /** Starts them ahead of need. */
  ready: () => void;
  ask: <K extends keyof Jobs>(who: Who, job: K, ask: Jobs[K]['ask'], hand?: Transferable[]) => Promise<Jobs[K]['answer']>;
  stop: () => void;
}

export function crew(data: { tiles: TilesFile | null; model: ArrayBuffer | null; species: ArrayBuffer | null }): Crew {
  const all = new Map<Who, { worker: Worker; waiting: Map<number, { done: (a: never) => void; failed: (e: Error) => void }> }>();
  let id = 0;
  const get = (who: Who) => {
    const had = all.get(who);
    if (had) return had;
    const worker = new Worker(new URL('../../scan/worker.ts', import.meta.url), { type: 'module' }), waiting: NonNullable<ReturnType<typeof all.get>>['waiting'] = new Map();
    worker.onmessage = (e: MessageEvent<Answer>) => {
      const w = waiting.get(e.data.id);
      waiting.delete(e.data.id);
      if ('error' in e.data) w?.failed(new Error(e.data.error));
      else w?.done(e.data.answer as never);
    };
    // A worker that broke is replaced at the next job.
    worker.onerror = () => {
      worker.terminate();
      all.delete(who);
      for (const w of waiting.values()) w.failed(new Error('something went wrong. Try again.'));
    };
    const made = { worker, waiting };
    all.set(who, made);
    worker.postMessage({ id: 0, job: 'setup', ask: data } satisfies Job);
    return made;
  };
  return {
    ready: () => (['reader', 'aligner', 'checker'] as const).forEach(get),
    ask: (who, job, ask, hand = []) =>
      new Promise((done, failed) => {
        const { worker, waiting } = get(who);
        waiting.set(++id, { done, failed });
        worker.postMessage({ id, job, ask } as Job, hand);
      }),
    stop: () => {
      for (const { worker } of all.values()) worker.terminate();
      all.clear();
    },
  };
}
