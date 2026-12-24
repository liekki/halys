// The share picture's size and where the battlefield lies in it. The ships and skies in art/ are drawn for these.
import type { View } from '../src/scene/tile.ts';

export const VIEW: View = { W: 1200, H: 630, top: 30, bottom: 10, side: 200, centred: true };
/** Largest scale, in px per scene unit: closer than in the app, so that small battles fill the picture. */
export const MAX_SCALE = 170;
