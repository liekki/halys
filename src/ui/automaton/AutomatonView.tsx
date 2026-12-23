// Full-screen drawing of the battle as a finite-state machine, in the manner of a textbook.
// Drag to pan, pinch or scroll to zoom, hover or tap a state to read what it means.
import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { AutomatonRequest, AutomatonResponse } from '../../automaton.worker';
import { DRAW_LIMITS } from '../../combat/automaton';
import type { ActivationOrder } from '../../combat/types';
import type { BuiltBattle } from '../../state/toBattle';
import type { Drawing } from './layout';

interface Props {
  built: BuiltBattle;
  order?: ActivationOrder;
  onClose: () => void;
}

const ENDING_NAMES = { attacker: 'A wins', defender: 'D wins', draw: 'Draw' };
/** State names smaller than this on screen, in pixels, are hidden. */
const MIN_TEXT = 5;
const NAME_SIZE = 13;
/** Below this scale a dash is about a pixel long: too small to see, but slow to draw by the thousand. */
const MIN_DASH_SCALE = 0.3;
const MAX_SCALE = 4;
/** How far from a state's centre still counts as pointing at it, in pixels, however small it is drawn. */
const REACH = { mouse: 8, touch: 22 };
/** A press that moves less than this is a tap. */
const TAP_SLOP = 6;
const count = (n: number) => n.toLocaleString('en-US');

export function AutomatonView({ built, order, onClose }: Props) {
  const { battle, attackerLabels, defenderLabels } = built;
  const rerolls = (battle.attacker.rerolls ?? 0) + (battle.defender.rerolls ?? 0) > 0;
  const [reply, setReply] = useState<AutomatonResponse | null>(null);

  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, [onClose]);

  useEffect(() => {
    if (rerolls) return;
    const worker = new Worker(new URL('../../automaton.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (e: MessageEvent<AutomatonResponse>) => setReply(e.data);
    worker.onerror = (e) => setReply({ error: e.message || 'The drawing failed.' });
    worker.postMessage({ battle, order, labels: [attackerLabels, defenderLabels] } satisfies AutomatonRequest);
    return () => worker.terminate();
  }, [battle, order, attackerLabels, defenderLabels, rerolls]);

  const done = reply && 'drawing' in reply ? reply : null;
  let message = 'Drawing…';
  if (rerolls) message = 'Lyra rerolls can’t be drawn yet. Set them to 0 to see the machine.';
  else if (reply && 'tooLarge' in reply)
    message = `This machine has more than ${count(DRAW_LIMITS[reply.tooLarge])} ${reply.tooLarge}, too many to draw. Try fewer ships.`;
  else if (reply && 'error' in reply) message = reply.error;

  return (
    <div className="automaton" role="dialog" aria-modal="true" aria-label="The battle as a state machine">
      {done ? <Canvas drawing={done.drawing} notes={done.notes} /> : <p className="automaton-message" role="status">{message}</p>}
      {done && (
        <p className="automaton-caption">
          {count(done.drawing.states)} states, {count(done.drawing.transitions)} transitions. A = lower fleet, D = upper fleet.
          <br />
          Point at or tap a state to see what it means.
        </p>
      )}
      <button className="automaton-close" onClick={onClose} aria-label="Close" autoFocus>
        ×
      </button>
    </div>
  );
}

function Canvas({ drawing, notes }: { drawing: Drawing; notes: string[][] }) {
  const svg = useRef<SVGSVGElement>(null);
  const layer = useRef<SVGGElement>(null);
  const note = useRef<HTMLDivElement>(null);
  const [picked, setPicked] = useState<number | null>(null);
  const pickedNow = useRef<number | null>(null);
  const placeNote = useRef(() => {});
  useLayoutEffect(() => placeNote.current(), [picked]);

  // Panning moves one group (and the note) directly: React never re-renders the drawing.
  useLayoutEffect(() => {
    const el = svg.current!;
    const { box } = drawing;
    const view = { x: 0, y: 0, k: 1 };
    let fitted = 1;
    let touched = false;
    const pick = (i: number | null) => {
      if (i === pickedNow.current) return;
      pickedNow.current = i;
      setPicked(i);
    };
    /** The nearest state to a point on screen, if it is close enough. */
    const stateAt = (x: number, y: number, reach: number) => {
      let best: number | null = null;
      let nearest = Infinity;
      drawing.nodes.forEach((n, i) => {
        const d = Math.hypot(n.x * view.k + view.x - x, n.y * view.k + view.y - y);
        if (d < nearest && d <= Math.max(reach, n.r * view.k)) [best, nearest] = [i, d];
      });
      return best;
    };
    /** Above its state, or below where there is no room; always on screen. */
    placeNote.current = () => {
      const box = note.current;
      if (!box || pickedNow.current === null) return;
      const n = drawing.nodes[pickedNow.current];
      const gap = n.r * view.k + 10;
      const x = n.x * view.k + view.x - box.offsetWidth / 2;
      const y = n.y * view.k + view.y;
      const left = Math.max(8, Math.min(el.clientWidth - box.offsetWidth - 8, x));
      const top = y - gap - box.offsetHeight < 8 ? y + gap : y - gap - box.offsetHeight;
      box.style.transform = `translate(${Math.round(left)}px, ${Math.round(top)}px)`;
    };
    const apply = () => {
      layer.current!.setAttribute('transform', `translate(${view.x} ${view.y}) scale(${view.k})`);
      el.classList.toggle('far', view.k * NAME_SIZE < MIN_TEXT);
      el.classList.toggle('undashed', view.k < MIN_DASH_SCALE);
      placeNote.current();
    };
    const fit = () => {
      const { width, height } = el.getBoundingClientRect();
      fitted = Math.min(width / box.w, height / box.h, 1.6);
      if (touched) return;
      view.k = fitted;
      view.x = (width - box.w * view.k) / 2 - box.x * view.k;
      view.y = (height - box.h * view.k) / 2 - box.y * view.k;
      apply();
    };
    /** Zooms about a point on screen. */
    const zoom = (factor: number, cx: number, cy: number) => {
      const k = Math.min(MAX_SCALE, Math.max(fitted * 0.8, view.k * factor));
      view.x = cx - ((cx - view.x) * k) / view.k;
      view.y = cy - ((cy - view.y) * k) / view.k;
      view.k = k;
    };

    const fingers = new Map<number, { x: number; y: number }>();
    const grip = () => {
      const [a, b = a] = [...fingers.values()];
      return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, spread: Math.hypot(a.x - b.x, a.y - b.y) };
    };
    let press: { x: number; y: number } | null = null;
    const down = (e: PointerEvent) => {
      press = fingers.size === 0 ? { x: e.clientX, y: e.clientY } : null; // two fingers never tap
      if (fingers.size === 2) return;
      el.setPointerCapture(e.pointerId);
      fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    };
    const move = (e: PointerEvent) => {
      if (!fingers.has(e.pointerId)) {
        if (e.pointerType === 'mouse') pick(stateAt(e.clientX, e.clientY, REACH.mouse));
        return;
      }
      if (press) {
        if (Math.hypot(e.clientX - press.x, e.clientY - press.y) < TAP_SLOP) return;
        press = null;
      }
      const before = grip();
      fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      const after = grip();
      touched = true;
      view.x += after.x - before.x;
      view.y += after.y - before.y;
      if (before.spread > 0 && after.spread > 0) zoom(after.spread / before.spread, after.x, after.y);
      apply();
    };
    const up = (e: PointerEvent) => {
      fingers.delete(e.pointerId);
      if (press && e.type === 'pointerup') pick(stateAt(e.clientX, e.clientY, e.pointerType === 'mouse' ? REACH.mouse : REACH.touch));
      press = null;
    };
    const leave = (e: PointerEvent) => {
      if (e.pointerType === 'mouse' && fingers.size === 0) pick(null);
    };
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      touched = true;
      const pixels = e.deltaMode === 0 ? e.deltaY : e.deltaY * 16;
      zoom(Math.exp(-pixels * (e.ctrlKey ? 0.01 : 0.002)), e.clientX, e.clientY);
      apply();
    };

    const watch = new ResizeObserver(fit);
    watch.observe(el);
    fit();
    el.addEventListener('pointerdown', down);
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
    el.addEventListener('pointerleave', leave);
    el.addEventListener('wheel', wheel, { passive: false });
    return () => {
      watch.disconnect();
      el.removeEventListener('pointerdown', down);
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
      el.removeEventListener('pointerleave', leave);
      el.removeEventListener('wheel', wheel);
    };
  }, [drawing]);

  const at = picked === null ? null : drawing.nodes[picked];
  return (
    <>
      <svg ref={svg} className="automaton-canvas" aria-hidden>
        <g ref={layer}>
          <Machine drawing={drawing} />
          {at && <circle className="picked" cx={at.x} cy={at.y} r={at.r} />}
        </g>
      </svg>
      {at && (
        <div ref={note} className="automaton-note" role="status">
          <b>{at.ending ? ENDING_NAMES[at.ending] : <>q<sub>{picked}</sub></>}</b>
          {notes[picked!].map((line) => (
            <span key={line}>{line}</span>
          ))}
        </div>
      )}
    </>
  );
}

const Machine = memo(function Machine({ drawing }: { drawing: Drawing }) {
  return (
    <>
      <path className="arrows" d={drawing.solid} />
      <path className="arrows dashed" d={drawing.dashed} />
      <path className="heads" d={drawing.heads} />
      {drawing.nodes.map((n, i) => (
        <g key={i} transform={`translate(${n.x} ${n.y})`}>
          <circle r={n.r} />
          {n.ending && <circle r={n.r - 3} />}
          <text dy=".32em" fontSize={n.ending ? 11 : NAME_SIZE}>
            {n.ending ? (
              ENDING_NAMES[n.ending]
            ) : (
              <>
                q<tspan dy=".35em" fontSize="8.5" fontStyle="normal">{i}</tspan>
              </>
            )}
          </text>
        </g>
      ))}
      {drawing.labels.map((l, i) => (
        <g key={i} className="chance" transform={`translate(${l.x} ${l.y})`}>
          <rect x={-l.text.length * 2.9 - 1} y="-6" width={l.text.length * 5.8 + 2} height="12" />
          <text dy=".32em">{l.text}</text>
        </g>
      ))}
    </>
  );
});
