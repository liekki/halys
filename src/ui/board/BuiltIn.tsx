// What is built into a blueprint, as printed on the player boards: a blue plate with cut corners, the
// computer, shield or hull above the energy, wired to the panel outline by pairs of thin circuit lines.
// Sizes were measured on photos of the boards, in slot units.
import type { LaidColumn, PlatePlace } from '../../data/boardLayout';
import { Bolt, HullIcon } from './Icons';

export interface BuiltInParts {
  computer?: number;
  shield?: number;
  hull?: number;
  energy?: number;
}

const OUTLINE = 0.05; // how far the panel's outer line lies outside the slots
const GAP = 0.05; // between that line and the plate or the ends of the wires
const SQUARE = 0.28; // computer or shield
/** Two wires leave the plate this far apart, run out, then step towards the frame. */
const WIRES = [
  { at: 0, out: 0.05 },
  { at: 0.045, out: 0.068 },
];
const STEP = { x: 0.058, y: 0.09 };

/** The plate's size, and the middle of each row from its top. */
function plate({ computer, shield, hull, energy }: BuiltInParts) {
  const square = !!(computer || shield);
  if (!(square || hull)) return energy ? { w: 0.36, h: 0.29, rows: [0.145] } : null;
  if (energy) return { w: 0.51, h: 0.67, rows: [0.21, 0.51] };
  return square ? { w: 0.44, h: 0.39, rows: [0.195] } : { w: 0.36, h: 0.29, rows: [0.145] };
}

/** Where the plate goes, or null when there is nothing on it. `y` is its top, `edge` the slots' edge it hangs from. */
export function platePlace(parts: BuiltInParts, cols: LaidColumn[], at: PlatePlace) {
  const size = plate(parts), col = cols.find((c) => c.x === at.x);
  if (!size || !col) return null;
  const dys = col.nodes.map((n) => n.dy), edge = at.above ? col.y + Math.min(...dys) : col.y + Math.max(...dys) + 1, off = OUTLINE + GAP;
  return { ...size, edge, y: at.above ? edge - off - size.h : edge + off };
}

export function BuiltIn({ parts, cols, at, U }: { parts: BuiltInParts; cols: LaidColumn[]; at: PlatePlace; U: number }) {
  const p = platePlace(parts, cols, at);
  if (!p) return null;
  const { computer, shield, hull, energy } = parts, { w, h, rows } = p, wide = at.w ?? 1, mid = at.x + wide / 2;
  // Drawn as hanging below the frame, with 0,0 at the plate's top middle; mirrored when it stands above.
  const pt = (x: number, y: number) => `${((mid + x) * U + 1).toFixed(1)} ${((p.y + (at.above ? h - y : y)) * U + 1).toFixed(1)}`;
  const reach = wide / 2 - OUTLINE - GAP, l = -w / 2, cut = h < 0.35 ? 0.045 : 0.075, b = h - cut; // cut: the corners
  const outline = `M${pt(l + cut, 0)} L${pt(-l - cut, 0)} L${pt(-l, cut)} L${pt(-l, b)} L${pt(-l - cut, h)} L${pt(l + cut, h)} L${pt(l, b)} L${pt(l, cut)} Z`;
  const hooks = rows.length > 1 ? [0.115, 0.505] : [0.115], open = !cols.some((c) => c.x === at.x - 1);
  const wires = [-1, 1].flatMap((s) =>
    hooks.flatMap((y, i) =>
      WIRES.map(({ at: down, out }, k) => {
        const x = w / 2 + out, x2 = x + STEP.x, y1 = y + down, y2 = y1 - STEP.y;
        const start = `M${pt((s * w) / 2, y1)} L${pt(s * x, y1)} L${pt(s * x2, y2)}`;
        // On a side without slots the first wire ends on the outline's corner, and the lower ones on the upper.
        if (s < 0 && open) {
          if (i) return `${start} L${pt(-x2, hooks[0] + down - STEP.y + 0.03)}`;
          if (!k) return `${start} L${pt(-wide / 2 - OUTLINE, y2)} L${pt(-wide / 2 - OUTLINE, -GAP)}`;
        }
        return `${start} L${pt(s * Math.max(x2, reach - k * 0.02), y2)}`;
      }),
    ),
  );
  const rowY = (i: number) => (p.y + rows[i]) * U + 1, cx = mid * U + 1, num = 0.235 * U;
  /** A number with its symbol, together in the middle of the plate. */
  const amount = (n: number, i: number, icon: React.ReactNode, size: number) => (
    <>
      <text x={cx - 0.015 * U} y={rowY(i)} textAnchor="end" dominantBaseline="central" fontSize={num} fill="#fff">
        {n}
      </text>
      <svg x={cx + 0.005 * U} y={rowY(i) - (size * U) / 2} width={size * U} height={size * U} overflow="visible">
        {icon}
      </svg>
    </>
  );
  const said = [computer && `computer +${computer}`, shield && `shield −${shield}`, hull && `hull ${hull}`, energy && `energy ${energy}`].filter(Boolean).join(', ');
  return (
    <svg className="built-in" width="1" height="1" role="img" aria-label={`Built in: ${said}`}>
      <path d={wires.join(' ')} fill="none" stroke="#d5dde4" strokeWidth="1.2" />
      <path d={outline} fill="#1f4a78" stroke="#e9f1fa" strokeWidth="1.5" />
      {(computer || shield) && (
        <>
          <rect x={cx - (SQUARE * U) / 2} y={rowY(0) - (SQUARE * U) / 2} width={SQUARE * U} height={SQUARE * U} rx={0.055 * U} fill={computer ? '#fff' : '#14171c'} stroke="#fff" strokeWidth="1.5" />
          <text x={cx} y={rowY(0)} textAnchor="middle" dominantBaseline="central" fontSize={0.2 * U} fill={computer ? '#111' : '#fff'}>
            {computer ? `+${computer}` : `−${shield}`}
          </text>
        </>
      )}
      {!!hull && amount(hull, 0, <HullIcon />, 0.17)}
      {!!energy && amount(energy, rows.length - 1, <Bolt />, 0.15)}
    </svg>
  );
}
