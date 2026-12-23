import { describe, expect, it } from 'vitest';
import { STORAGE_KEY } from '../src/state/battle';
import { SET_ASIDE_KEY, setAside } from '../src/state/setAside';

function storage(full = false) {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => {
      if (full) throw new Error('QuotaExceededError');
      m.set(k, v);
    },
    removeItem: (k: string) => void m.delete(k),
    fill: (v: string) => m.set(STORAGE_KEY, v),
  };
}

describe('starting over from a battle that cannot be opened', () => {
  it('clears the way and keeps the old save', () => {
    const s = storage();
    s.fill('broken');
    setAside(s);
    expect(s.getItem(STORAGE_KEY)).toBeNull();
    expect(s.getItem(SET_ASIDE_KEY)).toBe('broken');
  });
  it('keeps the last set aside battle when there is none to replace it', () => {
    const s = storage();
    s.fill('broken');
    setAside(s);
    setAside(s);
    expect(s.getItem(SET_ASIDE_KEY)).toBe('broken');
  });
  it('still gets out of the way without room for a copy', () => {
    const s = storage(true);
    s.fill('broken');
    setAside(s);
    expect(s.getItem(STORAGE_KEY)).toBeNull();
  });
});
