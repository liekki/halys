// Development only: sends an accepted scan to `npm run dev:phone`, which saves it as a test photo.
// Calls are behind import.meta.env.DEV, so the built site has none of this and photos stay on the phone.
import type { Point, Rgba } from '../../scan/geometry';
import type { Draft } from './useScan';

/** `chosen` is the species picked in the app; the user may have corrected it to `species` in the review. */
export async function saveScan(chosen: string, species: string, shipType: string, photo: Rgba, corners: Point[], draft: Draft) {
  const c = document.createElement('canvas');
  c.width = photo.width;
  c.height = photo.height;
  c.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(photo.data), photo.width, photo.height), 0, 0);
  const body = { species, chosen, shipType, width: photo.width, height: photo.height, corners, read: draft.read, accepted: draft.slots, photo: c.toDataURL('image/jpeg', 0.95) };
  try {
    const r = await fetch('/__scan', { method: 'POST', body: JSON.stringify(body) });
    if (!r.ok) throw new Error(`the server answered ${r.status}`);
  } catch (e) {
    alert(`This scan wasn’t saved on the Mac: ${e instanceof Error ? e.message : String(e)}`);
  }
}
