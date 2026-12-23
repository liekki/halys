// Working offline and noticing a new deploy. The service worker (src/sw.js) keeps Halys on the device, so
// loading the page again gives the stored version: a new one downloads in the background and then waits
// until "Update" is tapped or every Halys window has been closed.
import { useSyncExternalStore } from 'react';

const MIN_GAP = 60 * 1000;
const WHILE_OPEN = 30 * 60 * 1000;

let ready = false;
let registration: ServiceWorkerRegistration | undefined;
const listeners = new Set<() => void>();

/** Calls `found` when a newer version is stored and waiting. The very first one isn't an update. */
export function watchForUpdate(reg: ServiceWorkerRegistration, found: () => void) {
  if (reg.waiting && reg.active) found();
  const follow = () => {
    const next = reg.installing;
    next?.addEventListener('statechange', () => {
      if (next.state === 'installed' && reg.active) found();
    });
  };
  follow();
  reg.addEventListener('updatefound', follow);
}

/** Makes the waiting version take over, then reloads. With none waiting, another tab has already done it. */
export function switchVersion(reg: ServiceWorkerRegistration | undefined, workers: EventTarget, reload: () => void) {
  if (!reg?.waiting) return reload();
  workers.addEventListener('controllerchange', reload, { once: true });
  reg.waiting.postMessage('update');
}

/** Stores Halys for offline use and looks for new versions while it stays open. */
export async function listenForUpdate() {
  if (!('serviceWorker' in navigator)) return;
  try {
    registration = await navigator.serviceWorker.register('/sw.js');
  } catch {
    return; // Not allowed here: Halys then works online only.
  }
  const reg = registration;
  watchForUpdate(reg, () => {
    ready = true;
    listeners.forEach((f) => f());
  });
  let last = Date.now(); // registering has just checked
  const check = () => {
    if (document.visibilityState !== 'visible' || Date.now() - last < MIN_GAP) return;
    last = Date.now();
    reg.update().catch(() => {}); // Offline: the next check tries again.
  };
  // Phones resume a suspended app without loading it again.
  document.addEventListener('visibilitychange', check);
  setInterval(check, WHILE_OPEN);
}

export const applyUpdate = () => switchVersion(registration, navigator.serviceWorker, () => location.reload());

/** Whether a newer version is ready to switch to. */
export function useUpdateReady(): boolean {
  return useSyncExternalStore((f) => {
    listeners.add(f);
    return () => void listeners.delete(f);
  }, () => ready);
}
