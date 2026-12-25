// Parts for one slot: a page of tiles (4×2, or 3×3 on phones) just above the slot, its pointer aimed at the slot's centre.
// Its × closes it, as does tapping outside it (other than on a slot).
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Close } from './board/Icons';
import { PartTile } from './board/PartTile';
import { usePreviewOdds, type Preview } from './previewOdds';
import type { BuiltBattle } from '../state/toBattle';

interface Props {
  options: string[];
  current: string | null;
  /** The selected slot and the panel the picker is positioned in. */
  anchor: HTMLElement;
  container: HTMLElement;
  /** Opened from the keyboard: the focus moves into it. */
  focus: boolean;
  onPick: (id: string | null) => void;
  onClose: () => void;
  /** The battle with the slot as it is (baseline), and with a given part in it; whose odds to show. */
  baseline: BuiltBattle | string;
  withPart: (id: string) => BuiltBattle | string;
  /** Whether the ship would lack the energy a given part uses. */
  lacksEnergy: (id: string) => boolean;
  /** For a part the game has only one of: the ship that has it already, if any. */
  usedOn: (id: string) => string | null;
  side: 'attacker' | 'defender';
}

/** Change in the side's win chance, as a signed pill; nothing when unknown or about zero. */
function Delta({ base, odds, side }: { base: Preview; odds: Preview; side: 'attacker' | 'defender' }) {
  if (!base || base === 'error' || !odds || odds === 'error') return null;
  const win = (o: { attackerWin: number; defenderWin: number }) => (side === 'attacker' ? o.attackerWin : o.defenderWin);
  const d = (win(odds) - win(base)) * 100;
  const shown = Math.abs(d) >= 9.95 ? Math.round(Math.abs(d)).toString() : Math.abs(d).toFixed(1);
  if (shown === '0.0') return null;
  return <span className={'delta ' + (d > 0 ? 'up' : 'down')}>{(d > 0 ? '+' : '−') + shown}%</span>;
}

/** Phones: the same width as the picker's phone styles in index.css. */
const phones = matchMedia('(max-width: 480px)');
const watchPhones = (f: () => void) => {
  phones.addEventListener('change', f);
  return () => phones.removeEventListener('change', f);
};

/** Between tiles, as in index.css; and the least room left above the picker, for its ×. */
const GAP = 6, TOP = 16;

export function PartPicker({ options, current, anchor, container, focus, onPick, onClose, baseline, withPart, lacksEnergy, usedOn, side }: Props) {
  const el = useRef<HTMLDivElement>(null);
  const grid = useRef<HTMLDivElement>(null);
  const phone = useSyncExternalStore(watchPhones, () => phones.matches);
  const cols = phone ? 3 : 4, most = phone ? 3 : 2;
  const perPage = cols * most;
  // Every page is as tall, but a single one only as tall as it needs.
  const rows = Math.min(most, Math.ceil(options.length / cols));
  const [page, setPage] = useState(0);
  const pages = Math.max(1, Math.ceil(options.length / perPage));
  const pg = Math.min(page, pages - 1);
  const items = options.slice(pg * perPage, (pg + 1) * perPage);
  // Solve the baseline and this page first, then the other pages.
  const order = [...items, ...options.filter((id) => !items.includes(id))].filter((id) => id !== current && !usedOn(id));
  const odds = usePreviewOdds([baseline, ...order.map(withPart)]);
  const oddsOf = (id: string) => odds[order.indexOf(id) + 1];

  useLayoutEffect(() => {
    const pk = el.current, gr = grid.current;
    if (!pk || !gr) return;
    const er = container.getBoundingClientRect(), sr = anchor.getBoundingClientRect();
    // As wide as fits, unless the rows would then reach past the top of the screen.
    const wide = (gr.clientWidth - GAP * (cols - 1)) / cols;
    const high = (sr.top - 10 - TOP - (pk.offsetHeight - gr.offsetHeight) - GAP * (rows - 1)) / rows;
    pk.style.setProperty('--m', Math.max(40, Math.min(wide, high)) + 'px');
    pk.style.top = sr.top - er.top - pk.offsetHeight - 10 + 'px';
    pk.style.setProperty('--px', Math.max(16, Math.min(pk.offsetWidth - 16, sr.left + sr.width / 2 - pk.getBoundingClientRect().left)) + 'px');
  });

  // On closing, the focus goes back to the slot if it was in here.
  useLayoutEffect(() => {
    const pk = el.current!;
    if (focus) (pk.querySelector<HTMLElement>('.mini.cur') ?? pk.querySelector<HTMLElement>('.mini:not(:disabled)'))?.focus({ preventScroll: true });
    return () => {
      if (pk.contains(document.activeElement)) anchor.focus({ preventScroll: true });
    };
  }, [anchor, focus]);

  useEffect(() => {
    const down = (e: PointerEvent) => {
      if (!(e.target as Element).closest?.('.picker, .slot, .outside')) onClose();
    };
    const key = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('pointerdown', down, true);
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('pointerdown', down, true);
      document.removeEventListener('keydown', key);
    };
  }, [onClose]);

  return (
    <div ref={el} className="picker" role="dialog" aria-label="Choose a part">
      <button className="close" onClick={onClose} aria-label="Close">
        <Close />
      </button>
      <div ref={grid} className="grid" style={{ '--cols': cols } as React.CSSProperties}>
        {items.map((id) => {
          const used = usedOn(id);
          const short = !used && id !== current && lacksEnergy(id);
          return (
            <button
              key={id}
              className={'mini' + (id === current ? ' cur' : '') + (short ? ' short' : '') + (used ? ' used' : '')}
              disabled={!!used}
              onClick={() => onPick(id)}
              aria-label={id.replace(/_/g, ' ') + (short ? ', not enough energy' : '') + (used ? `, in use: ${used}` : '')}
            >
              <PartTile id={id} />
              {used && <span className="used-on">{used}</span>}
              {id !== current && !used && <Delta base={odds[0]} odds={oddsOf(id)} side={side} />}
            </button>
          );
        })}
        {Array.from({ length: cols * rows - items.length }, (_, i) => (
          <div key={'b' + i} className="mini blank" />
        ))}
      </div>
      {(pages > 1 || current) && (
        <div className="bar">
          {pages > 1 && (
            <>
              <button disabled={pg === 0} onClick={() => setPage(pg - 1)} aria-label="Previous page">
                ‹
              </button>
              <span className="dots">
                {Array.from({ length: pages }, (_, i) => (
                  <i key={i} className={i === pg ? 'on' : ''} />
                ))}
              </span>
              <button disabled={pg >= pages - 1} onClick={() => setPage(pg + 1)} aria-label="Next page">
                ›
              </button>
            </>
          )}
          {current && (
            <button className="clear" onClick={() => onPick(null)}>
              EMPTY SLOT
            </button>
          )}
        </div>
      )}
    </div>
  );
}
