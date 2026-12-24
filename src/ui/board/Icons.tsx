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

/** The board's bolt, struck through in the text colour. The dark line under the stroke parts the two. */
export const NoPower = () => (
  <svg viewBox="-6 -8 100 100" aria-hidden>
    <path d="M49.1 0 L49 31.9 L0 29 L46.5 85.2 L41.6 48.5 L87.8 49.9 Z" fill="#fff" />
    <path d="M4 4 L84 80" stroke="#1a0d10" strokeWidth="18" />
    <path d="M0 0 L88 84" stroke="currentColor" strokeWidth="9" />
  </svg>
);

export const Hex = () => (
  <svg viewBox="0 0 100 100" style={{ width: '.9em' }}>
    <polygon points="28,6 72,6 95,50 72,94 28,94 5,50" fill="none" stroke="#fff" strokeWidth="8" strokeLinejoin="miter" />
  </svg>
);

/** Jump Drive: a sector and all its neighbours. */
export const JumpIcon = () => (
  <svg viewBox="0 0 100 100" className="jump">
    <path d="M67.0,50.0L58.5,64.7L41.5,64.7L33.0,50.0L41.5,35.3L58.5,35.3ZM92.5,64.7L84.0,79.4L67.0,79.4L58.5,64.7L67.0,50.0L84.0,50.0ZM67.0,79.4L58.5,94.2L41.5,94.2L33.0,79.4L41.5,64.7L58.5,64.7ZM41.5,64.7L33.0,79.4L16.0,79.4L7.5,64.7L16.0,50.0L33.0,50.0ZM41.5,35.3L33.0,50.0L16.0,50.0L7.5,35.3L16.0,20.6L33.0,20.6ZM67.0,20.6L58.5,35.3L41.5,35.3L33.0,20.6L41.5,5.8L58.5,5.8ZM92.5,35.3L84.0,50.0L67.0,50.0L58.5,35.3L67.0,20.6L84.0,20.6Z" fill="none" stroke="#fff" strokeWidth="5" strokeLinejoin="miter" />
  </svg>
);

export const HullIcon = () => (
  <svg viewBox="0 0 100 100" style={{ width: '.95em' }}>
    <circle cx="50" cy="50" r="44" fill="none" stroke="#fff" strokeWidth="8" />
    <polygon points={starPoints(7, 30, 19)} fill="#fff" />
  </svg>
);

/** Morph Shield's repair: a diagonal cross with a damage star cut out. */
export const RepairIcon = () => (
  <svg viewBox="0 0 100 100" className="repair">
    <path d="M28 4 L50 26 L72 4 L96 28 L74 50 L96 72 L72 96 L50 74 L28 96 L4 72 L26 50 L4 28 Z" fill="#fff" />
    <polygon points={starPoints(7, 19, 11)} fill="#14171c" />
  </svg>
);

export const Chevron = () => (
  <svg viewBox="0 0 100 74">
    <path d="M50 0 L100 74 L65 74 L50 53 L35 74 L0 74 Z" fill="#fff" />
  </svg>
);

/** GitHub's mark. */
export const GitHub = () => (
  <svg viewBox="0 0 16 16" fill="currentColor" aria-hidden>
    <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8Z" />
  </svg>
);

export const Reset = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <path d="M20 12a8 8 0 1 1-2.34-5.66L20 8.7" />
    <path d="M20 3.7v5h-5" />
  </svg>
);

export const Undo = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
    <path d="M8.5 4L4 8.5 8.5 13" />
    <path d="M4 8.5h10a5.75 5.75 0 0 1 0 11.5H8" />
  </svg>
);

export const Redo = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
    <path d="M15.5 4L20 8.5 15.5 13" />
    <path d="M20 8.5H10a5.75 5.75 0 0 0 0 11.5h6" />
  </svg>
);

/** Saved battles: a bookmark. */
export const Bookmark = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinejoin="round" aria-hidden>
    <path d="M5.5 3h13v18L12 15.8 5.5 21z" />
  </svg>
);

export const Share = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <path d="M12 15V3M7.5 7L12 2.5 16.5 7M7 11H4.5v10h15V11H17" />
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

/** Hangs from a name tab: the tab's fill and a fainter line, with its inner corner cut along the tab's point. */
export const HangingEdge = () => (
  <svg className="edge" viewBox="0 0 100 100" preserveAspectRatio="none">
    <path d="M0 0 H99.3 V60 L93 99 H0 Z" fill="#262a30" />
    <path d="M99.3 0 V60 L93 99 H0" fill="none" stroke="#e9f1fa80" strokeWidth="1.6" vectorEffect="non-scaling-stroke" />
  </svg>
);

export const CameraIcon = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round">
    <path d="M3 7.5h4L8.8 5h6.4L17 7.5h4V19H3Z" />
    <circle cx="12" cy="13" r="3.6" />
  </svg>
);
