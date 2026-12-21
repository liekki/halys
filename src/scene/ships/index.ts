// Ships built in code, by model name. One that isn't here yet is loaded from /models/ (see models.ts).
import type * as THREE from 'three';
import * as orion from './orion';

export const SHIPS: Record<string, () => THREE.Object3D> = {
  'orion-interceptor': orion.interceptor,
  'orion-cruiser': orion.cruiser,
  'orion-dreadnought': orion.dreadnought,
  'orion-starbase': orion.starbase,
};
