import { describe, expect, it } from 'vitest';
import { changeStore, cleanName, goBack, MAX_AUTO, MAX_NAME, openOver, parseStore, remove, rename, SAVED_ASIDE_KEY, SAVED_KEY, saveNew, update, type Store } from '../src/state/savedBattles';

const empty: Store = { version: 2, open: null, battles: [] };
const START = 'start';
const names = (s: Store) => s.battles.map((b) => b.name);
/** Opens links one after another, each over an unsaved battle. */
const openMany = (s: Store, n: number) => {
  for (let i = 0; i < n; i++) s = openOver(s, `mine${i}`, `link${i}`, null, START, i + 1).store;
  return s;
};

function box(limit = Infinity) {
  const m = new Map<string, string>();
  return {
    m,
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => {
      if (v.length > limit) throw new Error('QuotaExceededError');
      m.set(k, v);
    },
  };
}

describe('saving', () => {
  it('saves, updates, renames and deletes', () => {
    let s = saveNew(empty, '  Guardian \n rush ', 'a', 1);
    const { id } = s.battles[0];
    expect(s).toMatchObject({ open: id, battles: [{ name: 'Guardian rush', code: 'a', at: 1 }] });
    s = update(s, id, 'b', 2);
    expect(s.battles).toEqual([{ id, name: 'Guardian rush', code: 'b', at: 2 }]);
    s = rename(s, id, 'Rush');
    expect(names(s)).toEqual(['Rush']);
    expect(names(rename(s, id, '  '))).toEqual(['Rush']);
    expect(remove(s, id)).toEqual(empty);
  });
  it('limits names', () => expect(cleanName('x'.repeat(99))).toHaveLength(MAX_NAME));
});

describe('opening over a battle', () => {
  it('keeps an unsaved battle', () => {
    const { store, opened } = openOver(empty, 'mine', 'link', null, START, 5);
    expect(store.battles).toEqual([{ id: opened.kept!.id, name: 'Before shared link', code: 'mine', at: 5, auto: true }]);
    expect(store.open).toBeNull();
  });
  it('names the copy after a saved battle that was opened', () => {
    const s = saveNew(empty, 'Rush', 'rush', 1);
    const { store } = openOver(s, 'mine', 'rush', s.battles[0], START, 5);
    expect(names(store)).toEqual(['Rush', 'Before Rush']);
    expect(store.open).toBe(s.battles[0].id);
  });
  it('makes no copy of the starting battle, a saved one, or the same one', () => {
    const s = saveNew(empty, 'Rush', 'rush', 1);
    for (const [current, next] of [[START, 'link'], ['rush', 'link'], ['link', 'link']]) {
      const { store, opened } = openOver(s, current, next, null, START, 5);
      expect(opened.kept).toBeNull();
      expect(store.battles).toEqual(s.battles);
    }
  });
  it('keeps the newest automatic copies, and every battle the player saved', () => {
    const s = openMany(saveNew(empty, 'Rush', 'rush', 0), 8);
    expect(s.battles.map((b) => b.code)).toEqual(['rush', 'mine3', 'mine4', 'mine5', 'mine6', 'mine7']);
    expect(s.battles.filter((b) => b.auto)).toHaveLength(MAX_AUTO);
  });
  it('leaves a renamed or updated copy out of the limit', () => {
    let s = openMany(empty, 1);
    s = rename(s, s.battles[0].id, 'Mine');
    expect(names(openMany(s, 9))).toContain('Mine');
  });
  it('doesn’t drop the copy being opened', () => {
    const s = openMany(empty, MAX_AUTO), oldest = s.battles[0];
    const { store } = openOver(s, 'other', oldest.code, oldest, START, 99);
    expect(store.battles).toContain(oldest);
    expect(store.battles.map((b) => b.code)).toContain('other');
  });
});

describe('going back', () => {
  it('leaves the list as it was, with copies that had made room', () => {
    const s = openMany(saveNew(empty, 'Rush', 'rush', 0), MAX_AUTO);
    const was = { ...s, open: s.battles[0].id };
    const { store, opened } = openOver(was, 'mine', 'link', null, START, 99);
    expect(opened.dropped).toHaveLength(1);
    const back = goBack(store, opened);
    expect(back.open).toBe(was.open);
    expect(back.battles.map((b) => b.code).sort()).toEqual(was.battles.map((b) => b.code).sort());
  });
  it('leaves a copy that was renamed since', () => {
    const { store, opened } = openOver(empty, 'mine', 'link', null, START, 1);
    expect(names(goBack(rename(store, opened.kept!.id, 'Mine'), opened))).toEqual(['Mine']);
  });
});

describe('storage', () => {
  it('reads the list afresh for every change, as another tab may have written it', () => {
    const b = box();
    changeStore(b, (s) => saveNew(s, 'one', 'a', 1));
    b.m.set(SAVED_KEY, JSON.stringify(saveNew(parseStore(b.m.get(SAVED_KEY)!)!, 'two', 'b', 2)));
    changeStore(b, (s) => saveNew(s, 'three', 'c', 3));
    expect(names(parseStore(b.m.get(SAVED_KEY)!)!)).toEqual(['one', 'two', 'three']);
  });
  it('says when it is full, and changes nothing', () => {
    const b = box(150);
    expect(changeStore(b, (s) => saveNew(s, 'one', 'a', 1))).toBe(true);
    const before = b.m.get(SAVED_KEY);
    expect(changeStore(b, (s) => saveNew(s, 'two', 'b'.repeat(200), 2))).toBe(false);
    expect(b.m.get(SAVED_KEY)).toBe(before);
  });
  it('puts a list it can’t read aside', () => {
    for (const raw of ['{', 'null', '[]', '{"version":1,"battles":[]}', '{"version":3,"battles":[]}']) {
      const b = box();
      b.m.set(SAVED_KEY, raw);
      expect(changeStore(b, (s) => saveNew(s, 'one', 'a', 1))).toBe(true);
      expect(b.m.get(SAVED_ASIDE_KEY)).toBe(raw);
      expect(names(parseStore(b.m.get(SAVED_KEY)!)!)).toEqual(['one']);
    }
  });
  it('keeps entries with something missing', () => {
    const s = parseStore('{"version":2,"battles":[null,{"id":"x","name":"Rush","code":"zz","at":1e99}]}')!;
    expect(s.battles).toEqual([
      { id: 'unreadable-0', name: 'Unnamed battle', code: '', at: 0 },
      { id: 'x', name: 'Rush', code: 'zz', at: 0 },
    ]);
  });
});
