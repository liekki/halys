import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { sameRef, type GroupRef, type SideId } from '../state/battle';
import type { GroupInfo } from '../state/toBattle';
import { Fingerprint } from '../ui/board/Fingerprint';
import { glowCss, type Look } from './lighting';
import { Stage, type FleetSpec, type StageLayout } from './stage';

export interface FleetProps {
  look: Look;
  groups: GroupInfo[];
}

interface Props {
  attacker: FleetProps;
  defender: FleetProps;
  selected: GroupRef | null;
  onSelect: (ref: GroupRef | null) => void;
  onAdd: (side: SideId) => void;
  /** Fleet settings (species, opponent…): no button on the battlefield for now. */
  onSettings?: (side: SideId) => void;
  /** Overlays drawn on the field (the odds bar). */
  children?: ReactNode;
}

const keyOf = (r: GroupRef) => `${r.side}:${r.key}`;
/** Bottom band of the field where the space fades into the page; kept free of ships. Matches the CSS. */
const FADE = 150;
/** Width of the app column (CSS .app): ships stay inside it, the backdrop spans the window. */
const COLUMN = 460;
const ODDS_BAR = 62; // the header (odds and wordmark) over the top of the field, until it can be measured

export function Battlefield({ attacker, defender, selected, onSelect, onAdd, children }: Props) {
  const field = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const stage = useRef<Stage | null>(null);
  const [noGL, setNoGL] = useState(false);
  const [size, setSize] = useState<{ W: number; H: number } | null>(null);
  const [layout, setLayout] = useState<StageLayout | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const [paths, setPaths] = useState({ hover: '', selected: '' });

  const specs = useMemo(() => {
    const spec = (f: FleetProps): FleetSpec => ({
      look: f.look,
      groups: f.groups.map((g) => ({ key: keyOf(g.ref), model: g.model, count: g.count, initiative: g.initiative })),
    });
    return { a: spec(attacker), d: spec(defender) };
  }, [attacker, defender]);
  const sceneKey = JSON.stringify(specs);
  /** Top band kept clear of ships: down to the bottom of the odds bar (title, notch included), plus a gap. */
  const safeTop = () => {
    const f = field.current, bar = f?.querySelector('.odds-bar');
    if (!f || !bar) return ODDS_BAR + 8;
    return bar.getBoundingClientRect().bottom - f.getBoundingClientRect().top + 8;
  };
  // A label shows while its group is hovered or selected, so two can be up at once: after each Label
  // has placed itself (child layout effects run first), push a shown label that overlaps one higher
  // up to just below it. Hidden labels don't count.
  useLayoutEffect(() => {
    const els = [...(field.current?.querySelectorAll<HTMLElement>('.label.hot') ?? [])];
    const boxes = els.map((e) => ({ e, x0: e.offsetLeft, x1: e.offsetLeft + e.offsetWidth, y0: e.offsetTop, h: e.offsetHeight }));
    boxes.sort((a, b) => a.y0 - b.y0);
    const placed: typeof boxes = [];
    for (const b of boxes) {
      for (let moved = true; moved; ) {
        moved = false;
        for (const p of placed)
          if (b.x0 < p.x1 + 6 && b.x1 > p.x0 - 6 && b.y0 < p.y0 + p.h + 3 && b.y0 + b.h > p.y0 - 3) {
            b.y0 = p.y0 + p.h + 3;
            moved = true;
          }
      }
      b.e.style.top = b.y0 + 'px';
      placed.push(b);
    }
  });
  /** True once the first build has finished. */
  const built = useRef(false);

  useEffect(() => {
    try {
      stage.current = new Stage(canvas.current!);
    } catch (err) {
      console.warn('No WebGL; showing the fleet list instead.', err);
      setNoGL(true);
    }
    // Runs after layout, before paint: the canvas follows the new size in the same frame (no stretched
    // frame); the full re-frame waits until resizing settles (the build effect's debounce).
    const ro = new ResizeObserver(() => {
      const el = field.current;
      if (!el) return;
      const W = el.clientWidth, H = el.clientHeight;
      if (built.current && stage.current && W >= 10 && H >= 10) setLayout(stage.current.resize(W, H));
      setSize((s) => (s && s.W === W && s.H === H ? s : { W, H }));
    });
    ro.observe(field.current!);
    return () => {
      ro.disconnect();
      stage.current?.dispose();
      stage.current = null;
    };
  }, []);

  // Rebuild when the fleets or the size change; quick −/+ taps settle first.
  useEffect(() => {
    const st = stage.current;
    if (!st || !size || size.W < 10 || size.H < 10) return;
    let live = true;
    const run = () =>
      void st.build(specs.a, specs.d, size.W, size.H, FADE, Math.min(size.W, COLUMN), safeTop()).then((l) => {
        if (!live || !l) return;
        built.current = true;
        setLayout(l);
      });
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
  }, [sceneKey, size]);

  const selKey = selected ? keyOf(selected) : null;
  useEffect(() => {
    if (stage.current && layout) setPaths(stage.current.paint(hover, selKey));
  }, [layout, hover, selKey]);

  const refOf = (key: string | null): GroupRef | null => {
    if (!key) return null;
    const i = key.indexOf(':');
    return { side: key.slice(0, i) as SideId, key: key.slice(i + 1) };
  };
  const at = (e: React.PointerEvent | React.MouseEvent) => {
    const r = canvas.current!.getBoundingClientRect();
    return stage.current?.pick(e.clientX - r.left, e.clientY - r.top) ?? null;
  };

  const groups = [...attacker.groups, ...defender.groups];
  const W = size?.W ?? 0, H = size?.H ?? 0;

  if (noGL) {
    return (
      <div className="field flat">
        {children}
        <div className="flat-list">
          {(['attacker', 'defender'] as const).map((side) => {
            const f = side === 'attacker' ? attacker : defender;
            return (
              <div key={side} className="flat-side" style={{ '--c': glowCss(f.look) } as React.CSSProperties}>
                {f.groups.map((g) => (
                  <button key={g.ref.key} className={'flat-group' + (sameRef(g.ref, selected) ? ' sel' : '')} onClick={() => onSelect(sameRef(g.ref, selected) ? null : g.ref)}>
                    <b>{g.count}×</b>
                    {g.label.replace(/^\d+× /, '')}
                  </button>
                ))}
                <button className="fbtn flat" aria-label="Add ships" onClick={() => onAdd(side)}>
                  +
                </button>
              </div>
            );
          })}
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
        {paths.hover && <path className="hov" d={paths.hover} />}
        {paths.selected && <path className="sel" d={paths.selected} />}
      </svg>
      {layout &&
        groups.map((g) => {
          const k = keyOf(g.ref);
          const box = layout.groups.find((x) => x.key === k)?.box;
          if (!box || g.count === 0) return null;
          const look = g.ref.side === 'attacker' ? attacker.look : defender.look;
          return <Label key={k} g={g} box={box} W={W} H={H} color={glowCss(look)} hot={k === hover || k === selKey} />;
        })}
      {layout && (
        <>
          <AddButton side="attacker" box={layout.attacker} groups={layout.groups.map((g) => g.box)} W={W} H={H} top={safeTop()} onAdd={onAdd} />
          <AddButton side="defender" box={layout.defender} groups={layout.groups.map((g) => g.box)} W={W} H={H} top={safeTop()} onAdd={onAdd} />
        </>
      )}
      {children}
    </div>
  );
}

/** "8× Interceptors": centred under the group (above it if there's no room), shown when hot. */
function Label({ g, box, W, H, color, hot }: { g: GroupInfo; box: { x0: number; x1: number; y0: number; y1: number }; W: number; H: number; color: string; hot: boolean }) {
  const el = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const e = el.current;
    if (!e) return;
    const lw = e.offsetWidth, lh = e.offsetHeight;
    let top = box.y1 + LABEL_GAP;
    if (top + lh > H - 6) top = box.y0 - lh - LABEL_GAP;
    e.style.left = Math.max(6, Math.min(W - lw - 6, (box.x0 + box.x1) / 2 - lw / 2)) + 'px';
    e.style.top = Math.max(6, top) + 'px';
  });
  return (
    <div ref={el} className={'label' + (hot ? ' hot' : '')} style={{ '--c': color } as React.CSSProperties}>
      <span className="label-name">{g.name}</span>
      <Fingerprint p={g.profile} />
    </div>
  );
}

const BTN = 36;
/** Space between a group's ships and its label (below them, or above when there's no room). */
const LABEL_GAP = 36;
type Rect = { x0: number; x1: number; y0: number; y1: number };

/**
 * The fleet's + button: beside its fleet's outer edge, behind it (lower fleet: left, level with
 * its rear/bottom; upper fleet: right, level with its rear/top), moved further back first, then the
 * other way, until it's clear of every group and its label.
 */
function AddButton({ side, box, groups, W, H, top, onAdd }: { side: SideId; box: Rect | null; groups: Rect[]; W: number; H: number; top: number; onAdd: (s: SideId) => void }) {
  // Just outside the fleet's outer edge (left of the lower fleet, right of the upper), at least
  // 24 px in from the window's edge.
  const gap = 18, margin = 24;
  const left =
    side === 'attacker'
      ? Math.max(margin, (box?.x0 ?? margin + BTN + gap) - gap - BTN)
      : Math.min(W - margin - BTN, (box?.x1 ?? W - margin - BTN - gap) + gap);
  const lo = top, hi = H - FADE - BTN;
  const back = side === 'attacker' ? 1 : -1; // screen direction of the fleet's rear
  const want = box ? (side === 'attacker' ? box.y1 - BTN / 2 : box.y0 - BTN / 2) : (lo + hi) / 2;
  // Groups grown by a margin, and downward by the label that shows under them.
  const blocked = groups.map((g) => ({ x0: g.x0 - 8, x1: g.x1 + 8, y0: g.y0 - 8, y1: g.y1 + LABEL_GAP + 30 }));
  const clear = (y: number) => !blocked.some((b) => left < b.x1 && left + BTN > b.x0 && y < b.y1 && y + BTN > b.y0);
  let y = Math.max(lo, Math.min(hi, want));
  for (let d = 0; d < H; d += 4) {
    const c = [want + back * d, want - back * d].map((v) => Math.max(lo, Math.min(hi, v))).find(clear);
    if (c !== undefined) {
      y = c;
      break;
    }
  }
  return (
    <button className={'fbtn ' + side} data-tip="Add to fleet" style={{ left, top: y }} aria-label={`Add ships to ${side === 'attacker' ? 'the lower' : 'the upper'} fleet`} onClick={() => onAdd(side)}>
      {/* Outline and + drawn together in one colour, so the whole button has one opacity; tight dashes. */}
      <svg viewBox="0 0 36 36" aria-hidden>
        <rect x="0.75" y="0.75" width="34.5" height="34.5" rx="3" fill="none" stroke="currentColor" strokeWidth="1.5" strokeDasharray="3 3" />
        <path d="M18 12v12M12 18h12" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      </svg>
    </button>
  );
}
