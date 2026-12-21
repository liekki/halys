import { useCallback, useEffect, useMemo, useReducer, useState } from 'react';
import { Battlefield } from '../scene/Battlefield';
import { fleetLooks } from '../scene/looks';
import { SPECIES } from '../data/blueprints';
import { countOf, loadBattle, reduce, sameRef, STORAGE_KEY, type GroupRef, type NeutralSide, type PlayerShip, type PlayerSide, type SideId } from '../state/battle';
import { groupInfos, toBattle } from '../state/toBattle';
import { AddSheet } from './AddSheet';
import { BlueprintPanel } from './BlueprintPanel';
import { NeutralCard } from './NeutralCard';
import { OddsBar } from './OddsBar';
import { OddsSheet } from './OddsSheet';
import { SideSheet } from './SideSheet';
import { useSolver } from './useSolver';

type SheetState = { kind: 'odds' } | { kind: 'add'; side: SideId } | { kind: 'side'; side: SideId } | null;

export default function App() {
  const [state, dispatch] = useReducer(reduce, null, () => loadBattle(localStorage.getItem(STORAGE_KEY)));
  const [selected, setSelected] = useState<GroupRef | null>(null);
  const [sheet, setSheet] = useState<SheetState>(null);

  useEffect(() => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  }, [state]);

  // A group that no longer exists (species change, reset) can't stay selected, even if it comes back.
  const sel = selected && countOf(state, selected) !== undefined ? selected : null;
  if (selected && !sel) setSelected(null);

  /** Selecting another group (or none) dismisses the panel: a group left at 0 ships goes. */
  const select = useCallback(
    (ref: GroupRef | null) => {
      if (sel && !sameRef(sel, ref) && countOf(state, sel) === 0) dispatch({ type: 'prune' });
      setSelected(ref);
    },
    [sel, state],
  );

  const looks = fleetLooks(state.attacker.species, state.defender.kind === 'neutral' ? null : state.defender.species);
  const colors = { attacker: looks.attacker.glow, defender: looks.defender.glow };
  const nameOf = (sd: PlayerSide | NeutralSide) => (sd.kind === 'neutral' ? 'Neutrals' : SPECIES.find((x) => x.id === sd.species)!.name);
  const names = { attacker: nameOf(state.attacker), defender: nameOf(state.defender) };
  const groups = useMemo(() => ({ attacker: groupInfos(state, 'attacker'), defender: groupInfos(state, 'defender') }), [state]);
  const built = useMemo(() => toBattle(state), [state]);
  const { status, last } = useSolver(built);

  const side = sel ? (sel.side === 'attacker' ? state.attacker : state.defender) : null;

  return (
    <div className="app">
      <Battlefield
        attacker={{ look: looks.attacker, groups: groups.attacker }}
        defender={{ look: looks.defender, groups: groups.defender }}
        selected={sel}
        onSelect={select}
        onAdd={(s) => setSheet({ kind: 'add', side: s })}
      >
        <OddsBar status={status} last={last?.result ?? null} colors={colors} names={names} onOpen={() => setSheet({ kind: 'odds' })} onSide={(s) => setSheet({ kind: 'side', side: s })} />
      </Battlefield>
      <section id="editor" className={sel ? '' : 'empty'}>
        {sel && side?.kind === 'player' && (
          <BlueprintPanel key={sel.side + sel.key} state={state} refG={sel} bp={side.blueprints[sel.key as PlayerShip]!} dispatch={dispatch} />
        )}
        {sel && side?.kind === 'neutral' && <NeutralCard key={sel.side + sel.key} state={state} refG={sel} dispatch={dispatch} />}
        {!sel && <div className="hint">Tap a group of ships to open its blueprint</div>}
      </section>
      {sheet?.kind === 'odds' && last && <OddsSheet result={last.result} ms={last.ms} built={last.built} colors={colors} onClose={() => setSheet(null)} />}
      {sheet?.kind === 'add' && (
        <AddSheet
          state={state}
          side={sheet.side}
          dispatch={dispatch}
          onAdded={(ref) => {
            setSheet(null);
            select(ref);
          }}
          onClose={() => setSheet(null)}
        />
      )}
      {sheet?.kind === 'side' && <SideSheet state={state} side={sheet.side} dispatch={dispatch} onClose={() => setSheet(null)} />}
    </div>
  );
}
