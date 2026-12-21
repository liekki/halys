// Ship models: built in code (ships/), else OBJ files loaded at runtime from /models/ (gitignored,
// `npm run models`), else a simple generated stand-in. Each model comes centred and scaled to its length.
import * as THREE from 'three';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import { toCreasedNormals } from 'three/addons/utils/BufferGeometryUtils.js';
import { ELEVATION } from './camera';
import type { Reach } from './formation';
import { buildGcds } from './gcds';
import { SHIPS } from './ships';

export interface ModelMeta {
  /** File under /models/; null = built in code (`build`) or the stand-in. */
  file: string | null;
  /** Forward direction in model space. */
  fwd: [number, number, number];
  /** Upward direction in model space, where it isn't +y. */
  up?: [number, number, number];
  /** Longest side in scene units. */
  len: number;
  /** Doesn't move: rearmost row, no exhaust. */
  still?: boolean;
  /** Lies flat as on the table, yawed by this many degrees so its arms point diagonally (narrowest across a row). */
  flat?: number;
  /** Degrees about the model's x axis that level a model saved at a slant (with `flat`). */
  level?: number;
  /** Stand-in shape. */
  stand: 'wedge' | 'long' | 'ring';
  /** Builds the model in code (no file): used as is, `fwd` included. */
  build?: () => THREE.Object3D;
}

export const MODELS: Record<string, ModelMeta> = {
  interceptor: { file: 'Interceptor.obj', fwd: [0, 0, 1], len: 0.8, stand: 'wedge' },
  cruiser: { file: 'Cruiser.obj', fwd: [0, 0, -1], len: 1.05, stand: 'long' },
  dreadnought: { file: 'Dreadnought.obj', fwd: [0, 0, 1], len: 1.4, stand: 'long' },
  starbase: { file: 'Starbase.obj', fwd: [0, 0, -1], len: 1.25, still: true, flat: 0, level: 14, stand: 'ring' },
  orbital: { file: null, fwd: [1, 0, 0], len: 1.25, still: true, flat: 45, stand: 'ring' },
  ancient: { file: 'Ancient.obj', fwd: [1, 0, 0], len: 1.1, stand: 'wedge' },
  guardian: { file: 'Guardian.obj', fwd: [-1, 0, 0], len: 1.35, stand: 'long' },
  gcds: { file: null, build: buildGcds, fwd: [1, 0, 0], len: 2.8, still: true, stand: 'long' },
};

/**
 * Ships of the other species that aren't built in code yet (`npm run models`): which way each points in its file. They are as long as
 * the Terran ship of their type, which also stands in for one that is missing.
 */
const B: ModelMeta['fwd'] = [0, 0, -1], F: ModelMeta['fwd'] = [0, 0, 1], L: ModelMeta['fwd'] = [-1, 0, 0], R: ModelMeta['fwd'] = [1, 0, 0];
export const SPECIES_MODELS: Record<string, Pick<ModelMeta, 'fwd' | 'up'>> = {
  'eridani-interceptor': { fwd: B },
  'eridani-cruiser': { fwd: B },
  'eridani-dreadnought': { fwd: B },
  'eridani-starbase': { fwd: B },
  'hydran-interceptor': { fwd: B },
  'hydran-cruiser': { fwd: B },
  'hydran-dreadnought': { fwd: B },
  'hydran-starbase': { fwd: B },
  'planta-interceptor': { fwd: F },
  'planta-cruiser': { fwd: B },
  'planta-dreadnought': { fwd: B },
  'planta-starbase': { fwd: B },
  'draco-interceptor': { fwd: F },
  'draco-cruiser': { fwd: B },
  'draco-dreadnought': { fwd: B },
  'draco-starbase': { fwd: B },
  'mechanema-interceptor': { fwd: F },
  'mechanema-cruiser': { fwd: B },
  'mechanema-dreadnought': { fwd: B },
  'mechanema-starbase': { fwd: B },
  'exiles-interceptor': { fwd: R },
  'exiles-cruiser': { fwd: F },
  'exiles-dreadnought': { fwd: B },
  'rho_indi-interceptor': { fwd: B },
  'rho_indi-cruiser': { fwd: L },
  'rho_indi-starbase': { fwd: B },
  'magellan-interceptor': { fwd: F },
  'magellan-cruiser': { fwd: F },
  'magellan-dreadnought': { fwd: F },
  'magellan-starbase': { fwd: B },
  'lyra-interceptor': { fwd: L },
  // A thin, tall hull: rolled halfway onto its side, so it shows from above.
  'lyra-cruiser': { fwd: L, up: [0, 1, 1] },
  // Stands upright in its file: laid down along its heading.
  'lyra-dreadnought': { fwd: [0, 1, 0], up: L },
  'lyra-starbase': { fwd: B },
};

/** The ship type (or neutral) a model name stands for: "orion-cruiser" -> "cruiser". */
const typeOf = (name: string) => name.slice(name.lastIndexOf('-') + 1);

/** Exhaust plume length, in ship lengths. */
export const PLUME = 0.3;

export interface ModelProto {
  /** Centred, scaled holder; clone it per ship. */
  holder: THREE.Group;
  meta: ModelMeta;
  /** Rotation that turns the model to face +x (or lie flat). */
  turn: THREE.Quaternion;
  /** Engine nozzles in the turned holder's space. */
  nozzles: THREE.Vector3[];
  reach: Reach;
}

const loader = new OBJLoader();
const cache = new Map<string, Promise<ModelProto>>();
const warned = new Set<string>();

function standIn(kind: ModelMeta['stand']): THREE.Object3D {
  const mat = new THREE.MeshStandardMaterial();
  const g = new THREE.Group();
  if (kind === 'ring') {
    g.add(new THREE.Mesh(new THREE.TorusGeometry(0.5, 0.1, 8, 32).rotateX(Math.PI / 2), mat));
    g.add(new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.18, 0.16, 16), mat));
    for (const a of [0, Math.PI / 2]) g.add(new THREE.Mesh(new THREE.BoxGeometry(1, 0.06, 0.08).rotateY(a), mat));
  } else {
    // A low pyramid pointing +x: wider and flatter for 'wedge', longer for 'long'.
    const r = kind === 'wedge' ? 0.42 : 0.3;
    g.add(new THREE.Mesh(new THREE.ConeGeometry(r, 1, 4).rotateY(Math.PI / 4).rotateZ(-Math.PI / 2).scale(1, 0.4, 1), mat));
    g.add(new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.1, r * 1.1).translate(-0.48, 0, 0), mat));
  }
  return g;
}

async function fetchObj(file: string): Promise<THREE.Object3D | null> {
  try {
    const res = await fetch(`${import.meta.env.BASE_URL}models/${file}`);
    const text = res.ok ? await res.text() : '';
    // A dev server answers unknown paths with index.html: only accept what looks like an OBJ.
    if (!/^v\s/m.test(text) || text.trimStart().startsWith('<')) throw new Error('not found');
    return loader.parse(text.replace(/^l .*$/gm, ''));
  } catch {
    if (!warned.has(file)) {
      warned.add(file);
      console.warn(`Model ${file} not found under /models/ (run \`npm run models\`); using another shape.`);
    }
    return null;
  }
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

/** The rotation that turns a model's forward to +x and its up to +y. */
function facing({ fwd, up = [0, 1, 0] }: Pick<ModelMeta, 'fwd' | 'up'>): THREE.Quaternion {
  const x = new THREE.Vector3(...fwd).normalize(), y = new THREE.Vector3(...up).normalize();
  return new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, x.clone().cross(y))).invert();
}

export function loadModel(name: string): Promise<ModelProto> {
  let p = cache.get(name);
  if (!p) {
    p = (async () => {
      const type = typeOf(name), build = name in SHIPS ? SHIPS[name] : undefined;
      const own: Pick<ModelMeta, 'fwd' | 'up'> | undefined = build ? { fwd: R } : SPECIES_MODELS[name];
      if (!own && type !== name) return loadModel(type);
      const base = MODELS[type] ?? MODELS.interceptor;
      const meta0: ModelMeta = own ? { ...base, file: build ? null : `${name}.obj`, build, flat: undefined, level: undefined, ...own } : base;
      const obj = (meta0.file && (await fetchObj(meta0.file))) || meta0.build?.() || null;
      if (own && !obj) return loadModel(type);
      const meta: ModelMeta = obj ? meta0 : { ...meta0, fwd: [1, 0, 0] };
      const model = obj ?? standIn(meta0.stand);
      // The slimmed files have no normals: smooth curves, but keep edges sharp.
      if (own && !build) model.traverse((o) => o instanceof THREE.Mesh && (o.geometry = toCreasedNormals(o.geometry, 0.6)));
      const box = new THREE.Box3().setFromObject(model);
      const size = box.getSize(new THREE.Vector3());
      model.position.sub(box.getCenter(new THREE.Vector3()));
      const holder = new THREE.Group();
      holder.add(model);
      const k = meta.len / Math.max(size.x, size.z, own ? size.y : 0);
      holder.scale.setScalar(k);
      const turn = meta.flat !== undefined
        ? new THREE.Quaternion().setFromEuler(new THREE.Euler(THREE.MathUtils.degToRad(meta.level ?? 0), THREE.MathUtils.degToRad(meta.flat), 0, 'YXZ'))
        : own
          ? facing(own)
          : new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(...meta.fwd).normalize(), new THREE.Vector3(1, 0, 0));
      // Sampled vertices in the holder's space, turned, for finding the engine nozzles and the reach.
      const verts: THREE.Vector3[] = [];
      model.traverse((o) => {
        if (!(o instanceof THREE.Mesh)) return;
        const a = o.geometry.attributes.position;
        for (let i = 0; i < a.count; i += 3)
          verts.push(new THREE.Vector3(a.getX(i), a.getY(i), a.getZ(i)).add(model.position).multiplyScalar(k).applyQuaternion(turn));
      });
      const nozzles = meta.still ? [] : findNozzles(verts, meta.len);
      return { holder, meta, turn, nozzles, reach: reachOf(verts, nozzles, meta.len) };
    })();
    cache.set(name, p);
  }
  return p;
}
