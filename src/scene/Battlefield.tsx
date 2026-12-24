import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { sameRef, type GroupRef, type SideId } from '../state/battle';
import type { GroupInfo } from '../state/toBattle';
import { Bookmark, NoPower, Plus, Redo, Undo } from '../ui/board/Icons';
import type { Look } from './looks';
import { loadScene } from './lazy';
import type { FleetSpec, Stage, StageLayout } from './stage';
import { sectorTile, slantAt, type View } from './tile';

export interface FleetProps {
  look: Look;
  groups: GroupInfo[];
}

interface Props {
  attacker: FleetProps;
  defender: FleetProps;
  /** The upper fleet's rerolls are shown under its name: its + button goes below them. */
  upperRerolls: boolean;
  selected: GroupRef | null;
  onSelect: (ref: GroupRef | null) => void;
  onAdd: (side: SideId) => void;
  /** Takes back the last change; null when there is none. */
  onUndo: (() => void) | null;
  /** Makes the last undone change again; null when there is none. */
  onRedo: (() => void) | null;
  /** Opens sharing and saved battles. */
  onBattles: () => void;
  /** Overlays drawn on the field (the odds bar). */
  children?: ReactNode;
}

/** A group's outline: whose it is, and its SVG path. */
interface Mark {
  key: string;
  d: string;
}

/** For recording clips (scripts/clips): the fleets wanted and last drawn, and where each group is. Not in the built site. */
const report = import.meta.env.DEV
  ? (field: { wanted?: string; drawn?: string; groups?: StageLayout['groups'] }) => {
      const w = window as { __field?: object };
      w.__field = { ...w.__field, ...field };
    }
  : null;

const keyOf = (r: GroupRef) => `${r.side}:${r.key}`;
/** How far the field runs on behind the blueprint panel, which fades in over it (CSS --under). */
const UNDER = 90;
/** How far the sector hex's left and right corners may run past the app column (on phones, off the screen), as a share of its width: they are empty, and tall screens have the height for it. */
const OVERHANG = 0.08;
/** Least space between the hex and the panel: the hex's lower edge is the only divider. */
const GAP = 14;
/** Space between the lower + button and the panel. */
const BTN_BOTTOM = 16;
/** Width of the app column (CSS .app). The hex keeps to it while the backdrop spans the window; in wider windows the hex is centred in the height too. */
const COLUMN = 460;
/** The + buttons sit outside the hex's slanted sides: in the screen's corners on phones, beside the hex on wider windows. */
const BTN = 36, BTN_EDGE = 12, BTN_GAP = 12;
/** Room for the rerolls under a fleet's name (CSS .rerolls): height, and width from the window's side. */
const REROLLS = 26, REROLLS_W = 114;
const ODDS_BAR = 76; // the header (odds and logo) over the top of the field, until it can be measured

/** Left and right margin outside the app column. */
const columnEdge = (W: number) => Math.max(0, (W - COLUMN) / 2);

/** Where the + buttons go: the attacker's from the left, the defender's from the right. */
function buttonPlaces(view: View, safeTop: number, upperRerolls: boolean) {
  const { W, H } = view;
  const attacker = { left: BTN_EDGE, top: H - UNDER - BTN_BOTTOM - BTN }, defender = { right: BTN_EDGE, top: safeTop + (upperRerolls ? REROLLS : 0) };
  if (W <= COLUMN) return { attacker, defender };
  const tile = sectorTile(view), corner = tile.project(-1, 0)[0];
  /** Beside the hex, clear of it at height y: the button's edge nearest the hex's middle, where the hex is widest. */
  const beside = (y: number) => Math.max(BTN_EDGE, corner + slantAt(tile, y) - BTN_GAP - BTN);
  // Level with the hex's far and near sides.
  defender.top = Math.max(safeTop, tile.project(0, -Math.sqrt(3) / 2)[1]);
  attacker.top = Math.min(attacker.top, tile.project(0, Math.sqrt(3) / 2)[1] - BTN);
  attacker.left = beside(attacker.top);
  defender.right = beside(defender.top + BTN);
  if (upperRerolls && defender.right < REROLLS_W && defender.top < safeTop + REROLLS) {
    defender.top = safeTop + REROLLS;
    defender.right = beside(defender.top + BTN);
  }
  return { attacker, defender };
}

export function Battlefield({ attacker, defender, upperRerolls, selected, onSelect, onAdd, onUndo, onRedo, onBattles, children }: Props) {
  const field = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const stage = useRef<Stage | null>(null);
  /** The 3D scene is loaded after the rest of the app, or can't be: then the fleets are a list. */
  const [scene, setScene] = useState<'loading' | 'ready' | 'none'>('loading');
  const [size, setSize] = useState<{ W: number; H: number } | null>(null);
  const [layout, setLayout] = useState<StageLayout | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const [paths, setPaths] = useState<{ hover: Mark | null; selected: Mark | null }>({ hover: null, selected: null });

  const specs = useMemo(() => {
    const spec = (f: FleetProps): FleetSpec => ({
      look: f.look,
      groups: f.groups.map((g) => ({ key: keyOf(g.ref), model: g.model, count: g.count, powered: g.powered })),
    });
    return { a: spec(attacker), d: spec(defender) };
  }, [attacker, defender]);
  const sceneKey = JSON.stringify(specs);
  /** Top band kept clear of the hex: down to the bottom of the odds bar (title, notch included), plus a gap. */
  const safeTop = () => {
    const f = field.current, bar = f?.querySelector('.odds-bar');
    if (!f || !bar) return ODDS_BAR + 8;
    return bar.getBoundingClientRect().bottom - f.getBoundingClientRect().top + 8;
  };
  const viewOf = (W: number, H: number): View => ({ W, H, top: safeTop() - 5, bottom: UNDER + GAP, side: columnEdge(W) - OVERHANG * Math.min(W, COLUMN), centred: W > COLUMN });
  /** True once the first build has finished. */
  const built = useRef(false);

  useEffect(() => {
    let live = true;
    loadScene()
      .then(({ Stage }) => {
        if (!live) return;
        stage.current = new Stage(canvas.current!);
        setScene('ready');
      })
      .catch((err) => {
        if (!live) return;
        console.warn('No WebGL, or the scene could not be loaded; showing the fleet list instead.', err);
        setScene('none');
      });
    // Runs after layout, before paint: the fleets re-fit the new size in the same frame.
    const ro = new ResizeObserver(() => {
      const el = field.current;
      if (!el) return;
      const W = el.clientWidth, H = el.clientHeight;
      if (built.current && stage.current && W >= 10 && H >= 10) setLayout(stage.current.resize(viewOf(W, H)));
      setSize((s) => (s && s.W === W && s.H === H ? s : { W, H }));
    });
    ro.observe(field.current!);
    return () => {
      live = false;
      ro.disconnect();
      stage.current?.dispose();
      stage.current = null;
    };
  }, []);

  // Rebuild when the fleets change (a size change only re-fits, above); quick −/+ taps settle first.
  const sized = !!size && size.W >= 10 && size.H >= 10;
  useEffect(() => {
    report?.({ wanted: sceneKey });
    const st = stage.current;
    if (!st || !sized) return;
    let live = true;
    const run = () => {
      const el = field.current!, W = el.clientWidth, H = el.clientHeight;
      void st.build(specs.a, specs.d, viewOf(W, H)).then((l) => {
        if (!live || !l) return;
        built.current = true;
        report?.({ drawn: sceneKey });
        // The field may have changed size while models were loading.
        const w = el.clientWidth, h = el.clientHeight;
        setLayout(w === W && h === H ? l : st.resize(viewOf(w, h)));
      });
    };
    if (!built.current) {
      run();
      return () => void (live = false);
    }
    const t = setTimeout(run, 250);
    return () => {
      live = false;
      clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sceneKey, sized, scene]);

  const selKey = selected ? keyOf(selected) : null;
  useEffect(() => {
    if (!stage.current || !layout) return;
    report?.({ groups: layout.groups });
    const d = stage.current.paint(hover, selKey);
    setPaths({
      hover: hover && d.hover ? { key: hover, d: d.hover } : null,
      selected: selKey && d.selected ? { key: selKey, d: d.selected } : null,
    });
  }, [layout, hover, selKey]);

  const refOf = (key: string | null): GroupRef | null => {
    if (!key) return null;
    const i = key.indexOf(':');
    return { side: key.slice(0, i) as SideId, key: key.slice(i + 1) };
  };
  const markColor = (key: string) => ({ '--c': (refOf(key)?.side === 'attacker' ? attacker : defender).look.glow }) as React.CSSProperties;
  const at = (e: React.PointerEvent | React.MouseEvent) => {
    const r = canvas.current!.getBoundingClientRect();
    return stage.current?.pick(e.clientX - r.left, e.clientY - r.top) ?? null;
  };

  const groups = [...attacker.groups, ...defender.groups];
  const W = size?.W ?? 0, H = size?.H ?? 0;
  const places = sized && buttonPlaces(viewOf(W, H), safeTop(), upperRerolls);

  if (scene === 'none') {
    return (
      <div className="field flat">
        {children}
        <div className="flat-list">
          {(['attacker', 'defender'] as const).map((side) => {
            const f = side === 'attacker' ? attacker : defender;
            return (
              <div key={side} className="flat-side" style={{ '--c': f.look.glow } as React.CSSProperties}>
                {f.groups.map((g) => (
                  <button key={g.ref.key} className={'flat-group' + (sameRef(g.ref, selected) ? ' sel' : '') + (g.powered ? '' : ' unpowered')} onClick={() => onSelect(sameRef(g.ref, selected) ? null : g.ref)}>
                    <b>{g.count}×</b>
                    {g.label.replace(/^\d+× /, '')}
                    {!g.powered && <PowerMark />}
                  </button>
                ))}
                <button className="fbtn flat" aria-label="Add ships" onClick={() => onAdd(side)}>
                  <AddFace />
                </button>
              </div>
            );
          })}
          <BattleTools className="flat" onUndo={onUndo} onRedo={onRedo} onBattles={onBattles} />
        </div>
      </div>
    );
  }

  return (
    <div ref={field} className={'field' + (hover ? ' hover' : '')}>
      <canvas
        ref={canvas}
        onPointerMove={(e) => {
          if (e.pointerType !== 'mouse') return;
          const h = at(e);
          if (h !== hover) setHover(h);
        }}
        onPointerLeave={() => setHover(null)}
        onClick={(e) => {
          const k = at(e);
          if (k && k === selKey) return;
          onSelect(refOf(k));
        }}
      />
      <svg className="marks" viewBox={`0 0 ${W || 1} ${H || 1}`}>
        {/* Keyed by group, so each newly marked group fades in. */}
        {paths.hover && <path key={'hov ' + paths.hover.key} className="hov" d={paths.hover.d} style={markColor(paths.hover.key)} />}
        {paths.selected && <path key={'sel ' + paths.selected.key} className="sel" d={paths.selected.d} style={markColor(paths.selected.key)} />}
      </svg>
      {layout &&
        groups.map((g) => {
          const k = keyOf(g.ref);
          const box = layout.groups.find((x) => x.key === k)?.box;
          if (!box || g.count === 0) return null;
          const look = g.ref.side === 'attacker' ? attacker.look : defender.look;
          return <Label key={k} g={g} box={box} W={W} color={look.glow} hot={k === hover && k !== selKey} />;
        })}
      {layout &&
        groups.map((g) => {
          const box = !g.powered && g.count > 0 && layout.groups.find((x) => x.key === keyOf(g.ref))?.box;
          if (!box) return null;
          // At the end of the row the label doesn't use, clear of the rows ahead and behind.
          const x = g.ref.side === 'attacker' ? box.x0 - MARK_GAP : box.x1 + MARK_GAP;
          return <PowerMark key={keyOf(g.ref)} style={{ left: Math.max(MARK_GAP, Math.min(W - MARK_GAP, x)), top: (box.y0 + box.y1) / 2 }} />;
        })}
      {places && (
        <>
          <AddButton side="attacker" style={places.attacker} onAdd={onAdd} />
          <AddButton side="defender" style={places.defender} onAdd={onAdd} />
          {/* Opposite the lower fleet's +, reaching outward from the hex where the window has room. */}
          <BattleTools style={{ right: Math.max(Math.min(EDGE, places.attacker.left), places.attacker.left - TOOL_W), top: places.attacker.top }} onUndo={onUndo} onRedo={onRedo} onBattles={onBattles} />
        </>
      )}
      {children}
    </div>
  );
}

/**
 * The ship type, shown when hot (hovered, and its blueprint not open): level with the middle of the group and joined to it by a
 * short line, on the side away from its fleet's + button. Where the window is too narrow it slides in over the group's end.
 */
function Label({ g, box, W, color, hot }: { g: GroupInfo; box: { x0: number; x1: number; y0: number; y1: number }; W: number; color: string; hot: boolean }) {
  const el = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const e = el.current;
    if (!e) return;
    const lw = e.offsetWidth;
    const beside = g.ref.side === 'attacker' ? box.x1 + LABEL_GAP : box.x0 - LABEL_GAP - lw;
    e.style.left = Math.max(6, Math.min(W - lw - 6, beside)) + 'px';
    e.style.top = (box.y0 + box.y1) / 2 - e.offsetHeight / 2 + 'px';
  });
  return (
    <div ref={el} className={`label ${g.ref.side}` + (hot ? ' hot' : '')} style={{ '--c': color } as React.CSSProperties}>
      {g.name}
      {!g.powered && ', no power'}
    </div>
  );
}

/** Marks a group as unpowered. */
const PowerMark = ({ style }: { style?: React.CSSProperties }) => (
  <span className="no-power" style={style} role="img" aria-label="No power">
    <NoPower />
  </span>
);

/** Space between a group's ships and its label's line: clears the hover outline. */
const LABEL_GAP = 8;
/** From a group's ships to the middle of its no-power mark. */
const MARK_GAP = 20;

/** How far the battle's tools reach past the first of them, and how near the window's side they may come. */
const TOOL_W = 68, EDGE = 12;

/** The fleet's + button, behind it: lower left for the lower fleet, upper right for the upper. */
function AddButton({ side, style, onAdd }: { side: SideId; style: React.CSSProperties; onAdd: (s: SideId) => void }) {
  return (
    <button className={'fbtn ' + side} data-tip="Add to fleet" style={style} aria-label={`Add ships to ${side === 'attacker' ? 'the lower' : 'the upper'} fleet`} onClick={() => onAdd(side)}>
      <AddFace />
    </button>
  );
}

/** The button as drawn: a framed blue square like the blueprint's − and +, smaller than its tap area. */
const AddFace = () => (
  <span className="fbtn-face">
    <Plus />
  </span>
);

/** What concerns the whole battle, joined on one dark plate. Undo and redo stay when there is nothing for them to do, so that nothing moves. */
const BattleTools = ({ className = '', style, onUndo, onRedo, onBattles }: { className?: string; style?: React.CSSProperties; onUndo: (() => void) | null; onRedo: (() => void) | null; onBattles: () => void }) => (
  <div className={'battle-tools ' + className} style={style} role="group" aria-label="Battle">
    <button className="fbtn undo" data-tip="Undo" aria-label="Undo the last change" disabled={!onUndo} onClick={() => onUndo?.()}>
      <span className="fbtn-face">
        <Undo />
      </span>
    </button>
    <button className="fbtn redo" data-tip="Redo" aria-label="Redo the last undone change" disabled={!onRedo} onClick={() => onRedo?.()}>
      <span className="fbtn-face">
        <Redo />
      </span>
    </button>
    <button className="fbtn battles" data-tip="Battles" aria-label="Share, save and open battles" onClick={onBattles}>
      <span className="fbtn-face">
        <Bookmark />
      </span>
    </button>
  </div>
);
