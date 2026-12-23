// Species and ship, told by the strip above a blueprint: the ship's silhouette, its name and its class.
// Tiles never cover it, and it is the only thing that differs between some species. Trained by ml/species.py.
import type { ShipType } from '../data/types';
import { cutOut, type Homography, type Rgba } from './geometry';
import { classify, type Model } from './model';

/** What the strip says, as far as it is sure. */
export interface Strip {
  species: string | null;
  ship: ShipType | null;
}

/** Below this chance it says nothing. Above it, it was never wrong on board photos held back from training or on real scans. */
export const STRIP_SURE = 0.8;

/** Adds up the chances of the model's answers ("terran-union/cruiser") that share a species, or a ship. */
function surest(found: { part: string | null; chance: number }[], of: (name: string) => string): { is: string | null; chance: number } {
  const sums = new Map<string | null, number>();
  for (const { part, chance } of found) {
    const k = part === null ? null : of(part);
    sums.set(k, (sums.get(k) ?? 0) + chance);
  }
  const [is, chance] = [...sums].sort((a, b) => b[1] - a[1])[0];
  return { is, chance };
}

/** Reads the strip by each outline and believes the surest. */
export function readStrip(photo: Rgba, outlines: Homography[], model: Model): Strip {
  const [x, y, w, h] = model.view!, names = model.names.map((n) => (n === 'empty' ? null : n));
  const all = outlines.map((o) => {
    const found = classify(cutOut(photo, o, x, y, w, h, model.width, model.height), model, names);
    // The six Terran boards are one species here.
    return { species: surest(found, (n) => n.split('/')[0].split('-')[0]), ship: surest(found, (n) => n.split('/')[1]) };
  });
  const best = (k: 'species' | 'ship') => {
    const top = all.map((a) => a[k]).filter((a) => a.is !== null).sort((a, b) => b.chance - a.chance)[0];
    return top && top.chance >= STRIP_SURE ? top.is : null;
  };
  return { species: best('species'), ship: best('ship') as ShipType | null };
}
