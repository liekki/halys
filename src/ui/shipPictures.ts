// Whether there are pictures of ships to show: not without WebGL, nor when the 3D scene can't be loaded.
import { useLayoutEffect, useState } from 'react';
import { loadScene } from '../scene/lazy';

/** The last answer; until there is one, room is kept for pictures. */
let known = true;

export function useShipPictures(): boolean {
  const [can, setCan] = useState(known);
  // A layout effect: with the scene loaded, the answer comes before anything is painted.
  useLayoutEffect(() => {
    let live = true;
    void loadScene()
      .then((s) => s.canDrawShips(), () => false)
      .then((yes) => {
        known = yes;
        if (live) setCan(yes);
      });
    return () => void (live = false);
  }, []);
  return can;
}
