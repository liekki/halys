// The battles kept on this device, besides the open one. Each is a copy: edits to the open battle don't
// touch it. Every change reads the list afresh, so that two open tabs don't undo each other's.

/** A saved battle, as `encodeBattle` wrote it. */
export interface Saved {
  id: string;
  name: string;
  code: string;
  /** When it was saved, in ms. */
  at: number;
  /** Kept by Halys when another battle was opened over it, not saved by the player. */
  auto?: true;
}

export interface Store {
  /** 1 had codes that are no longer read. */
  version: 2;
  /** The saved battle last opened or saved. */
  open: string | null;
  battles: Saved[];
}

export const SAVED_KEY = 'eclipse-calc/battles';
/** Where a list that couldn't be read is kept. */
export const SAVED_ASIDE_KEY = SAVED_KEY + '/set-aside';
export const MAX_NAME = 60;
/** How many automatic copies are kept. */
export const MAX_AUTO = 5;

type Box = Pick<Storage, 'getItem' | 'setItem'>;

export const cleanName = (name: string) => name.trim().replace(/\s+/g, ' ').slice(0, MAX_NAME).trim();

/** The list in stored text; null when it can't be read. An entry with something missing stays, as far as it goes. */
export function parseStore(raw: string | null): Store | null {
  if (raw === null) return { version: 2, open: null, battles: [] };
  try {
    const s = JSON.parse(raw) as Partial<Store> | null;
    if (s?.version !== 2 || !Array.isArray(s.battles)) return null;
    const battles = (s.battles as unknown[]).map((x, i): Saved => {
      const b = (typeof x === 'object' && x ? x : {}) as Partial<Record<keyof Saved, unknown>>;
      return {
        id: typeof b.id === 'string' ? b.id : `unreadable-${i}`,
        name: (typeof b.name === 'string' && cleanName(b.name)) || 'Unnamed battle',
        code: typeof b.code === 'string' ? b.code : '',
        // Any other number is not a date.
        at: typeof b.at === 'number' && Math.abs(b.at) <= 8.64e15 ? b.at : 0,
        ...(b.auto === true && { auto: true }),
      };
    });
    return { version: 2, open: typeof s.open === 'string' ? s.open : null, battles };
  } catch {
    return null;
  }
}

/** Changes the stored list. False, with nothing changed, when it can't be written. */
export function changeStore(box: Box, change: (s: Store) => Store): boolean {
  try {
    const raw = box.getItem(SAVED_KEY), store = parseStore(raw);
    if (!store) box.setItem(SAVED_ASIDE_KEY, raw!);
    box.setItem(SAVED_KEY, JSON.stringify(change(store ?? parseStore(null)!)));
    return true;
  } catch {
    return false; // full, or not allowed
  }
}

const newId = () => Math.random().toString(36).slice(2, 12);
const without = (s: Store, id: string) => s.battles.filter((b) => b.id !== id);

export function saveNew(s: Store, name: string, code: string, at: number): Store {
  const id = newId();
  return { ...s, open: id, battles: [...s.battles, { id, name: cleanName(name) || 'Unnamed battle', code, at }] };
}

/** Puts the open battle in place of a saved one, which then counts as the player's own. */
export function update(s: Store, id: string, code: string, at: number): Store {
  return { ...s, open: id, battles: s.battles.map((b) => (b.id === id ? { id, name: b.name, code, at } : b)) };
}

export function rename(s: Store, id: string, name: string): Store {
  return { ...s, battles: s.battles.map((b) => (b.id === id ? { id, name: cleanName(name) || b.name, code: b.code, at: b.at } : b)) };
}

export function remove(s: Store, id: string): Store {
  return { ...s, open: s.open === id ? null : s.open, battles: without(s, id) };
}

/** What opening a battle did to the list, for `goBack`. */
export interface Opened {
  /** The automatic copy made of the battle that was open. */
  kept: Saved | null;
  /** The oldest automatic copies, gone to make room for it. */
  dropped: Saved[];
  /** What `open` was. */
  wasOpen: string | null;
}

/**
 * Opens another battle: `target` is the saved one, or null for a link. The battle that was open (`current`) is
 * kept as an automatic copy, unless it's saved already, nothing but the starting battle, or the same one.
 */
export function openOver(s: Store, current: string, next: string, target: Saved | null, starting: string, at: number): { store: Store; opened: Opened } {
  const opened: Opened = { kept: null, dropped: [], wasOpen: s.open };
  let battles = s.battles;
  if (current !== next && current !== starting && !battles.some((b) => b.code === current)) {
    opened.kept = { id: newId(), name: cleanName(target ? `Before ${target.name}` : 'Before shared link'), code: current, at, auto: true };
    battles = [...battles, opened.kept];
    // The one being opened doesn't go: it would be in the list no more.
    const autos = battles.filter((b) => b.auto && b.id !== target?.id && b !== opened.kept).sort((a, b) => b.at - a.at);
    opened.dropped = autos.slice(MAX_AUTO - 1);
    battles = battles.filter((b) => !opened.dropped.includes(b));
  }
  return { store: { ...s, open: target?.id ?? null, battles }, opened };
}

/** Takes back `openOver`: the battle is open again, so its copy goes, unless the player has made it their own. */
export function goBack(s: Store, { kept, dropped, wasOpen }: Opened): Store {
  const battles = s.battles.filter((b) => !(b.id === kept?.id && b.auto));
  return { ...s, open: wasOpen, battles: [...battles, ...dropped.filter((d) => !battles.some((b) => b.id === d.id))] };
}
