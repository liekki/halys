// Add a ship type (player side) or a neutral (neutral defender) to a fleet.
import type { Dispatch } from 'react';
import { NEUTRALS } from '../data/neutrals';
import { SHIP_TYPE_NAMES, type ShipType } from '../data/types';
import { addable, sideOf, type Action, type BattleState, type GroupRef, type SideId } from '../state/battle';
import { Sheet } from './Sheet';

interface Props {
  state: BattleState;
  side: SideId;
  dispatch: Dispatch<Action>;
  onAdded: (ref: GroupRef) => void;
  onClose: () => void;
}

export function AddSheet({ state, side, dispatch, onAdded, onClose }: Props) {
  const sd = sideOf(state, side);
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
              {name(k)}
            </button>
          ))}
        </div>
      )}
    </Sheet>
  );
}
