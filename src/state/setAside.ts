// Getting past a saved battle that can't be opened, without losing it.
import { STORAGE_KEY } from './battle';

/** Where a battle that couldn't be opened is kept. Only the latest one. */
export const SET_ASIDE_KEY = STORAGE_KEY + '/set-aside';

/** Moves the saved battle out of the way, so that the next start gives the default one. */
export function setAside(storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>) {
  const saved = storage.getItem(STORAGE_KEY);
  if (saved === null) return;
  try {
    storage.setItem(SET_ASIDE_KEY, saved);
  } catch {
    // No room for a second copy: getting Halys to open matters more.
  }
  storage.removeItem(STORAGE_KEY);
}
