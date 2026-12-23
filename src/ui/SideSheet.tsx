// Fleet settings: who it is (a species or, for the upper fleet, neutral ships), Antimatter Splitter, Lyra rerolls; plus the
// global expansion switches and a reset.
import type { Dispatch } from 'react';
import { SPECIES } from '../data/blueprints';
import { sideOf, speciesAvailable, type Action, type BattleState, type SideId } from '../state/battle';
import { Undo } from './board/Icons';
import { Sheet } from './Sheet';

interface Props {
  state: BattleState;
  side: SideId;
  dispatch: Dispatch<Action>;
  /** Takes back the last change made here; null when there is none. */
  onUndo: (() => void) | null;
  onClose: () => void;
}

export function SideSheet({ state, side, dispatch, onUndo, onClose }: Props) {
  const sd = sideOf(state, side);
  // A species whose expansion was since switched off stays listed while it is in use.
  const offered = speciesAvailable(state);
  const species = SPECIES.filter((sp) => offered.includes(sp) || (sd.kind === 'player' && sd.species === sp.id));
  const who = sd.kind === 'player' ? sd.species : 'neutral';
  return (
    <Sheet title={side === 'attacker' ? 'Lower fleet' : 'Upper fleet'} onClose={onClose}>
      <div className="who-list" role="radiogroup" aria-label="Who">
        {[...(side === 'defender' ? [{ id: 'neutral', name: 'Neutral ships' }] : []), ...species].map((x) => (
          <button
            key={x.id}
            role="radio"
            aria-checked={who === x.id}
            onClick={() => dispatch(x.id === 'neutral' ? { type: 'setDefenderKind', kind: 'neutral' } : { type: 'setSpecies', side, species: x.id })}
          >
            {x.name}
          </button>
        ))}
      </div>
      <div className="side-note">
        <p className="muted small">
          {sd.kind === 'player' ? "Changing species resets this fleet's blueprints." : 'Neutral ships always defend and use their printed tiles. Add them with +.'}
        </p>
        {onUndo && (
          <button className="undo-here" onClick={onUndo}>
            <Undo />
            Undo
          </button>
        )}
      </div>
      {sd.kind === 'player' && (
        <>
          <label className="field-row check">
            <input
              type="checkbox"
              checked={sd.antimatterSplitter}
              onChange={(e) => dispatch({ type: 'setSideOption', side, option: 'antimatterSplitter', value: e.target.checked })}
            />
            <span>Antimatter Splitter</span>
          </label>
          {sd.species === 'lyra' && (
            <label className="field-row">
              <span>Rerolls (unused Colony Ships)</span>
              <input
                type="number"
                min={0}
                max={6}
                value={sd.rerolls}
                onChange={(e) => dispatch({ type: 'setSideOption', side, option: 'rerolls', value: Number(e.target.value) })}
              />
            </label>
          )}
        </>
      )}
      <h4>Expansions</h4>
      {(['outcasts', 'seekers', 'rift'] as const).map((id) => (
        <label key={id} className="field-row check">
          <input type="checkbox" checked={state.expansions[id]} onChange={(e) => dispatch({ type: 'setExpansion', id, on: e.target.checked })} />
          <span>{{ outcasts: 'Outcasts', seekers: 'Seekers', rift: 'Rift Cannon' }[id]}</span>
        </label>
      ))}
      <button
        className="link danger"
        onClick={() => {
          dispatch({ type: 'reset' });
          onClose();
        }}
      >
        Reset battle
      </button>
    </Sheet>
  );
}
