// Still pictures of one ship in its fleet's colour. Decorative: the text beside them names the ship.
import { useEffect, useState } from 'react';
import { loadScene, THUMB } from '../scene/lazy';
import type { Look } from '../scene/looks';

/** Null until it is drawn. */
function usePicture(model: string, look: Look, icon: boolean) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    loadScene().then((s) => s.shipThumbnail(model, look, icon)).then(
      (url) => live && setSrc(url),
      (err) => console.warn(`No picture of ${model}.`, err),
    );
    return () => void (live = false);
  }, [model, look, icon]);
  return src;
}

/** The whole ship. Holds its space until drawn. */
export function ShipPicture({ model, look }: { model: string; look: Look }) {
  const src = usePicture(model, look, false);
  return (
    <span className="ship-pic" style={{ aspectRatio: `${THUMB.w} / ${THUMB.h}` }}>
      {src && <img src={src} alt="" />}
    </span>
  );
}

/** The whole ship in a small square, framed in the side's colour. */
export function ShipIcon({ model, look }: { model: string; look: Look }) {
  const src = usePicture(model, look, true);
  return (
    <span className="ship-icon" style={{ '--c': look.glow } as React.CSSProperties}>
      {src && <img src={src} alt="" />}
    </span>
  );
}
