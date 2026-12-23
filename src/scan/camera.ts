// The phone's camera and tilt sensor, and turning what they give into a photo to read.
import { upFromAngles, type Rgba, type Vec3 } from './geometry';

/** Assumed field of view along the picture's long side; browsers don't report the real one. */
export const FOV = 67;
/** Without a tilt sensor the outline is drawn for this angle. */
export const DEFAULT_TILT = 30;
const MAX_SIDE = 2560; // plenty for tile print, and kind to the phone's memory
const LIVE_SIDE = 1280; // still above the readers' own size for a slot, and quick to copy

type AskingEvent = typeof DeviceOrientationEvent & { requestPermission?: () => Promise<string> };

/** iPhones ask before giving tilt, and only within a tap: call this straight from the click. */
export function askForMotion(): Promise<boolean> {
  const E = window.DeviceOrientationEvent as AskingEvent | undefined;
  if (!E) return Promise.resolve(false);
  return E.requestPermission ? E.requestPermission().then((r) => r === 'granted', () => false) : Promise.resolve(true);
}

/** Calls back with the smoothed "up" direction in screen axes. Returns a stop function. */
export function watchTilt(onUp: (up: Vec3) => void): () => void {
  let up: Vec3 | null = null;
  const on = (e: DeviceOrientationEvent) => {
    if (e.beta === null || e.gamma === null) return;
    const now = upFromAngles(e.beta, e.gamma, screen.orientation?.angle ?? 0), was = up;
    const mix = was ? (now.map((v, i) => was[i] * 0.75 + v * 0.25) as Vec3) : now, l = Math.hypot(...mix) || 1;
    up = mix.map((v) => v / l) as Vec3;
    onUp(up);
  };
  addEventListener('deviceorientation', on);
  return () => removeEventListener('deviceorientation', on);
}

export async function openCamera(): Promise<MediaStream> {
  if (!navigator.mediaDevices?.getUserMedia) throw new Error('This browser gives no access to the camera here.');
  try {
    return await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 3840 }, height: { ideal: 2160 } } });
  } catch (e) {
    const name = e instanceof DOMException ? e.name : '';
    throw new Error(name === 'NotAllowedError' ? 'Camera access is off for this app.' : name === 'NotFoundError' ? 'No camera was found.' : 'The camera didn’t open.', { cause: e });
  }
}

function pixels(source: CanvasImageSource, width: number, height: number, most = MAX_SIDE, c = document.createElement('canvas')): { photo: Rgba; scale: number } {
  const scale = Math.min(1, most / Math.max(width, height));
  c.width = Math.round(width * scale);
  c.height = Math.round(height * scale);
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(source, 0, 0, c.width, c.height);
  const { data } = ctx.getImageData(0, 0, c.width, c.height);
  return { photo: { data, width: c.width, height: c.height }, scale };
}

/** The current video frame; `scale` is photo pixels per video pixel. */
export const photoFromVideo = (v: HTMLVideoElement) => pixels(v, v.videoWidth, v.videoHeight);
/** The same, smaller, for reading the live picture. `canvas` is reused from frame to frame. */
export const frameFromVideo = (v: HTMLVideoElement, canvas: HTMLCanvasElement) => pixels(v, v.videoWidth, v.videoHeight, LIVE_SIDE, canvas);

export async function photoFromFile(file: File): Promise<Rgba> {
  const img = await createImageBitmap(file, { imageOrientation: 'from-image' });
  try {
    return pixels(img, img.width, img.height).photo;
  } finally {
    img.close();
  }
}
