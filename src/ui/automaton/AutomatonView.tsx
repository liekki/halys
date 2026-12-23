// Full-screen drawing of the battle as a finite-state machine, in the manner of a textbook.
// Drag to pan, pinch or scroll to zoom.
import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { AutomatonRequest, AutomatonResponse } from '../../automaton.worker';
import { DRAW_LIMITS } from '../../combat/automaton';
import type { ActivationOrder, Battle } from '../../combat/types';
import type { Drawing } from './layout';

interface Props {
  battle: Battle;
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
const count = (n: number) => n.toLocaleString('en-US');

export function AutomatonView({ battle, order, onClose }: Props) {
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
    worker.postMessage({ battle, order } satisfies AutomatonRequest);
    return () => worker.terminate();
  }, [battle, order, rerolls]);

  const drawing = reply && 'drawing' in reply ? reply.drawing : null;
  let message = 'Drawing…';
  if (rerolls) message = 'Lyra rerolls can’t be drawn yet. Set them to 0 to see the machine.';
  else if (reply && 'tooLarge' in reply)
    message = `This machine has more than ${count(DRAW_LIMITS[reply.tooLarge])} ${reply.tooLarge}, too many to draw. Try fewer ships.`;
  else if (reply && 'error' in reply) message = reply.error;

  return (
    <div className="automaton" role="dialog" aria-modal="true" aria-label="The battle as a state machine">
      {drawing ? <Canvas drawing={drawing} /> : <p className="automaton-message" role="status">{message}</p>}
      {drawing && (
        <p className="automaton-caption">
          {count(drawing.states)} states, {count(drawing.transitions)} transitions. A = lower fleet, D = upper fleet.
        </p>
      )}
      <button className="automaton-close" onClick={onClose} aria-label="Close" autoFocus>
        ×
      </button>
    </div>
  );
}

function Canvas({ drawing }: { drawing: Drawing }) {
  const svg = useRef<SVGSVGElement>(null);
  const layer = useRef<SVGGElement>(null);

  // Panning moves one group directly: React never re-renders the drawing.
  useLayoutEffect(() => {
    const el = svg.current!;
    const { box } = drawing;
    const view = { x: 0, y: 0, k: 1 };
    let fitted = 1;
    let touched = false;
    const apply = () => {
      layer.current!.setAttribute('transform', `translate(${view.x} ${view.y}) scale(${view.k})`);
      el.classList.toggle('far', view.k * NAME_SIZE < MIN_TEXT);
      el.classList.toggle('undashed', view.k < MIN_DASH_SCALE);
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
    const down = (e: PointerEvent) => {
      if (fingers.size === 2) return;
      el.setPointerCapture(e.pointerId);
      fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    };
    const move = (e: PointerEvent) => {
      if (!fingers.has(e.pointerId)) return;
      const before = grip();
      fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      const after = grip();
      touched = true;
      view.x += after.x - before.x;
      view.y += after.y - before.y;
      if (before.spread > 0 && after.spread > 0) zoom(after.spread / before.spread, after.x, after.y);
      apply();
    };
    const up = (e: PointerEvent) => fingers.delete(e.pointerId);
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
    el.addEventListener('wheel', wheel, { passive: false });
    return () => {
      watch.disconnect();
      el.removeEventListener('pointerdown', down);
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
      el.removeEventListener('wheel', wheel);
    };
  }, [drawing]);

  return (
    <svg ref={svg} className="automaton-canvas" aria-hidden>
      <g ref={layer}>
        <Machine drawing={drawing} />
      </g>
    </svg>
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
