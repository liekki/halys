// Lets the page notice a worker that ended without a word: the worker holds a Web Lock named after itself for
// as long as it lives, and the browser gives the lock to the page once the worker is gone.
// Browsers tell of code that failed to load and of uncaught errors (`onerror`), but not of a worker they ended.

/** What a worker says first: from then on it can be given work. */
export const READY = 'ready';

/** Called by the worker as it starts. */
export function sayReady() {
  const ready = () => postMessage({ type: READY });
  // Locks need a secure page (not a dev server opened by its network address). Without them only `onerror` tells.
  if (!navigator.locks) return ready();
  navigator.locks
    .request(self.name, () => {
      ready();
      return new Promise(() => {});
    })
    .catch(ready);
}
