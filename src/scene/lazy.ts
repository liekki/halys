// The 3D scene, three.js included, is most of the app's code, so it is loaded after the blueprint and the odds
// are up. The interface reaches it only through here; importing it any other way would put it back in the main file.
// Loading can fail until the service worker has stored it: on a bad connection, or when a deploy replaces the
// files an open app asks for. Callers must cope.

/** Size of a ship's picture in CSS px, known before it can be drawn. */
export const THUMB = { w: 160, h: 92 };

type Scene = typeof import('./scene');
let scene: Promise<Scene> | null = null;

export function loadScene(): Promise<Scene> {
  return (scene ??= import('./scene').catch((err) => {
    scene = null; // the next caller tries again
    throw err;
  }));
}
