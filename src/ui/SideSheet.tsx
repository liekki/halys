// Fleet settings: species, Antimatter Splitter, Lyra rerolls, player or neutral opponent; plus the
// global expansion switches and a reset.
import type { Dispatch } from 'react';
import { sideOf, speciesAvailable, type Action, type BattleState, type SideId } from '../state/battle';
import { Sheet } from './Sheet';

interface Props {
  state: BattleState;
  side: SideId;
  dispatch: Dispatch<Action>;
  onClose: () => void;
}

export function SideSheet({ state, side, dispatch, onClose }: Props) {
  const sd = sideOf(state, side);
  const species = speciesAvailable(state);
  return (
    <Sheet title={side === 'attacker' ? 'Lower fleet' : 'Upper fleet'} onClose={onClose}>
      {side === 'defender' && (
        <div className="seg" role="radiogroup" aria-label="Opponent">
          {(['player', 'neutral'] as const).map((k) => (
            <button key={k} role="radio" aria-checked={sd.kind === k} className={sd.kind === k ? 'on' : ''} onClick={() => dispatch({ type: 'setDefenderKind', kind: k })}>
              {k === 'player' ? 'Player' : 'Neutral ships'}
            </button>
          ))}
        </div>
      )}
      {sd.kind === 'player' ? (
        <>
          <label className="field-row">
            <span>Species</span>
            <select value={sd.species} onChange={(e) => dispatch({ type: 'setSpecies', side, species: e.target.value })}>
              {species.some((s) => s.id === sd.species) ? null : <option value={sd.species}>{sd.species}</option>}
              {species.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </label>
          <p className="muted small">Changing species resets this fleet's blueprints.</p>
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
      ) : (
        <p className="muted small">Neutral ships always defend and use their printed tiles. Add them with +.</p>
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
          if (confirm('Reset both fleets to the starting battle?')) {
            dispatch({ type: 'reset' });
            onClose();
          }
        }}
      >
        Reset battle
      </button>
    </Sheet>
  );
}
