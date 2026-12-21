// Every ship but the GCDS and the Orbital, by model name (see models.ts).
import type * as THREE from 'three';
import * as draco from './draco';
import * as eridani from './eridani';
import * as exiles from './exiles';
import * as hydran from './hydran';
import * as lyra from './lyra';
import * as magellan from './magellan';
import * as mechanema from './mechanema';
import * as neutral from './neutral';
import * as orion from './orion';
import * as planta from './planta';
import * as rho_indi from './rhoIndi';
import * as terran from './terran';

type Fleet = Partial<Record<'interceptor' | 'cruiser' | 'dreadnought' | 'starbase', () => THREE.Object3D>>;

const FLEETS: Record<string, Fleet> = { eridani, hydran, planta, draco, mechanema, orion, exiles, rho_indi, magellan, lyra };

/** Terran and neutral ships go by their type alone, the others by species and type: "orion-cruiser". */
export const SHIPS: Record<string, () => THREE.Object3D> = {
  ...terran,
  ...neutral,
  ...Object.fromEntries(Object.entries(FLEETS).flatMap(([id, fleet]) => Object.entries(fleet).map(([type, build]) => [`${id}-${type}`, build]))),
};
