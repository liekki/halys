// Ship models, all built in code: the ships in ships/, the GCDS in gcds.ts, the Orbital here. Each comes
// centred and scaled to its length.
import * as THREE from 'three';
import { ELEVATION } from './camera';
import type { Reach } from './formation';
import { buildGcds } from './gcds';
import { SHIPS } from './ships';

export interface ModelMeta {
  /** Longest side in scene units. */
  len: number;
  /** Doesn't move: rearmost row, no exhaust. */
  still?: boolean;
  /** Lies flat as on the table, yawed by this many degrees so its arms point diagonally (narrowest across a row). */
  flat?: number;
}

/** By ship type; every species' ships are as long as the Terran ones, save those in LENGTHS. */
export const MODELS: Record<string, ModelMeta> = {
  interceptor: { len: 0.8 },
  cruiser: { len: 1.05 },
  dreadnought: { len: 1.4 },
  starbase: { len: 1.25, still: true },
  orbital: { len: 1.25, still: true, flat: 45 },
  ancient: { len: 1.1 },
  guardian: { len: 1.35 },
  gcds: { len: 2.8, still: true },
};

/** Lengths of single models that differ from their type's. */
const LENGTHS: Record<string, number> = {
  // Wider than it is long: at the usual length it would dwarf Orion's narrow cruiser.
  'orion-interceptor': 0.56,
};

/** Builders by model name; bow towards +x. */
const BUILD: Record<string, () => THREE.Object3D> = { ...SHIPS, gcds: buildGcds, orbital: buildOrbital };

/** The ship type (or neutral) a model name stands for: "orion-cruiser" -> "cruiser". */
const typeOf = (name: string) => name.slice(name.lastIndexOf('-') + 1);

/** Exhaust plume length, in ship lengths. */
export const PLUME = 0.3;

export interface ModelProto {
  /** Centred, scaled holder; clone it per ship. */
  holder: THREE.Group;
  meta: ModelMeta;
  /** Yaw of a model that lies flat (see `flat`); none for the rest. */
  turn: THREE.Quaternion;
  /** Engine nozzles in the turned holder's space. */
  nozzles: THREE.Vector3[];
  reach: Reach;
}

const cache = new Map<string, Promise<ModelProto>>();

/** An Orbital: a flat ring with a hub and four spokes. */
function buildOrbital(): THREE.Object3D {
  const mat = new THREE.MeshStandardMaterial();
  const g = new THREE.Group();
  g.add(new THREE.Mesh(new THREE.TorusGeometry(0.5, 0.1, 8, 32).rotateX(Math.PI / 2), mat));
  g.add(new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.18, 0.16, 16), mat));
  for (const a of [0, Math.PI / 2]) g.add(new THREE.Mesh(new THREE.BoxGeometry(1, 0.06, 0.08).rotateY(a), mat));
  return g;
}

/** Rearmost slice of the hull (model turned to face +x), as one or two nozzle points. */
function findNozzles(verts: THREE.Vector3[], len: number): THREE.Vector3[] {
  if (!verts.length) return [];
  const minX = Math.min(...verts.map((v) => v.x));
  const rear = verts.filter((v) => v.x < minX + len * 0.1);
  const zs = rear.map((v) => v.z).sort((a, b) => a - b);
  const y = rear.reduce((t, v) => t + v.y, 0) / rear.length;
  const spread = zs[zs.length - 1] - zs[0];
  const pick = (f: number) => zs[Math.floor(f * (zs.length - 1))];
  // Two tails close together: one flame between them would float in the gap.
  const mid = (zs[0] + zs[zs.length - 1]) / 2;
  const split = spread > len * 0.08 && !zs.some((z) => Math.abs(z - mid) < spread * 0.2);
  return (spread > len * 0.3 || split ? [pick(0.2), pick(0.8)] : [mid]).map((z) => new THREE.Vector3(minX, y, z));
}

/**
 * How far a ship reaches ahead and behind on screen, as distances on the battle plane. Seen from the
 * camera's angle, what is above or below the plane shows further forward or back (which one depends on
 * the fleet's side, so both count), and the exhaust trails behind the nozzles.
 */
export function reachOf(verts: THREE.Vector3[], nozzles: THREE.Vector3[], len: number): Reach {
  const slant = 1 / Math.tan(ELEVATION);
  const reach: Reach = { front: 0, back: 0 };
  for (const v of verts) {
    reach.front = Math.max(reach.front, v.x + Math.abs(v.y) * slant);
    reach.back = Math.max(reach.back, -v.x + Math.abs(v.y) * slant);
  }
  for (const n of nozzles) reach.back = Math.max(reach.back, -n.x + PLUME * len + Math.abs(n.y) * slant);
  return reach;
}

/** A model by name: "orion-cruiser", or the type alone for Terran and neutral ships and for what a species has none of its own of. */
export function loadModel(name: string): Promise<ModelProto> {
  let p = cache.get(name);
  if (!p) {
    p = (async () => {
      const type = typeOf(name);
      if (!(name in BUILD) && type !== name) return loadModel(type);
      const meta = { ...MODELS[type], len: LENGTHS[name] ?? MODELS[type].len }, model = BUILD[name]();
      const box = new THREE.Box3().setFromObject(model);
      const size = box.getSize(new THREE.Vector3());
      model.position.sub(box.getCenter(new THREE.Vector3()));
      const holder = new THREE.Group();
      holder.add(model);
      const k = meta.len / Math.max(size.x, size.y, size.z);
      holder.scale.setScalar(k);
      const turn = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, THREE.MathUtils.degToRad(meta.flat ?? 0), 0));
      const placed = (v: THREE.Vector3) => v.add(model.position).multiplyScalar(k).applyQuaternion(turn);
      // Sampled vertices in the holder's space, turned, for finding the engine nozzles and the reach.
      const verts: THREE.Vector3[] = [];
      model.traverse((o) => {
        if (!(o instanceof THREE.Mesh)) return;
        const a = o.geometry.attributes.position;
        for (let i = 0; i < a.count; i += 3)
          verts.push(placed(new THREE.Vector3(a.getX(i), a.getY(i), a.getZ(i))));
      });
      const engines = model.userData.engines as [number, number, number][] | undefined;
      const nozzles = meta.still ? [] : (engines?.map((p) => placed(new THREE.Vector3(...p))) ?? findNozzles(verts, meta.len));
      return { holder, meta, turn, nozzles, reach: reachOf(verts, nozzles, meta.len) };
    })();
    cache.set(name, p);
  }
  return p;
}
