// Add a ship type (player side) or a neutral (neutral defender) to a fleet.
import { useEffect, useState, type Dispatch } from 'react';
import { NEUTRALS } from '../data/neutrals';
import { SHIP_TYPE_NAMES, type ShipType } from '../data/types';
import type { Look } from '../scene/looks';
import { canDrawShips, shipThumbnail, THUMB } from '../scene/thumbnails';
import { addable, sideOf, type Action, type BattleState, type GroupRef, type SideId } from '../state/battle';
import { modelOf } from '../state/toBattle';
import { Sheet } from './Sheet';

interface Props {
  state: BattleState;
  side: SideId;
  /** The fleet's colours. */
  look: Look;
  dispatch: Dispatch<Action>;
  onAdded: (ref: GroupRef) => void;
  onClose: () => void;
}

export function AddSheet({ state, side, look, dispatch, onAdded, onClose }: Props) {
  const sd = sideOf(state, side);
  const [pictures] = useState(canDrawShips);
  const keys = addable(state, side);
  const name = (k: string) => (sd.kind === 'player' ? SHIP_TYPE_NAMES[k as ShipType] : NEUTRALS.find((n) => n.id === k)!.name);
  return (
    <Sheet title="Add ships" onClose={onClose}>
      {keys.length === 0 ? (
        <p className="muted">Every ship type is already in this fleet.</p>
      ) : (
        <div className="choices">
          {keys.map((k) => (
            <button
              key={k}
              className="choice"
              onClick={() => {
                dispatch({ type: 'addGroup', side, key: k });
                onAdded({ side, key: k });
              }}
            >
              {pictures && <ShipPicture model={modelOf(sd.kind === 'player' ? sd.species : null, k)} look={look} />}
              {name(k)}
            </button>
          ))}
        </div>
      )}
    </Sheet>
  );
}

/** Holds its space until the picture is drawn. Decorative: the button's text names the ship. */
function ShipPicture({ model, look }: { model: string; look: Look }) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    shipThumbnail(model, look).then(
      (url) => live && setSrc(url),
      (err) => console.warn(`No picture of ${model}.`, err),
    );
    return () => void (live = false);
  }, [model, look]);
  return (
    <span className="ship-pic" style={{ aspectRatio: `${THUMB.w} / ${THUMB.h}` }}>
      {src && <img src={src} alt="" />}
    </span>
  );
}
