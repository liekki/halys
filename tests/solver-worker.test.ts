import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startSolver } from '../src/ui/solverWorker';
import { READY } from '../src/workerLife';

/** Stands in for the browser's worker and for the lock it holds. */
class FakeWorker {
  static last: FakeWorker;
  onmessage: (e: { data: unknown }) => void = () => {};
  onerror: () => void = () => {};
  sent: unknown[] = [];
  ended = false;
  opts: { name: string };
  constructor(_url: URL, opts: { name: string }) {
    this.opts = opts;
    FakeWorker.last = this;
  }
  postMessage(m: unknown) {
    this.sent.push(m);
  }
  terminate() {
    this.ended = true;
    freed.get(this.opts.name)?.();
  }
}
let freed: Map<string, () => void>;
const ask = { id: 1 } as never;

function start() {
  const solver = startSolver(), deaths: boolean[] = [];
  solver.ondeath = (started) => deaths.push(started);
  return { solver, deaths, worker: FakeWorker.last };
}

beforeEach(() => {
  freed = new Map();
  vi.stubGlobal('Worker', FakeWorker);
  vi.stubGlobal('navigator', { locks: { request: (name: string, got: () => void) => (freed.set(name, got), Promise.resolve()) } });
});
afterEach(() => void vi.unstubAllGlobals());

describe('a solver worker', () => {
  it('gets its work once it is ready', () => {
    const { solver, worker } = start();
    solver.send(ask);
    expect(worker.sent).toEqual([]);
    worker.onmessage({ data: { type: READY } });
    solver.send(ask);
    expect(worker.sent).toEqual([ask, ask]);
  });
  it('tells when its code could not be loaded', () => {
    const { deaths, worker } = start();
    worker.onerror();
    expect(deaths).toEqual([false]);
    expect(worker.ended).toBe(true);
  });
  it('tells once when it breaks, and passes on nothing after', () => {
    const { solver, deaths, worker } = start();
    const got = vi.fn();
    solver.onmessage = got;
    worker.onmessage({ data: { type: READY } });
    worker.onerror();
    worker.onerror();
    worker.onmessage({ data: { type: 'progress' } });
    expect(deaths).toEqual([true]);
    expect(got).not.toHaveBeenCalled();
  });
  it('tells when the browser ends it without an error', () => {
    const { deaths, worker } = start();
    worker.onmessage({ data: { type: READY } });
    worker.terminate();
    expect(deaths).toEqual([true]);
  });
  it('is not taken for dead when stopped on purpose', () => {
    const { solver, deaths, worker } = start();
    worker.onmessage({ data: { type: READY } });
    solver.stop();
    expect(worker.ended).toBe(true);
    expect(deaths).toEqual([]);
  });
  it('works where there are no locks', () => {
    vi.stubGlobal('navigator', {});
    const { solver, worker } = start();
    worker.onmessage({ data: { type: READY } });
    solver.send(ask);
    expect(worker.sent).toEqual([ask]);
  });
});
