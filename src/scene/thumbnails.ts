// Still pictures of single ships: the battlefield's models, colours and light rig, each ship filling its
// picture (for the add sheet), or a square icon (for the odds sheet). Drawn once per model and colour by one small offscreen renderer.
import * as THREE from 'three';
import { addRig, aimRig } from './lighting';
import type { Look } from './looks';
import { loadModel } from './models';

/** Picture size in CSS px; drawn at twice that. */
export const THUMB = { w: 160, h: 92 };
const SCALE = 2;
const EXPOSURE = 1.15;
/** Icons of dark hulls are lit up to this much more, or they'd be lost at their size. */
const DARK_BOOST = 2;
/** Clear space around the ship, as a share of the picture. */
const MARGIN = 0.05;
interface Shot {
  /** Drawn px. */
  w: number;
  h: number;
  /** Degrees the bow is turned from the viewer's right towards them. */
  yaw: number;
}
const PICTURE: Shot = { w: THUMB.w * SCALE, h: THUMB.h * SCALE, yaw: 30 };
/** Turned further towards the viewer, so that long ships fill a square too. */
const ICON: Shot = { w: 108, h: 108, yaw: 55 };
/** Seen from above. */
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
    renderer.setClearColor(0x000000, 0);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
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

/** Fits the camera's frame, `aspect` times as wide as high, to the ship as seen from its angle. */
function fit(ship: THREE.Object3D, camera: THREE.OrthographicCamera, aspect: number) {
  const seen = new THREE.Box3(), v = new THREE.Vector3();
  ship.updateMatrixWorld(true);
  ship.traverse((o) => {
    if (!(o instanceof THREE.Mesh)) return;
    const a = o.geometry.attributes.position;
    for (let i = 0; i < a.count; i++) seen.expandByPoint(v.fromBufferAttribute(a, i).applyMatrix4(o.matrixWorld).applyMatrix4(camera.matrixWorldInverse));
  });
  const size = seen.getSize(new THREE.Vector3()), mid = seen.getCenter(new THREE.Vector3());
  const h = Math.max(size.y, size.x / aspect) / (1 - 2 * MARGIN), w = h * aspect;
  camera.left = mid.x - w / 2;
  camera.right = mid.x + w / 2;
  camera.bottom = mid.y - h / 2;
  camera.top = mid.y + h / 2;
  camera.updateProjectionMatrix();
}

async function draw(model: string, color: string, icon: boolean): Promise<string> {
  const shot = icon ? ICON : PICTURE;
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
  posed.rotation.y = -THREE.MathUtils.degToRad(shot.yaw);
  posed.add(ship);
  scene.add(posed);
  try {
    fit(posed, camera, shot.w / shot.h);
    const { r, g, b } = mat.color; // linear
    const boost = icon ? THREE.MathUtils.clamp(0.2 / (0.2126 * r + 0.7152 * g + 0.0722 * b), 1, DARK_BOOST) : 1;
    renderer.toneMappingExposure = EXPOSURE * boost;
    renderer.setSize(shot.w, shot.h, false);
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

/** The ship's picture, or its icon, as a data URL. One is drawn per task, so opening the sheet never stalls. */
export function shipThumbnail(model: string, look: Look, icon = false): Promise<string> {
  const key = `${model}@${look.color}${icon ? ' icon' : ''}`;
  let p = cache.get(key);
  if (!p) {
    p = queue.then(() => new Promise((r) => setTimeout(r))).then(() => draw(model, look.color, icon));
    // A failed picture may be tried again, and doesn't hold up the next.
    queue = p.catch(() => cache.delete(key));
    cache.set(key, p);
  }
  return p;
}
