import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react';
import { Battlefield } from '../scene/Battlefield';
import { fleetLooks } from '../scene/looks';
import { lastStep, newHistory, nextStep, reduceHistory } from '../state/history';
import { countOf, defaultBattle, loadBattle, openGroup, sameRef, STORAGE_KEY, type BattleState, type GroupRef, type PlayerShip, type SideId } from '../state/battle';
import { decodeBattle, encodeBattle } from '../state/battleCode';
import { goBack, openOver, type Opened, type Saved } from '../state/savedBattles';
import { fleetName, groupInfos, toBattle } from '../state/toBattle';
import { AddSheet } from './AddSheet';
import { BattlesSheet } from './BattlesSheet';
import { BlueprintPanel } from './BlueprintPanel';
import { InstallSheet } from './InstallSheet';
import { installOffer, showInstallDialog, useInstallDeclined, useInstallWay } from './install';
import { NeutralCard } from './NeutralCard';
import { Notice } from './Notice';
import { OddsBar } from './OddsBar';
import { OddsSheet } from './OddsSheet';
import { codeIn, PROBLEM } from './share';
import { SideSheet } from './SideSheet';
import { applyUpdate, useUpdateReady } from './update';
import { changeSaved } from './useSaved';
import { useSolver } from './useSolver';

type SheetState = { kind: 'odds' } | { kind: 'add'; side: SideId } | { kind: 'side'; side: SideId; /** Steps made before it opened. */ since: number } | { kind: 'install' } | { kind: 'battles' } | null;

interface NoticeState {
  text: string;
  /** The battle it is about: at the next edit it goes. */
  on: BattleState;
  /** What opening it did to the saved battles, for undoing that. */
  back?: Opened;
  /** Only good news, which needn't stay: it hides by itself. */
  brief?: boolean;
  /** Has hidden. Undo still uses `back`. */
  hidden?: boolean;
}

const STARTING = encodeBattle(defaultBattle());

/** Pause before offering to install, so the battle is seen first. */
const ASK_AFTER = 1000;

/** How long a brief notice shows: it covers the ship's totals on phones. */
const NOTICE_FOR = 8000;

export default function App() {
  const [history, dispatch] = useReducer(reduceHistory, null, () => newHistory(loadBattle(localStorage.getItem(STORAGE_KEY))));
  const state = history.battle, step = lastStep(history), next = nextStep(history);
  const [selected, setSelected] = useState<GroupRef | null>(null);
  const install = useInstallWay();
  const offer = installOffer(install, useInstallDeclined());
  const updateReady = useUpdateReady();
  const asked = useRef(false);
  const [sheet, setSheet] = useState<SheetState>(null);
  const [notice, setNotice] = useState<NoticeState | null>(null);
  /** How many battles were opened over another: a new one starts with its panel afresh. */
  const [openings, setOpenings] = useState(0);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      // No room: the battle stays open, but isn't there next time.
    }
  }, [state]);

  const hideNotice = useCallback(() => setNotice((n) => n && { ...n, hidden: true }), []);

  /** Puts another battle in place of the open one, with its blueprints as if just opened. */
  const replace = useCallback((battle: BattleState) => {
    dispatch({ type: 'replace', battle });
    setSelected(null);
    setSheet(null);
    setOpenings((n) => n + 1);
  }, []);

  /** Opens a saved battle, or a link's when `saved` is null. The open one is kept first: if it can't be, nothing opens. */
  const open = useCallback(
    (code: string, saved: Saved | null) => {
      const read = decodeBattle(code);
      if ('problem' in read) {
        setSheet(null);
        setNotice({ text: `${PROBLEM[read.problem]} Your battle hasn’t been changed.`, on: state });
        return;
      }
      let opened: Opened | null = null;
      const current = encodeBattle(state), next = encodeBattle(read.battle);
      const ok = changeSaved((s) => {
        const o = openOver(s, current, next, saved, STARTING, Date.now());
        opened = o.opened;
        return o.store;
      });
      // Without storage there may still be nothing to lose.
      const done = opened as Opened | null;
      if (!ok && (!done || done.kept)) {
        setSheet(null);
        setNotice({ text: 'No room to save your battle. Delete a saved one first.', on: state });
        return;
      }
      const what = saved ? `Opened “${saved.name}”.` : 'Opened a shared battle.';
      setNotice({
        text: done?.kept ? `${what} Yours is saved as “${done.kept.name}”.` : what,
        on: current === next ? state : read.battle,
        back: done && current !== next ? done : undefined,
        brief: true,
      });
      if (current === next) setSheet(null);
      else replace(read.battle);
    },
    [state, replace],
  );

  // A battle in the address, on arrival or when a link is opened in this tab. Before painting, so that one's own doesn't flash by.
  useLayoutEffect(() => {
    const arrive = () => {
      if (!location.hash.startsWith('#b=')) return;
      const code = codeIn(location.hash);
      window.history.replaceState(window.history.state, '', location.pathname + location.search);
      asked.current = true; // the shared battle comes first: no offer to install on this visit
      open(code ?? '', null);
    };
    arrive();
    addEventListener('hashchange', arrive);
    return () => removeEventListener('hashchange', arrive);
  }, [open]);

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
    // Right after opening a battle, the saved ones go back to how they were too.
    if (notice?.back && notice.on === state) {
      const { back } = notice;
      changeSaved((s) => goBack(s, back));
      setNotice(null); // redo brings back the battle, but not what this says of the saved ones
      setOpenings((n) => n + 1);
    }
    dispatch({ type: 'undo', open: sel });
    setSelected(step.ref ?? sel);
  }, [step, sel, notice, state]);

  /** Makes the last undone change again, likewise. */
  const redo = useCallback(() => {
    if (!next || document.querySelector('.scan-full, .scan-review')) return;
    dispatch({ type: 'redo', open: sel });
    setSelected(next.ref ?? sel);
  }, [next, sel]);

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const k = e.key.toLowerCase();
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      const again = (k === 'z' && e.shiftKey) || (k === 'y' && e.ctrlKey && !e.shiftKey);
      if (!again && (k !== 'z' || e.shiftKey)) return;
      // Text fields have an undo of their own.
      if (e.target instanceof Element && e.target.closest('input:not([type=checkbox]), textarea, select, [contenteditable]')) return;
      e.preventDefault();
      if (again) redo();
      else undo();
    };
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, [undo, redo]);

  const looks = fleetLooks(state.attacker.species, state.defender.kind === 'neutral' ? null : state.defender.species);
  const colors = { attacker: looks.attacker.glow, defender: looks.defender.glow };
  const names = { attacker: fleetName(state.attacker), defender: fleetName(state.defender) };
  const rerollsOf = (sd: BattleState['defender']) => (sd.kind === 'player' && sd.species === 'lyra' ? sd.rerolls : null);
  const rerolls = { attacker: rerollsOf(state.attacker), defender: rerollsOf(state.defender) };
  const groups = useMemo(() => ({ attacker: groupInfos(state, 'attacker'), defender: groupInfos(state, 'defender') }), [state]);
  const built = useMemo(() => toBattle(state), [state]);
  const { status, last } = useSolver(built);

  const side = sel.side === 'attacker' ? state.attacker : state.defender;

  return (
    <div className="app">
      <Battlefield
        attacker={{ look: looks.attacker, groups: groups.attacker }}
        defender={{ look: looks.defender, groups: groups.defender }}
        upperRerolls={rerolls.defender !== null}
        selected={sel}
        onSelect={select}
        onAdd={(s) => setSheet({ kind: 'add', side: s })}
        onUndo={step ? undo : null}
        onRedo={next ? redo : null}
        onBattles={() => setSheet({ kind: 'battles' })}
      >
        <OddsBar status={status} last={last?.result ?? null} colors={colors} names={names} rerolls={rerolls} onRerolls={(s, value) => dispatch({ type: 'setSideOption', side: s, option: 'rerolls', value })} onOpen={() => setSheet({ kind: 'odds' })} onSide={(s) => setSheet({ kind: 'side', side: s, since: history.made })}
          onInstall={offer === 'button' ? () => (install === 'dialog' ? void showInstallDialog() : setSheet({ kind: 'install' })) : null}
          onUpdate={updateReady ? applyUpdate : null} />
      </Battlefield>
      <section id="editor">
        {side.kind === 'player' && (
          <BlueprintPanel key={openings + sel.side + sel.key + side.species} state={state} refG={sel} bp={side.blueprints[sel.key as PlayerShip]!} dispatch={dispatch} />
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
      {sheet?.kind === 'battles' && (
        <BattlesSheet
          state={state}
          onOpen={open}
          onReset={() => {
            dispatch({ type: 'reset' });
            setSheet(null);
          }}
          onClose={() => setSheet(null)}
        />
      )}
      {notice?.on === state && !notice.hidden && (
        <Notice
          key={notice.text}
          text={notice.text}
          hideAfter={notice.brief ? NOTICE_FOR : null}
          onHide={hideNotice}
          onBack={notice.back ? undo : null}
          onClose={() => setNotice(null)}
        />
      )}
    </div>
  );
}
