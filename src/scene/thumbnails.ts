// Still pictures of single ships, for the add sheet: the battlefield's models, colours and light rig,
// each ship filling its picture. Drawn once per model and colour by one small offscreen renderer.
import * as THREE from 'three';
import { addRig, aimRig } from './lighting';
import type { Look } from './looks';
import { loadModel } from './models';

/** Picture size in CSS px; drawn at twice that. */
export const THUMB = { w: 160, h: 92 };
const SCALE = 2;
/** Clear space around the ship, as a share of the picture. */
const MARGIN = 0.05;
/** Bow towards the viewer's right, seen from above and in front. */
const YAW = THREE.MathUtils.degToRad(-30);
const PITCH = THREE.MathUtils.degToRad(35);

interface Studio {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  camera: THREE.OrthographicCamera;
}

/** Undefined until first needed; null without WebGL. */
let studio: Studio | null | undefined;

function getStudio(): Studio | null {
  if (studio !== undefined) return studio;
  try {
    const renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true });
    renderer.setSize(THUMB.w * SCALE, THUMB.h * SCALE, false);
    renderer.setClearColor(0x000000, 0);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.15;
    const scene = new THREE.Scene();
    aimRig(addRig(scene), new THREE.Vector3());
    const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 40);
    camera.position.set(0, Math.sin(PITCH) * 20, Math.cos(PITCH) * 20);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();
    studio = { renderer, scene, camera };
  } catch (err) {
    console.warn('No WebGL; showing ship names only.', err);
    studio = null;
  }
  return studio;
}

/** False without WebGL: there are no pictures to wait for. */
export const canDrawShips = () => getStudio() !== null;

/** Fits the camera's frame to the ship as seen from its angle. */
function fit(ship: THREE.Object3D, camera: THREE.OrthographicCamera) {
  const seen = new THREE.Box3(), v = new THREE.Vector3();
  ship.updateMatrixWorld(true);
  ship.traverse((o) => {
    if (!(o instanceof THREE.Mesh)) return;
    const a = o.geometry.attributes.position;
    for (let i = 0; i < a.count; i++) seen.expandByPoint(v.fromBufferAttribute(a, i).applyMatrix4(o.matrixWorld).applyMatrix4(camera.matrixWorldInverse));
  });
  const size = seen.getSize(new THREE.Vector3()), mid = seen.getCenter(new THREE.Vector3());
  const h = Math.max(size.y, size.x * (THUMB.h / THUMB.w)) / (1 - 2 * MARGIN), w = h * (THUMB.w / THUMB.h);
  camera.left = mid.x - w / 2;
  camera.right = mid.x + w / 2;
  camera.bottom = mid.y - h / 2;
  camera.top = mid.y + h / 2;
  camera.updateProjectionMatrix();
}

async function draw(model: string, color: string): Promise<string> {
  const st = getStudio();
  if (!st) throw new Error('No WebGL');
  const proto = await loadModel(model);
  const { renderer, scene, camera } = st;
  if (renderer.getContext().isContextLost()) throw new Error('WebGL context lost');
  const mat = new THREE.MeshStandardMaterial({ color, roughness: 0.5, metalness: 0.35, side: THREE.DoubleSide });
  const ship = proto.holder.clone(true);
  ship.traverse((o) => {
    if (o instanceof THREE.Mesh) o.material = mat;
  });
  ship.quaternion.copy(proto.turn);
  const posed = new THREE.Group();
  posed.rotation.y = YAW;
  posed.add(ship);
  scene.add(posed);
  try {
    fit(posed, camera);
    renderer.render(scene, camera);
    // Read in the same task as the render: the drawing buffer isn't kept after it.
    return renderer.domElement.toDataURL();
  } finally {
    scene.remove(posed);
    mat.dispose();
  }
}

const cache = new Map<string, Promise<string>>();
let queue: Promise<unknown> = Promise.resolve();

/** The ship's picture as a data URL. One is drawn per task, so opening the sheet never stalls. */
export function shipThumbnail(model: string, look: Look): Promise<string> {
  const key = `${model}@${look.color}`;
  let p = cache.get(key);
  if (!p) {
    p = queue.then(() => new Promise((r) => setTimeout(r))).then(() => draw(model, look.color));
    // A failed picture may be tried again, and doesn't hold up the next.
    queue = p.catch(() => cache.delete(key));
    cache.set(key, p);
  }
  return p;
}
