// Add a ship type (player side) or a neutral (neutral defender) to a fleet.
import { useState, type Dispatch } from 'react';
import { newBlueprint, toProfile } from '../blueprint/stats';
import { NEUTRALS } from '../data/neutrals';
import { SHIP_TYPE_NAMES, type ShipType } from '../data/types';
import type { Look } from '../scene/looks';
import { canDrawShips } from '../scene/thumbnails';
import { addable, sideOf, type Action, type BattleState, type GroupRef, type SideId } from '../state/battle';
import { modelOf } from '../state/toBattle';
import { Tally } from './board/Tally';
import { Sheet } from './Sheet';
import { ShipPicture } from './ShipPicture';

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
  return (
    <Sheet title="Add ships" onClose={onClose}>
      {keys.length === 0 ? (
        <p className="muted">Every ship type is already in this fleet.</p>
      ) : (
        <div className="choices">
          {keys.map((k) => {
            // A player's ship shows its species' printed blueprint, even if this one has been edited.
            const { name, profile } =
              sd.kind === 'player'
                ? { name: SHIP_TYPE_NAMES[k as ShipType], profile: toProfile(newBlueprint(sd.species, k as ShipType)) }
                : NEUTRALS.find((n) => n.id === k)!;
            return (
              <button
                key={k}
                className="choice"
                onClick={() => {
                  dispatch({ type: 'addGroup', side, key: k });
                  onAdded({ side, key: k });
                }}
              >
                {pictures && <ShipPicture model={modelOf(sd.kind === 'player' ? sd.species : null, k)} look={look} />}
                {name}
                <Tally s={profile} />
              </button>
            );
          })}
        </div>
      )}
    </Sheet>
  );
}
