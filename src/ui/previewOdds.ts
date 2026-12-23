// Win odds for "what if" battles (the part picker's previews): solved in a small pool of background
// workers, separate from the main solve, newest request first, cached by battle.
import { useEffect, useSyncExternalStore } from 'react';
import type { BuiltBattle } from '../state/toBattle';
import { startSolver, type SolverWorker } from './solverWorker';
import { peekSolved } from './useSolver';

export type Odds = { attackerWin: number; defenderWin: number };
/** Odds, 'error' (too large, or nothing to solve), or undefined while pending. */
export type Preview = Odds | 'error' | undefined;

const CACHE_LIMIT = 300;
const cache = new Map<string, Odds | 'error'>();
const battles = new Map<string, BuiltBattle['battle']>();
let queue: string[] = [];
const running = new Set<string>();
const pool: { w: SolverWorker; busy: boolean }[] = [];
const POOL = Math.max(1, Math.min(3, (navigator.hardwareConcurrency || 2) - 1));
let version = 0;
const listeners = new Set<() => void>();
const notify = () => {
  version++;
  for (const l of listeners) l();
};

function store(key: string, v: Odds | 'error') {
  cache.delete(key);
  cache.set(key, v);
  if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value!);
}

export const keyOf = (b: BuiltBattle) => JSON.stringify(b.battle);

function lookup(key: string): Odds | 'error' | undefined {
  const hit = cache.get(key);
  if (hit) return hit;
  // Only exact odds: others may be worked out in another way than here, and that would look like the part's doing.
  const main = peekSolved(key);
  return main && !main.approximate ? { attackerWin: main.attackerWin, defenderWin: main.defenderWin } : undefined;
}

let nextId = 0;
/** Start queued solves on idle workers (growing the pool up to POOL). */
function pump() {
  for (;;) {
    const key = queue.find((k) => !running.has(k) && lookup(k) === undefined);
    if (!key) return;
    let slot = pool.find((p) => !p.busy);
    if (!slot) {
      if (pool.length >= POOL) return;
      slot = { w: startSolver(), busy: false };
      pool.push(slot);
    }
    const me = slot, id = ++nextId;
    me.busy = true;
    running.add(key);
    const finish = (odds: Odds | 'error') => {
      me.busy = false;
      running.delete(key);
      battles.delete(key);
      store(key, odds);
      notify();
      pump();
    };
    me.w.onmessage = (msg) => {
      if (msg.id !== id || msg.type === 'progress' || msg.type === 'estimate') return;
      finish(msg.type === 'done' ? { attackerWin: msg.result.attackerWin, defenderWin: msg.result.defenderWin } : 'error');
    };
    // Leaves the pool, so that a new worker takes its place. Its battle isn't tried again.
    me.w.ondeath = () => {
      pool.splice(pool.indexOf(me), 1);
      if (me.busy) finish('error');
    };
    me.w.send({ id, battle: battles.get(key)!, preview: true });
  }
}

/** Odds for each battle (by key, in priority order); a new call replaces what is still queued. */
export function usePreviewOdds(items: (BuiltBattle | string)[]): Preview[] {
  useSyncExternalStore(
    (l) => (listeners.add(l), () => listeners.delete(l)),
    () => version,
  );
  const keys = items.map((b) => (typeof b === 'string' ? null : keyOf(b)));
  const sig = keys.join('\n');
  useEffect(() => {
    items.forEach((b, i) => typeof b !== 'string' && battles.set(keys[i]!, b.battle));
    queue = keys.filter((k): k is string => !!k && lookup(k) === undefined);
    pump();
    return () => {
      queue = [];
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sig]);
  return keys.map((k) => (k === null ? 'error' : lookup(k)));
}
