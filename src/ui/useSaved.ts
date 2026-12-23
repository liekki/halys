// The saved battles in this browser, kept up to date with other tabs.
import { useSyncExternalStore } from 'react';
import { changeStore, parseStore, SAVED_KEY, type Store } from '../state/savedBattles';

const listeners = new Set<() => void>();
const notify = () => listeners.forEach((f) => f());

function subscribe(f: () => void) {
  listeners.add(f);
  // Sent by other tabs only. The key is null when everything was cleared.
  const other = (e: StorageEvent) => (e.key === SAVED_KEY || e.key === null) && f();
  addEventListener('storage', other);
  return () => {
    listeners.delete(f);
    removeEventListener('storage', other);
  };
}

const EMPTY = parseStore(null)!;
let cached: { raw: string | null; store: Store } = { raw: null, store: EMPTY };

export function currentSaved(): Store {
  const raw = localStorage.getItem(SAVED_KEY);
  if (raw !== cached.raw) cached = { raw, store: parseStore(raw) ?? EMPTY };
  return cached.store;
}

/** Changes the list; false when the browser wouldn't store it. */
export function changeSaved(change: (s: Store) => Store): boolean {
  const ok = changeStore(localStorage, change);
  notify();
  return ok;
}

export const useSaved = () => useSyncExternalStore(subscribe, currentSaved);
