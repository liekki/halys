// Undo and redo: the battle, the battles before it that the player can go back to, and those undone. Wraps `reduce`, whose actions
// pass through unchanged. Kept in memory only; just the battle itself is saved.
import { countOf, reduce, type Action, type BattleState, type GroupRef } from './battle';

/** One change the player can take back. */
export interface Step {
  before: BattleState;
  /** The group it changed, if just one: opened again by undo. */
  ref: GroupRef | null;
  /** The number it changed, a group's ships or a fleet's rerolls: further changes to the same one join it. Null for other changes. */
  count: string | null;
  /** Rises with every step made, and is never used again. */
  n: number;
}

/** A step taken back, and the battle it had led to. */
export interface Undone {
  step: Step;
  after: BattleState;
}

export interface History {
  battle: BattleState;
  /** Oldest first. */
  past: Step[];
  /** Steps taken back, the last one undone at the end. Any new change clears them. */
  undone: Undone[];
  /** Steps made so far, including those undone or dropped. */
  made: number;
}

export type HistoryAction =
  | Action
  /** Takes back the last step. `open` is the group whose blueprint is open. */
  | { type: 'undo'; open: GroupRef | null }
  /** Makes the last undone step again. `open` as for undo. */
  | { type: 'redo'; open: GroupRef | null }
  /** Another battle altogether, as one step. */
  | { type: 'replace'; battle: BattleState };

export const MAX_STEPS = 100;

export const newHistory = (battle: BattleState): History => ({ battle, past: [], undone: [], made: 0 });

/** The step undo would take back. */
export const lastStep = (h: History): Step | undefined => h.past[h.past.length - 1];

/** The step redo would make again. */
export const nextStep = (h: History): Step | undefined => h.undone[h.undone.length - 1]?.step;

/** A battle to go back to. A group at 0 ships is kept only while its blueprint is open. */
const reopened = (battle: BattleState, open: GroupRef | null) => (open && countOf(battle, open) === 0 ? battle : reduce(battle, { type: 'prune' }));

/** Whether two values hold the same data. The order of keys doesn't matter, nor that of a neutral fleet's groups, nor blueprint ids, which are random. */
function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b || Array.isArray(a) !== Array.isArray(b)) return false;
  const x = byKey(a), y = byKey(b);
  return [...new Set([...Object.keys(x), ...Object.keys(y)])].every((k) => k === 'id' || same(x[k], y[k]));
}

function byKey(v: object): Record<string, unknown> {
  if (Array.isArray(v) && v.length && v.every((g) => g?.neutralId)) return Object.fromEntries(v.map((g) => [g.neutralId, g]));
  return v as Record<string, unknown>;
}

const countIn = (a: HistoryAction): string | null =>
  a.type === 'setCount' ? `${a.ref.side}:${a.ref.key}` : a.type === 'setSideOption' && a.option === 'rerolls' ? `${a.side} rerolls` : null;

export function reduceHistory(h: History, a: HistoryAction): History {
  const last = lastStep(h);
  if (a.type === 'undo') {
    if (!last) return h;
    return { ...h, battle: reopened(last.before, last.ref ?? a.open), past: h.past.slice(0, -1), undone: [...h.undone, { step: last, after: h.battle }] };
  }
  if (a.type === 'redo') {
    const next = h.undone[h.undone.length - 1];
    if (!next) return h;
    const made = h.made + 1;
    return { battle: reopened(next.after, next.step.ref ?? a.open), past: [...h.past, { ...next.step, n: made }], undone: h.undone.slice(0, -1), made };
  }
  const battle = a.type === 'replace' ? a.battle : reduce(h.battle, a);
  if (same(battle, h.battle)) return h;
  if (a.type === 'prune') return { ...h, battle };
  const count = countIn(a), ref = 'ref' in a ? a.ref : null;
  if (count && last?.count === count) {
    // Back at the count it started from: nothing left to undo.
    return { ...h, battle, past: same(battle, last.before) ? h.past.slice(0, -1) : h.past, undone: [] };
  }
  const made = h.made + 1;
  return { battle, past: [...h.past, { before: h.battle, ref, count, n: made }].slice(-MAX_STEPS), undone: [], made };
}
