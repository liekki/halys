// Glyphs drawn after the player board's.
import type { CSSProperties } from 'react';

export const starPoints = (n = 7, r = 50, ri = 35) =>
  Array.from({ length: n * 2 }, (_, i) => {
    const a = (Math.PI * i) / n - Math.PI / 2, q = i % 2 ? ri : r;
    return `${50 + q * Math.cos(a)},${50 + q * Math.sin(a)}`;
  }).join(' ');

export const Bolt = ({ fill = '#fff' }: { fill?: string }) => (
  <svg viewBox="0 0 88 86">
    <path d="M49.1 0 L49 31.9 L0 29 L46.5 85.2 L41.6 48.5 L87.8 49.9 Z" fill={fill} />
  </svg>
);

export const Hex = () => (
  <svg viewBox="0 0 100 100" style={{ width: '.9em' }}>
    <polygon points="28,6 72,6 95,50 72,94 28,94 5,50" fill="none" stroke="#fff" strokeWidth="8" strokeLinejoin="miter" />
  </svg>
);

export const HullIcon = () => (
  <svg viewBox="0 0 100 100" style={{ width: '.95em' }}>
    <circle cx="50" cy="50" r="44" fill="none" stroke="#fff" strokeWidth="8" />
    <polygon points={starPoints(7, 30, 19)} fill="#fff" />
  </svg>
);

export const Chevron = () => (
  <svg viewBox="0 0 100 74">
    <path d="M50 0 L100 74 L65 74 L50 53 L35 74 L0 74 Z" fill="#fff" />
  </svg>
);

export const Reset = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <path d="M20 12a8 8 0 1 1-2.34-5.66L20 8.7" />
    <path d="M20 3.7v5h-5" />
  </svg>
);

export const Close = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round">
    <path d="M5 5 L19 19 M19 5 L5 19" />
  </svg>
);

export const NoDrive = () => (
  <svg viewBox="0 0 40 40">
    <polygon points="11,3 29,3 38,20 29,37 11,37 2,20" fill="none" stroke="#fff" strokeWidth="3" />
    <path d="M10 10 L30 30 M30 10 L10 30" stroke="#fff" strokeWidth="3" />
  </svg>
);

/** Missile mark above a missile's dice: a capsule with a fin at each end, in the dice colour. */
export const Rocket = ({ color }: { color: string }) => (
  <svg className="rocket" viewBox="0 0 100 46">
    <path d="M4 8 L24 17 L24 29 L4 38 Z M96 8 L76 17 L76 29 L96 38 Z" fill={color} stroke="#14171c" strokeWidth="3" strokeLinejoin="round" />
    <rect x="22" y="5" width="56" height="36" rx="7" fill={color} stroke="#14171c" strokeWidth="3" />
  </svg>
);

export const Minus = () => (
  <svg viewBox="0 0 12 12">
    <rect x="1" y="5" width="10" height="2" fill="#fff" />
  </svg>
);
export const Plus = () => (
  <svg viewBox="0 0 12 12">
    <rect x="1" y="5" width="10" height="2" fill="#fff" />
    <rect x="5" y="1" width="2" height="10" fill="#fff" />
  </svg>
);

/** A die face: same-size stars in the tiles' fixed patterns for 1-4 damage. */
const PIPS: Record<number, [number, number][]> = {
  1: [[50, 50]],
  2: [[29, 50], [71, 50]],
  3: [[29, 31], [71, 31], [50, 70]],
  4: [[29, 30], [71, 30], [29, 70], [71, 70]],
};
const pip = starPoints(7, 19, 12.5);
export function DieFace({ dmg }: { dmg: number }) {
  // dmg 0: a Rift die, plain pink with no marks.
  if (dmg === 0) return <svg viewBox="0 0 100 100" />;
  return (
    <svg viewBox="0 0 100 100">
      {PIPS[Math.min(Math.max(dmg, 1), 4)].map(([x, y], i) => (
        <polygon key={i} points={pip} fill="#14171c" transform={`translate(${x - 50} ${y - 50})`} />
      ))}
    </svg>
  );
}

export function Die({ color, dmg, className = 'die', style }: { color: string; dmg: number; className?: string; style?: CSSProperties }) {
  return (
    <div className={className} style={{ background: color, ...style }}>
      <DieFace dmg={dmg} />
    </div>
  );
}

/** The pointed outline of a name tab; its box is the tab's. */
export const TabEdge = () => (
  <svg className="edge" viewBox="0 0 100 100" preserveAspectRatio="none">
    <path d="M0 1 H94 L99.5 50 L94 99 H0 Z" fill="#ffffff1c" />
    <path d="M0 1 H94 L99.5 50 L94 99 H0" fill="none" stroke="#e9f1fa" strokeWidth="1.6" vectorEffect="non-scaling-stroke" />
  </svg>
);
