// Solves the battle in a Web Worker: debounced, cached, and cancelled when the battle changes.
import { useEffect, useRef, useState } from 'react';
import type { BattleResult } from '../combat/types';
import type { BuiltBattle } from '../state/toBattle';
import { startSolver, type SolverWorker } from './solverWorker';

export type SolveStatus =
  | { kind: 'idle'; message: string }
  | { kind: 'running'; states: number }
  /** An estimate is in, better ones are on their way. */
  | { kind: 'refining'; result: BattleResult; ms: number }
  | { kind: 'done'; result: BattleResult; ms: number }
  | { kind: 'error'; message: string };

const CACHE_LIMIT = 32;
/** `atOnce`: no estimate came first. */
type Solved = { result: BattleResult; ms: number; atOnce: boolean };
const cache = new Map<string, Solved>();

/**
 * Exact odds from the main solve, if cached (for the part picker's previews). Not those that took an estimate first: a
 * preview stops at such an estimate, and comparing the two would make their difference look like the part's doing.
 */
export function peekExact(key: string): BattleResult | undefined {
  const hit = cache.get(key);
  return hit?.atOnce && !hit.result.approximate ? hit.result : undefined;
}

function cacheGet(key: string) {
  const hit = cache.get(key);
  if (hit) {
    cache.delete(key); // refresh LRU order
    cache.set(key, hit);
  }
  return hit;
}

function cacheSet(key: string, entry: Solved) {
  cache.delete(key);
  cache.set(key, entry);
  if (cache.size > CACHE_LIMIT) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
}

/** The current status, plus the last finished result (kept while a new one is solving). */
export function useSolver(built: BuiltBattle | string): { status: SolveStatus; last: { result: BattleResult; ms: number; built: BuiltBattle } | null } {
  const [solve, setSolve] = useState<{ key: string; status: SolveStatus } | null>(null);
  const [last, setLast] = useState<{ result: BattleResult; ms: number; built: BuiltBattle } | null>(null);
  const worker = useRef<SolverWorker | null>(null);
  const busy = useRef(false);
  const reqId = useRef(0);

  const key = typeof built === 'string' ? built : JSON.stringify(built.battle);
  const cached = typeof built === 'string' ? undefined : cacheGet(key);
  const status: SolveStatus =
    typeof built === 'string'
      ? { kind: 'idle', message: built }
      : cached
        ? { kind: 'done', ...cached }
        : solve && solve.key === key
          ? solve.status
          : { kind: 'running', states: 0 };

  useEffect(() => {
    if (typeof built === 'string') return;
    const hit = cache.get(key);
    if (hit) {
      setLast({ ...hit, built });
      return;
    }
    const timer = setTimeout(() => {
      if (busy.current && worker.current) {
        worker.current.stop();
        worker.current = null;
        busy.current = false;
      }
      worker.current ??= startSolver();
      const w = worker.current;
      const id = ++reqId.current;
      busy.current = true;
      setSolve({ key, status: { kind: 'running', states: 0 } });
      let close: { result: BattleResult; ms: number } | null = null;
      const finish = (solved: { result: BattleResult; ms: number }) => {
        cacheSet(key, { ...solved, atOnce: !close });
        setSolve({ key, status: { kind: 'done', ...solved } });
        setLast({ ...solved, built });
      };
      // The next battle gets a new worker. This one isn't tried again: it would most likely end the same way.
      w.ondeath = (started) => {
        worker.current = null;
        if (!busy.current) return;
        busy.current = false;
        // Most likely out of memory: an estimate is then the best there is.
        if (close) return finish(close);
        setSolve({ key, status: { kind: 'error', message: started ? 'Too large: try fewer ships' : 'Solver didn’t load: reload the page' } });
      };
      w.onmessage = (msg) => {
        if (msg.id !== reqId.current) return;
        if (msg.type === 'progress') {
          if (!close) setSolve({ key, status: { kind: 'running', states: msg.states } });
          return;
        }
        if (msg.type === 'estimate') {
          close = { result: msg.result, ms: msg.ms };
          setSolve({ key, status: { kind: 'refining', ...close } });
          setLast({ ...close, built });
          return;
        }
        busy.current = false;
        if (msg.type === 'done') {
          finish({ result: msg.result, ms: msg.ms });
        } else {
          setSolve({ key, status: { kind: 'error', message: msg.tooLarge ? 'Too large: try fewer ships' : msg.message } });
        }
      };
      w.send({ id, battle: built.battle });
    }, 300);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  useEffect(
    () => () => {
      worker.current?.stop();
      worker.current = null;
      busy.current = false;
    },
    [],
  );

  return { status, last };
}
