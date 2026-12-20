// Base initiative, as printed beside the blueprint: a column of chevrons inside a bracket, hooked to
// the panel outline by a thin circuit line that leaves the top of the outline, steps down diagonally
// into the bracket, and leaves it the same way below, ending on the outline of the column below.
import type { LaidColumn } from '../../data/boardLayout';

export function InitBracket({ cols, n, U }: { cols: LaidColumn[]; n: number; U: number }) {
  const top = cols.filter((c) => c.y === 0).pop();
  if (!top || n <= 0) return null;
  const edge = (top.x + 1) * U + 7; // right edge of the panel's outer line
  const cw = 0.14 * U, ch = cw * 0.74, step = ch * 1.25; // same size as a part's chevrons
  const bw = 0.2 * U, tick = 0.035 * U, pad = 0.045 * U, jog = 0.055 * U;
  const cx = edge + 0.15 * U, y0 = -5 + 2 * jog, y1 = y0 + pad * 2 + step * (n - 1) + ch;
  const x0 = cx - bw / 2, x1 = cx + bw / 2;
  const below = cols.find((c) => c.x === top.x + 1);
  const end = below ? below.y * U - Math.round(0.05 * U) : y1 + 2 * jog + 0.1 * U;
  const line =
    `M${edge - 1} -5 H${cx - jog} L${cx} ${-5 + jog} V${y0}` +
    ` M${x0} ${y0 + tick} V${y0} H${x1} V${y0 + tick}` +
    ` M${x0} ${y1 - tick} V${y1} H${x1} V${y1 - tick}` +
    ` M${cx} ${y1} V${y1 + jog} L${cx - jog} ${y1 + 2 * jog} V${Math.max(end, y1 + 2 * jog)}`;
  const chev = (k: number) => {
    const x = cx - cw / 2, y = y0 + pad + k * step;
    return `M${cx} ${y} L${x + cw} ${y + ch} L${cx + cw * 0.15} ${y + ch} L${cx} ${y + ch * 0.72} L${cx - cw * 0.15} ${y + ch} L${x} ${y + ch} Z`;
  };
  return (
    <svg style={{ position: 'absolute', left: 0, top: 0, overflow: 'visible', pointerEvents: 'none' }} width="1" height="1" aria-label={`Base initiative ${n}`}>
      <path d={line} fill="none" stroke="#d5dde4" strokeWidth="1.5" />
      <path d={Array.from({ length: n }, (_, k) => chev(k)).join('')} fill="#eef2f5" />
    </svg>
  );
}
