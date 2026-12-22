// Installing Saros as an app. Chrome hands over its install dialog as an event, to be shown from a tap;
// Safari on iPhone and iPad has none, so people get the steps instead. Elsewhere nothing is offered.
import { useSyncExternalStore } from 'react';

interface InstallEvent extends Event {
  prompt(): Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

/** How this browser installs the app: its own dialog, by hand, or not at all (or it already runs as one). */
export type InstallWay = 'dialog' | 'ios' | null;

export function installWay(b: { standalone: boolean; ua: string; touchPoints: number; hasDialog: boolean }): InstallWay {
  if (b.standalone) return null;
  if (b.hasDialog) return 'dialog';
  // An iPad calls itself a Mac, but no Mac has a touch screen.
  const ios = /iPhone|iPad|iPod/.test(b.ua) || (/Macintosh/.test(b.ua) && b.touchPoints > 1);
  // Browsers inside other apps can't add to the Home Screen.
  const inApp = /FBAN|FBAV|Instagram|Line\/|GSA\//.test(b.ua);
  return ios && !inApp ? 'ios' : null;
}

const SNOOZE_KEY = 'eclipse-calc/install-declined';
const SNOOZE_MS = 30 * 24 * 60 * 60 * 1000;

/** Whether a "no" given at `declined` (ms, as stored) still holds. */
export const snoozed = (declined: string | null, now: number) => !!declined && now - Number(declined) < SNOOZE_MS;

export function declineInstall() {
  localStorage.setItem(SNOOZE_KEY, String(Date.now()));
}

/** Whether to ask unprompted: on phones and tablets only, and not soon after a "no". */
export const mayAsk = () => matchMedia('(pointer: coarse)').matches && !snoozed(localStorage.getItem(SNOOZE_KEY), Date.now());

let dialog: InstallEvent | null = null;
const listeners = new Set<() => void>();
const setDialog = (e: InstallEvent | null) => {
  dialog = e;
  listeners.forEach((f) => f());
};

/** Call before rendering: Chrome sends the event once, possibly before React has mounted. */
export function listenForInstall() {
  addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault(); // no browser banner on top of ours
    setDialog(e as InstallEvent);
  });
  addEventListener('appinstalled', () => setDialog(null));
}

/** Shows the browser's dialog; call from a tap. An event works only once: Chrome sends a new one if it can ask again. */
export async function showInstallDialog() {
  const e = dialog;
  if (!e) return;
  setDialog(null);
  if ((await e.prompt()).outcome === 'dismissed') declineInstall();
}

const current = (): InstallWay =>
  installWay({
    standalone: matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true,
    ua: navigator.userAgent,
    touchPoints: navigator.maxTouchPoints,
    hasDialog: !!dialog,
  });

export function useInstallWay(): InstallWay {
  return useSyncExternalStore((f) => {
    listeners.add(f);
    return () => void listeners.delete(f);
  }, current);
}
