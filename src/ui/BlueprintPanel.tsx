// The selected group's blueprint, rebuilt after the player board: header with cost, name, class and
// ship count; the board with its part tiles; built-in extras and outside parts; the ship's totals.
import { useCallback, useLayoutEffect, useMemo, useState, type Dispatch } from 'react';
import { createPortal } from 'react-dom';
import { computeStats, lacksEnergyFor, partsOf, requireTemplate } from '../blueprint/stats';
import { labelOf, layoutFor, layoutOf, shapeOf } from '../data/boardLayout';
import { SPECIES, templateFor } from '../data/blueprints';
import { PART_BY_ID } from '../data/parts';
import { SHIP_TYPE_NAMES, type Blueprint, type ShipType } from '../data/types';
import { convert, countOf, discoveriesInUse, isDefaultBlueprint, MAX_COUNT, minCount, reduce, SHIP_ORDER, sameRef, sideOf, speciesAvailable, type Action, type BattleState, type GroupRef } from '../state/battle';
import { toBattle } from '../state/toBattle';
import { Bolt, CameraIcon, HullIcon, Minus, NoDrive, Plus, Reset } from './board/Icons';
import { InitBracket } from './board/InitBracket';
import { PartTile } from './board/PartTile';
import { OUTSIDE_PARTS, pickerOrder } from './board/parts';
import { Tally } from './board/Tally';
import { boardOf } from '../scan/geometry';
import { checkSpecies } from '../scan/species';
import { PartPicker } from './PartPicker';
import { CameraView } from './scan/CameraView';
import { CornerEditor } from './scan/CornerEditor';
import { saveScan } from './scan/saveScan';
import { ScanReview } from './scan/ScanReview';
import { useScan } from './scan/useScan';

export function Stepper({ state, refG, dispatch }: { state: BattleState; refG: GroupRef; dispatch: Dispatch<Action> }) {
  const n = countOf(state, refG) ?? 0;
  const min = minCount(state, refG), max = MAX_COUNT[refG.key] ?? 8;
  return (
    <span className="count">
      <button disabled={n <= min} onClick={() => dispatch({ type: 'setCount', ref: refG, count: n - 1 })} aria-label="One ship fewer">
        <Minus />
      </button>
      <b className={n ? '' : 'zero'} aria-live="polite">
        {n}
      </b>
      <button disabled={n >= max} onClick={() => dispatch({ type: 'setCount', ref: refG, count: n + 1 })} aria-label="One ship more">
        <Plus />
      </button>
    </span>
  );
}

/**
 * Slot size (px) at which a board of `cols` × `rows` slots fits the area it is centred in: the room
 * the panel has left, whatever the board. Leaves the sides free for the initiative bracket.
 */
export function useSlotSize(area: HTMLElement | null, cols: number, rows: number) {
  const [size, setSize] = useState({ w: 362, h: 240 });
  useLayoutEffect(() => {
    if (!area) return;
    const read = () => setSize((s) => (s.w === area.clientWidth && s.h === area.clientHeight ? s : { w: area.clientWidth, h: area.clientHeight }));
    read();
    const ro = new ResizeObserver(read);
    ro.observe(area);
    return () => ro.disconnect();
  }, [area]);
  // 0.1 of a slot and 4px: the outline around the board.
  return Math.max(40, Math.min(104, Math.floor((size.w - 44) / Math.max(cols, 3)), Math.floor((size.h - 4) / (rows + 0.1))));
}

type Sel = number | 'out' | null;

/** `saved` is the blueprint in the battle; while a scan is reviewed the panel shows its draft instead. */
export function BlueprintPanel({ state: battle, refG, bp: saved, dispatch }: { state: BattleState; refG: GroupRef; bp: Blueprint; dispatch: Dispatch<Action> }) {
  const [panel, setPanel] = useState<HTMLDivElement | null>(null);
  const [area, setArea] = useState<HTMLDivElement | null>(null);
  const [sel, setSel] = useState<Sel>(null);
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const close = useCallback(() => setSel(null), []);

  const available = speciesAvailable(battle).map((s) => s.id);
  const scan = useScan(saved.species, saved.shipType, (species) => {
    const t = species === saved.species || available.includes(species) ? templateFor(species, saved.shipType) : undefined;
    if (!t) return null;
    const parts = pickerOrder(t, null, battle.expansions);
    return {
      species,
      board: boardOf(layoutFor(t)),
      // An Orbital's blueprint isn't printed among the ships'.
      bigger: saved.shipType === 'orbital' ? [] : SHIP_ORDER.flatMap((s) => templateFor(species, s) ?? []).filter((b) => b.slots.length > t.slots.length).map((b) => boardOf(layoutFor(b))),
      candidates: t.slots.map((printed) => [...new Set([...parts, printed, null])]),
      check: (r, marks) => checkSpecies(r, marks, species, saved.shipType, available),
    };
  });
  const boardShape = useMemo(() => boardOf(layoutOf(scan.laid, saved.shipType)), [scan.laid, saved.shipType]);
  const draft = scan.stage?.at === 'review' ? scan.stage.draft : null;
  /** What accepting the draft does. */
  const change: Action | null = !draft
    ? null
    : draft.species
      ? { type: 'convertSpecies', ref: refG, species: draft.species, slots: draft.slots }
      : { type: 'setSlots', ref: refG, slots: draft.slots };
  const state = change ? reduce(battle, change) : battle;
  const fleet = sideOf(battle, refG.side);
  const converted = draft?.species && fleet.kind === 'player' ? convert(fleet, draft.species) : null;
  const bp = draft ? { ...saved, species: draft.species ?? saved.species, slots: draft.slots } : saved;
  const template = requireTemplate(bp);
  const cols = useMemo(() => layoutFor(template), [template]);
  const shape = shapeOf(bp.species, bp.shipType);
  const label = labelOf(bp.species, bp.shipType);
  const stats = computeStats(bp);

  const ncols = Math.max(...cols.map((c) => c.x)) + 1;
  const span = (c: (typeof cols)[number]) => {
    const dys = c.nodes.map((n) => n.dy);
    return { top: c.y + Math.min(...dys), h: Math.max(...dys) - Math.min(...dys) + 1 };
  };
  const bottom = (c: (typeof cols)[number]) => span(c).top + span(c).h;
  const inNotch = (c: (typeof cols)[number]) => !!shape.notch && c.x >= shape.notch[0] && c.x < shape.notch[0] + shape.notch[1];
  const H = Math.max(...cols.map(bottom), ...cols.filter(inNotch).map((c) => bottom(c) + 0.41));
  const U = useSlotSize(area, ncols, H);
  const W = ncols * U + 2;

  // Built-in energy goes in the notch, else under a short column, else into the strip below.
  const baseEnergy = template.base.energy ?? 0;
  let energyAt: { x: number; y: number } | null = null;
  if (baseEnergy) {
    if (shape.notch) {
      const [x, w] = shape.notch;
      energyAt = { x: (x + w / 2) * U - 20, y: (Math.max(...cols.filter(inNotch).map(bottom)) + 0.07) * U };
    } else {
      const short = cols.find((c) => bottom(c) <= H - 0.35);
      if (short) energyAt = { x: (short.x + 0.5) * U - 22, y: (bottom(short) + 0.12) * U };
    }
  }

  const pick = (id: string | null) => {
    if (sel === 'out') dispatch({ type: 'setOutside', ref: refG, parts: id ? [id] : [] });
    else if (sel !== null && draft) scan.setPart(sel, id);
    else if (sel !== null) dispatch({ type: 'setPart', ref: refG, slot: sel, part: id });
    setSel(null);
  };
  const tap = (s: Sel, el: HTMLElement) => {
    setAnchor(el);
    if (draft && typeof s === 'number') scan.seen(s);
    setSel((cur) => (cur === s ? null : s));
  };
  const current = sel === 'out' ? (bp.outside[0] ?? null) : sel !== null ? bp.slots[sel] : null;
  let options = sel === 'out' ? OUTSIDE_PARTS : sel !== null ? pickerOrder(template, current, state.expansions) : [];
  const second = draft && typeof sel === 'number' ? draft.runnerUp[sel] : null; // the scan's second guess goes first
  if (second && options.includes(second)) options = [second, ...options.filter((id) => id !== second)];
  const name = SHIP_TYPE_NAMES[bp.shipType];
  const inUse = sel === null ? null : discoveriesInUse(state, { ref: refG, slot: sel });
  const usedOn = (id: string) => {
    const ref = id === current ? undefined : inUse?.get(id);
    if (!ref) return null;
    if (sameRef(ref, refG)) return 'On this ship';
    return (ref.side === refG.side ? 'On ' : 'Enemy ') + SHIP_TYPE_NAMES[ref.key as ShipType];
  };

  const strip = baseEnergy && !energyAt ? [{ k: 'e', el: <><b>{baseEnergy}</b><Bolt /></> }] : [];
  if (template.base.computer) strip.push({ k: 'c', el: <span className="tcomp">+{template.base.computer}</span> });
  if (template.base.hull) strip.push({ k: 'h', el: <><b>{template.base.hull}</b><HullIcon /></> });

  return (
    <div ref={setPanel} className="panel-inner">
      <div className="bp-head">
        {label && <span className="bp-cost">{label.cost}</span>}
        <span className="bp-name">{SHIP_TYPE_NAMES[bp.shipType].toUpperCase()}</span>
        {label?.cls && <span className="bp-class">{label.cls.toUpperCase()} CLASS</span>}
        {scan.available && (
          <button className="scan-open" disabled={!!draft} onClick={() => (setSel(null), scan.start())} aria-label={`Scan the ${name} blueprint with the camera`}>
            <CameraIcon />
          </button>
        )}
        <Stepper state={state} refG={refG} dispatch={dispatch} />
      </div>
      {scan.stage &&
        scan.stage.at !== 'review' &&
        createPortal(
          scan.stage.at === 'camera' ? (
            <CameraView board={boardShape} name={name} species={SPECIES.find((s) => s.id === scan.laid)?.name ?? scan.laid} motion={scan.stage.motion} look={scan.look} onPhoto={scan.photo} onClose={scan.close} />
          ) : scan.stage.at === 'corners' ? (
            <CornerEditor
              board={boardShape}
              photo={scan.stage.photo}
              start={scan.stage.corners}
              note={scan.stage.note}
              onDone={(c) => scan.stage?.at === 'corners' && scan.confirmCorners(scan.stage.photo, c, scan.stage.snap)}
              onRetake={scan.start}
              onClose={scan.close}
            />
          ) : (
            <div className="scan-full busy" role="status">
              Reading the parts…
              <button className="scan-btn" onClick={scan.close}>
                Cancel
              </button>
            </div>
          ),
          document.body,
        )}
      <div ref={setArea} className="bp-area">
        <div className="bp" style={{ '--u': U + 'px', width: W, height: H * U + 4 } as React.CSSProperties}>
          {cols.map((c) => {
            const { top, h } = span(c), o = Math.round(0.05 * U);
            return <div key={'h' + c.x} className="bp-halo" style={{ left: c.x * U - o, top: top * U - o, width: U + 2 + 2 * o, height: h * U + 2 + 2 * o }} />;
          })}
          {cols.map((c) => {
            const { top, h } = span(c);
            const minDy = Math.min(...c.nodes.map((n) => n.dy));
            return (
              <div key={c.x} className="bp-col" style={{ left: c.x * U, top: top * U, width: U + 2, height: h * U + 2 }}>
                {c.nodes.map((n) => (
                  <div
                    key={n.slot}
                    className={'slot' + (sel === n.slot ? ' sel' : draft?.unsure.includes(n.slot) ? ' unsure' : '')}
                    style={{ top: (n.dy - minDy) * U, height: U }}
                    role="button"
                    tabIndex={0}
                    aria-label={`Slot: ${bp.slots[n.slot] ? PART_BY_ID[bp.slots[n.slot]!].name : 'empty'}${draft?.unsure.includes(n.slot) ? ', check this' : ''}`}
                    onClick={(e) => tap(n.slot, e.currentTarget)}
                    onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && tap(n.slot, e.currentTarget)}
                  >
                    <PartTile id={bp.slots[n.slot]} />
                  </div>
                ))}
              </div>
            );
          })}
          {energyAt && (
            <span className="badge" style={{ left: energyAt.x, top: energyAt.y }} title="Built-in energy">
              {baseEnergy}
              <Bolt />
            </span>
          )}
          {!template.allowsDrives && bp.shipType === 'starbase' && (
            <span className="nodrive-mark" style={{ left: 1.5 * U - 12, top: 0.08 * U }} title="Can't take drives">
              <NoDrive />
            </span>
          )}
          <InitBracket cols={cols} n={template.base.initiative} U={U} />
        </div>
      </div>
      {draft && (
        <ScanReview
          draft={draft}
          species={saved.species}
          gone={converted?.gone ?? []}
          restarted={converted?.restarted.filter((t) => t !== refG.key) ?? []}
          onSpecies={scan.setSpecies}
          onAccept={() => {
            if (import.meta.env.DEV && scan.stage?.at === 'review') void saveScan(saved.species, bp.species, bp.shipType, scan.stage.photo, scan.stage.corners, draft);
            if (change) dispatch(change);
            setSel(null);
            scan.close();
          }}
          onCancel={() => (setSel(null), scan.close())}
        />
      )}
      {/* The totals, outside part and reset belong to the saved blueprint: hidden while a draft shows. */}
      {!draft && (
        <div className="bp-foot">
          <div className="strip">
            {strip.map((s) => (
              <span key={s.k} className="badge static" title="Built into the blueprint">
                {s.el}
              </span>
            ))}
            {template.extras.map((id, i) => (
              <div key={id + i} className="mini fixed" style={{ '--u': '46px' } as React.CSSProperties} title="Printed on the blueprint">
                <PartTile id={id} />
              </div>
            ))}
            <div
              className={'mini outside' + (bp.outside.length ? '' : ' empty') + (sel === 'out' ? ' sel' : '')}
              style={{ '--u': '46px' } as React.CSSProperties}
              role="button"
              tabIndex={0}
              aria-label="Part outside the grid"
              onClick={(e) => tap('out', e.currentTarget)}
              onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && tap('out', e.currentTarget)}
            >
              {bp.outside.length ? <PartTile id={bp.outside[0]} /> : <span className="outside-hint">OUTSIDE</span>}
            </div>
          </div>
          <Tally s={stats} noDrive={template.requiresDrive && !partsOf(bp, template).some((p) => p.isDrive)} />
          <button
            className="bp-reset"
            disabled={isDefaultBlueprint(bp)}
            onClick={() => {
              dispatch({ type: 'resetBlueprint', ref: refG });
              close();
            }}
            title="Reset to default blueprint"
            aria-label="Reset to default blueprint"
          >
            <Reset />
          </button>
        </div>
      )}
      {sel !== null && anchor && panel && (
        <PartPicker
          key={String(sel)}
          options={options}
          current={current}
          anchor={anchor}
          container={panel}
          onPick={pick}
          onClose={close}
          baseline={toBattle(state)}
          withPart={(id) => toBattle(reduce(state, sel === 'out' ? { type: 'setOutside', ref: refG, parts: [id] } : { type: 'setPart', ref: refG, slot: sel, part: id }))}
          lacksEnergy={(id) => typeof sel === 'number' && lacksEnergyFor(bp, sel, id)}
          usedOn={usedOn}
          side={refG.side}
        />
      )}
    </div>
  );
}
