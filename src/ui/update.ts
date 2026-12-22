// Noticing a new deploy while Halys stays open: phones resume a suspended app without loading it again.
// Vite puts a content hash in asset names, so a served page naming assets this one didn't load is newer.
import { useSyncExternalStore } from 'react';

const assetsIn = (html: string) => html.match(/\/assets\/[^"'\s>]+/g) ?? [];

/** Whether the `served` page is another build than the `running` one. A page without assets isn't ours. */
export function isNewer(running: string, served: string): boolean {
  const loaded = new Set(assetsIn(running));
  return assetsIn(served).some((a) => !loaded.has(a));
}

const MIN_GAP = 60 * 1000;
const WHILE_OPEN = 30 * 60 * 1000;

let ready = false;
const listeners = new Set<() => void>();

/** Call before rendering, while the document is still as it was served. */
export function listenForUpdate() {
  const running = document.documentElement.outerHTML;
  let last = -Infinity;
  const check = async () => {
    if (ready || document.visibilityState !== 'visible' || Date.now() - last < MIN_GAP) return;
    last = Date.now();
    try {
      const r = await fetch('/', { cache: 'no-store' });
      if (!r.ok || !isNewer(running, await r.text())) return;
      ready = true;
      listeners.forEach((f) => f());
    } catch {
      // Offline: the next check tries again.
    }
  };
  document.addEventListener('visibilitychange', () => void check());
  setInterval(() => void check(), WHILE_OPEN);
}

/** Whether loading the page again would give a newer version. */
export function useUpdateReady(): boolean {
  return useSyncExternalStore((f) => {
    listeners.add(f);
    return () => void listeners.delete(f);
  }, () => ready);
}
