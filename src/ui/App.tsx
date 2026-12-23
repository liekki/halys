import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { Battlefield } from '../scene/Battlefield';
import { fleetLooks } from '../scene/looks';
import { SPECIES } from '../data/blueprints';
import { countOf, loadBattle, openGroup, sameRef, STORAGE_KEY, type GroupRef, type NeutralSide, type PlayerShip, type PlayerSide, type SideId } from '../state/battle';
import { lastStep, newHistory, reduceHistory } from '../state/history';
import { groupInfos, toBattle } from '../state/toBattle';
import { AddSheet } from './AddSheet';
import { BlueprintPanel } from './BlueprintPanel';
import { InstallSheet } from './InstallSheet';
import { installOffer, showInstallDialog, useInstallDeclined, useInstallWay } from './install';
import { NeutralCard } from './NeutralCard';
import { OddsBar } from './OddsBar';
import { OddsSheet } from './OddsSheet';
import { SideSheet } from './SideSheet';
import { applyUpdate, useUpdateReady } from './update';
import { useSolver } from './useSolver';

type SheetState = { kind: 'odds' } | { kind: 'add'; side: SideId } | { kind: 'side'; side: SideId; /** Steps made before it opened. */ since: number } | { kind: 'install' } | null;

/** Pause before offering to install, so the battle is seen first. */
const ASK_AFTER = 1000;

export default function App() {
  const [history, dispatch] = useReducer(reduceHistory, null, () => newHistory(loadBattle(localStorage.getItem(STORAGE_KEY))));
  const state = history.battle, step = lastStep(history);
  const [selected, setSelected] = useState<GroupRef | null>(null);
  const install = useInstallWay();
  const offer = installOffer(install, useInstallDeclined());
  const updateReady = useUpdateReady();
  const asked = useRef(false);
  const [sheet, setSheet] = useState<SheetState>(null);

  useEffect(() => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  }, [state]);

  // Offer to install soon after opening, when nothing else is open.
  useEffect(() => {
    if (offer !== 'ask' || sheet || asked.current) return;
    const t = setInterval(() => {
      if (document.querySelector('.picker')) return; // choosing a part: try again shortly
      asked.current = true;
      setSheet({ kind: 'install' });
    }, ASK_AFTER);
    return () => clearInterval(t);
  }, [offer, sheet]);

  // Some group's blueprint is always open. One that no longer exists (species change, reset) isn't
  // picked again if it comes back.
  const sel = openGroup(state, selected);
  if (selected && !sameRef(sel, selected)) setSelected(null);

  /** Opening another group's blueprint: a group left at 0 ships goes. A tap on empty space changes nothing. */
  const select = useCallback(
    (ref: GroupRef | null) => {
      if (!ref) return;
      if (!sameRef(sel, ref) && countOf(state, sel) === 0) dispatch({ type: 'prune' });
      setSelected(ref);
    },
    [sel, state],
  );

  /** Takes back the last change and opens the group it changed. Not during a scan, which that could discard. */
  const undo = useCallback(() => {
    if (!step || document.querySelector('.scan-full, .scan-review')) return;
    dispatch({ type: 'undo', open: sel });
    setSelected(step.ref ?? sel);
  }, [step, sel]);

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== 'z' || !(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey) return;
      // Text fields have an undo of their own.
      if (e.target instanceof Element && e.target.closest('input:not([type=checkbox]), textarea, select, [contenteditable]')) return;
      e.preventDefault();
      undo();
    };
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, [undo]);

  const looks = fleetLooks(state.attacker.species, state.defender.kind === 'neutral' ? null : state.defender.species);
  const colors = { attacker: looks.attacker.glow, defender: looks.defender.glow };
  const nameOf = (sd: PlayerSide | NeutralSide) => (sd.kind === 'neutral' ? 'Neutrals' : SPECIES.find((x) => x.id === sd.species)!.name);
  const names = { attacker: nameOf(state.attacker), defender: nameOf(state.defender) };
  const groups = useMemo(() => ({ attacker: groupInfos(state, 'attacker'), defender: groupInfos(state, 'defender') }), [state]);
  const built = useMemo(() => toBattle(state), [state]);
  const { status, last } = useSolver(built);

  const side = sel.side === 'attacker' ? state.attacker : state.defender;

  return (
    <div className="app">
      <Battlefield
        attacker={{ look: looks.attacker, groups: groups.attacker }}
        defender={{ look: looks.defender, groups: groups.defender }}
        selected={sel}
        onSelect={select}
        onAdd={(s) => setSheet({ kind: 'add', side: s })}
        onUndo={step ? undo : null}
      >
        <OddsBar status={status} last={last?.result ?? null} colors={colors} names={names} onOpen={() => setSheet({ kind: 'odds' })} onSide={(s) => setSheet({ kind: 'side', side: s, since: history.made })}
          onInstall={offer === 'button' ? () => (install === 'dialog' ? void showInstallDialog() : setSheet({ kind: 'install' })) : null}
          onUpdate={updateReady ? applyUpdate : null} />
      </Battlefield>
      <section id="editor">
        {side.kind === 'player' && (
          <BlueprintPanel key={sel.side + sel.key + side.species} state={state} refG={sel} bp={side.blueprints[sel.key as PlayerShip]!} dispatch={dispatch} />
        )}
        {side.kind === 'neutral' && <NeutralCard key={sel.side + sel.key} state={state} refG={sel} dispatch={dispatch} />}
      </section>
      {sheet?.kind === 'odds' && last && <OddsSheet result={last.result} refining={status.kind === 'refining'} built={last.built} looks={looks} onClose={() => setSheet(null)} />}
      {sheet?.kind === 'add' && (
        <AddSheet
          state={state}
          side={sheet.side}
          look={looks[sheet.side]}
          dispatch={dispatch}
          onAdded={(ref) => {
            setSheet(null);
            select(ref);
          }}
          onClose={() => setSheet(null)}
        />
      )}
      {sheet?.kind === 'install' && install && <InstallSheet way={install} onClose={() => setSheet(null)} />}
      {sheet?.kind === 'side' && <SideSheet state={state} side={sheet.side} dispatch={dispatch} onUndo={step && step.n > sheet.since ? undo : null} onClose={() => setSheet(null)} />}
    </div>
  );
}
