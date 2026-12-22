// Installing Halys as an app, offered on phones and tablets only. Chrome on Android hands over its install
// dialog as an event, to be shown from a tap; iPhone and iPad have none, so people get the steps instead.
import { useSyncExternalStore } from 'react';

interface InstallEvent extends Event {
  prompt(): Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

/** How this browser installs the app: its own dialog, by hand, or not at all (or it already runs as one). */
export type InstallWay = 'dialog' | 'ios' | null;

export function installWay(b: { standalone: boolean; ua: string; touchPoints: number; hasDialog: boolean }): InstallWay {
  if (b.standalone) return null;
  // Desktop browsers have the dialog too, but there it's left to their own menus.
  if (b.hasDialog && /Android/.test(b.ua)) return 'dialog';
  // An iPad calls itself a Mac, but no Mac has a touch screen.
  const ios = /iPhone|iPad|iPod/.test(b.ua) || (/Macintosh/.test(b.ua) && b.touchPoints > 1);
  // Browsers inside other apps can't add to the Home Screen.
  const inApp = /FBAN|FBAV|Instagram|Line\/|GSA\//.test(b.ua);
  return ios && !inApp ? 'ios' : null;
}

/** What to show: the sheet asks once, and after a "no" the button under the logo stays instead. */
export const installOffer = (way: InstallWay, declined: boolean): 'ask' | 'button' | null => way && (declined ? 'button' : 'ask');

let dialog: InstallEvent | null = null;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((f) => f());
const subscribe = (f: () => void) => {
  listeners.add(f);
  return () => void listeners.delete(f);
};
const setDialog = (e: InstallEvent | null) => {
  dialog = e;
  notify();
};

const DECLINED_KEY = 'eclipse-calc/install-declined';
const hasDeclined = () => localStorage.getItem(DECLINED_KEY) !== null;

export function declineInstall() {
  localStorage.setItem(DECLINED_KEY, String(Date.now()));
  notify();
}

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
  return useSyncExternalStore(subscribe, current);
}

/** Whether installing was ever turned down in this browser. */
export function useInstallDeclined(): boolean {
  return useSyncExternalStore(subscribe, hasDeclined);
}
