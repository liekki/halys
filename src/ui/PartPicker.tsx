// Parts for one slot: a 4×2 page of tiles just above the slot, its pointer aimed at the slot's centre.
// Tapping outside it (other than on a slot) closes it.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { PartTile } from './board/PartTile';
import { usePreviewOdds, type Preview } from './previewOdds';
import type { BuiltBattle } from '../state/toBattle';

interface Props {
  options: string[];
  current: string | null;
  /** The selected slot and the panel the picker is positioned in. */
  anchor: HTMLElement;
  container: HTMLElement;
  onPick: (id: string | null) => void;
  onClose: () => void;
  /** The battle with the slot as it is (baseline), and with a given part in it; whose odds to show. */
  baseline: BuiltBattle | string;
  withPart: (id: string) => BuiltBattle | string;
  /** Whether the ship would lack the energy a given part uses. */
  lacksEnergy: (id: string) => boolean;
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

const PER_PAGE = 8;

export function PartPicker({ options, current, anchor, container, onPick, onClose, baseline, withPart, lacksEnergy, side }: Props) {
  const el = useRef<HTMLDivElement>(null);
  const [page, setPage] = useState(0);
  const pages = Math.max(1, Math.ceil(options.length / PER_PAGE));
  const pg = Math.min(page, pages - 1);
  const items = options.slice(pg * PER_PAGE, pg * PER_PAGE + PER_PAGE);
  // Solve the baseline and this page first, then the other pages.
  const order = [...items, ...options.filter((id) => !items.includes(id))].filter((id) => id !== current);
  const odds = usePreviewOdds([baseline, ...order.map(withPart)]);
  const oddsOf = (id: string) => odds[order.indexOf(id) + 1];

  useLayoutEffect(() => {
    const pk = el.current;
    if (!pk) return;
    const er = container.getBoundingClientRect(), sr = anchor.getBoundingClientRect();
    pk.style.setProperty('--m', (er.width - 16 - 16 - 18) / 4 + 'px');
    pk.style.top = sr.top - er.top - pk.offsetHeight - 10 + 'px';
    pk.style.setProperty('--px', Math.max(16, Math.min(er.width - 32, sr.left + sr.width / 2 - er.left - 8)) + 'px');
  });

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
      <div className="grid">
        {items.map((id) => {
          const short = id !== current && lacksEnergy(id);
          return (
            <button
              key={id}
              className={'mini' + (id === current ? ' cur' : '') + (short ? ' short' : '')}
              onClick={() => onPick(id)}
              aria-label={id.replace(/_/g, ' ') + (short ? ', not enough energy' : '')}
            >
              <PartTile id={id} />
              {id !== current && <Delta base={odds[0]} odds={oddsOf(id)} side={side} />}
            </button>
          );
        })}
        {Array.from({ length: PER_PAGE - items.length }, (_, i) => (
          <div key={'b' + i} className="mini blank" />
        ))}
      </div>
      <div className="bar">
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
        {current && (
          <button className="clear" onClick={() => onPick(null)}>
            EMPTY SLOT
          </button>
        )}
      </div>
    </div>
  );
}
