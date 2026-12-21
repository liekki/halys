// Ships built in code, by model name. One that isn't here yet is loaded from /models/ (see models.ts).
import type * as THREE from 'three';
import * as eridani from './eridani';
import * as magellan from './magellan';
import * as mechanema from './mechanema';
import * as orion from './orion';
import * as rho_indi from './rhoIndi';
import * as terran from './terran';

type Fleet = Partial<Record<'interceptor' | 'cruiser' | 'dreadnought' | 'starbase', () => THREE.Object3D>>;

const FLEETS: Record<string, Fleet> = { eridani, mechanema, orion, rho_indi, magellan };

/** Terran ships go by their type alone, the others by species and type: "orion-cruiser". */
export const SHIPS: Record<string, () => THREE.Object3D> = {
  ...terran,
  ...Object.fromEntries(Object.entries(FLEETS).flatMap(([id, fleet]) => Object.entries(fleet).map(([type, build]) => [`${id}-${type}`, build]))),
};
