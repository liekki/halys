// The ready-made art that share pictures are put together from: every ship from both sides in each colour it can
// have, and the sky with the sector for each pair of species. `npm run share-art` draws it into art/ with the app's own 3D scene.
import { SPECIES } from '../src/data/blueprints';
import { NEUTRALS } from '../src/data/neutrals';
import type { SideId } from '../src/state/battle';
import { playerSide } from '../src/state/battle';
import { modelOf } from '../src/state/toBattle';
import { fleetLooks, SPECIES_LOOKS, type Look } from '../src/scene/looks';

/** Where a cropped picture's edges are from the spot on the battle plane under the ship, in px at MAX_SCALE. */
export interface Cut {
  x: number;
  y: number;
  w: number;
  h: number;
}
/** What the formation and the framing need to know about a model, in scene units with the bow towards +x. */
export interface Shape {
  len: number;
  still: boolean;
  reach: { front: number; back: number };
  min: [number, number, number];
  max: [number, number, number];
  /** The part of each exhaust that has to be in view. */
  plumes: [number, number, number][];
}
export interface Art {
  /** What it was drawn from (see scripts/share-art.mjs): a test fails when that has changed since. */
  source: string;
  shapes: Record<string, Shape>;
  ships: Record<string, { hull: Cut; shadow: Cut }>;
}

/** Unpowered ships list to one side or the other. They are nearly grey, so one colour does. */
export type Adrift = 0 | 1;

export const shipArt = (model: string, side: SideId, color: string, adrift: Adrift | null) =>
  `${model}-${side === 'attacker' ? 'up' : 'down'}-${adrift === null ? color.slice(1) : `adrift${adrift}`}`;
export const skyArt = (attacker: string, defender: string | null) => `${attacker}-${defender ?? 'neutral'}`;

export interface ShipJob {
  name: string;
  model: string;
  side: SideId;
  look: Look;
  adrift: Adrift | null;
}

/** All the art there has to be. */
export function allArt(): { ships: ShipJob[]; skies: { name: string; attacker: Look; defender: Look }[] } {
  const ships = new Map<string, ShipJob>();
  const add = (model: string, side: SideId, look: Look, adrift: Adrift | null) => {
    const name = shipArt(model, side, look.color, adrift);
    ships.set(name, { name, model, side, look, adrift });
  };
  const models = (species: string) => Object.keys(playerSide(species).blueprints).map((t) => modelOf(species, t));
  const skies = SPECIES.flatMap(({ id: a }) =>
    [null, ...SPECIES.map((x) => x.id)].map((d) => {
      const looks = fleetLooks(a, d);
      for (const m of models(a)) add(m, 'attacker', looks.attacker, null);
      for (const m of d === null ? NEUTRALS.map((n) => modelOf(null, n.id)) : models(d)) add(m, 'defender', looks.defender, null);
      return { name: skyArt(a, d), ...looks };
    }),
  );
  for (const { id } of SPECIES)
    for (const m of models(id)) for (const side of ['attacker', 'defender'] as const) for (const adrift of [0, 1] as const) add(m, side, SPECIES_LOOKS[id], adrift);
  return { ships: [...ships.values()], skies };
}
