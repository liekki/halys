import { describe, expect, it } from 'vitest';
import { defaultBattle, openGroup, reduce } from '../src/state/battle';
import { installOffer, installWay } from '../src/ui/install';

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 Version/26.0 Mobile/15E148 Safari/604.1';
const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/26.0 Safari/605.1.15';
const ANDROID = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 Chrome/143.0.0.0 Mobile Safari/537.36';
const WINDOWS = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/143.0.0.0 Safari/537.36';
const MAC_CHROME = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/143.0.0.0 Safari/537.36';
const way = (ua: string, o: Partial<Parameters<typeof installWay>[0]> = {}) => installWay({ ua, standalone: false, touchPoints: 5, hasDialog: false, ...o });

describe('installing', () => {
  it('uses the browser dialog when there is one, and the steps on iPhone and iPad', () => {
    expect(way(ANDROID, { hasDialog: true })).toBe('dialog');
    expect(way(IPHONE)).toBe('ios');
    expect(way(MAC)).toBe('ios'); // an iPad
  });
  it('offers nothing in the installed app or where it cannot be installed', () => {
    expect(way(ANDROID, { hasDialog: true, standalone: true })).toBeNull();
    expect(way(IPHONE, { standalone: true })).toBeNull();
    expect(way(ANDROID)).toBeNull();
    expect(way(MAC, { touchPoints: 0 })).toBeNull();
    expect(way(IPHONE + ' Instagram 300.0')).toBeNull();
  });
  it('offers nothing on a desktop, even with a dialog or a touch screen', () => {
    expect(way(WINDOWS, { hasDialog: true, touchPoints: 0 })).toBeNull();
    expect(way(WINDOWS, { hasDialog: true, touchPoints: 10 })).toBeNull();
    expect(way(MAC_CHROME, { hasDialog: true, touchPoints: 0 })).toBeNull();
  });
  it('asks until a "no", then leaves the button', () => {
    expect(installOffer('dialog', false)).toBe('ask');
    expect(installOffer('ios', false)).toBe('ask');
    expect(installOffer('dialog', true)).toBe('button');
    expect(installOffer('ios', true)).toBe('button');
    expect(installOffer(null, false)).toBeNull();
    expect(installOffer(null, true)).toBeNull();
  });
});

describe('the open blueprint', () => {
  it('is the picked group while it exists, even at 0 ships, else the first with ships', () => {
    const s = defaultBattle(), cruiser = { side: 'attacker', key: 'cruiser' } as const, first = { side: 'attacker', key: 'interceptor' };
    expect(openGroup(s, null)).toEqual(first);
    const none = reduce(s, { type: 'setCount', ref: cruiser, count: 0 });
    expect(openGroup(none, cruiser)).toEqual(cruiser);
    expect(openGroup(reduce(none, { type: 'prune' }), cruiser)).toEqual(first);
  });
});
