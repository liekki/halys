// Links that hold a battle: /b/<code>, for which the server makes a page with the battle's own link preview (see server/).
// Older links have it after the #, as /#b=<code>, and must keep working.

import type { Problem } from '../state/battleCode';

export const PROBLEM: Record<Problem, string> = {
  damaged: 'This link is damaged or incomplete.',
  newer: 'This link needs a newer version of Halys.',
};

export const linkTo = (code: string) => `${location.origin}/b/${code}`;

/** The battle's code in an address or in pasted text: a link, words around it, or only the code. Null when there's none. */
export function codeIn(text: string): string | null {
  const found = /(?:#b=|\/b\/)([0-9A-Za-z.-]*)/.exec(text)?.[1] ?? /^\s*([0-9A-Za-z.-]+)\s*$/.exec(text)?.[1];
  // A sentence's full stop isn't part of it.
  return found === undefined ? null : found.replace(/[.-]+$/, '');
}

/**
 * Hands over a link; call from a tap. The share menu on touch devices, elsewhere the clipboard. 'show': neither
 * works here, so the link has to be shown.
 */
export async function shareLink(url: string): Promise<'shared' | 'cancelled' | 'copied' | 'show'> {
  if (typeof navigator.share === 'function' && matchMedia('(pointer: coarse)').matches) {
    try {
      await navigator.share({ url });
      return 'shared';
    } catch (e) {
      if ((e as Error).name === 'AbortError') return 'cancelled';
    }
  }
  try {
    await navigator.clipboard.writeText(url);
    return 'copied';
  } catch {
    return 'show'; // refused, or no clipboard (which needs HTTPS)
  }
}
