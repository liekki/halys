// Parts for one slot: a 4×2 page of tiles just above the slot, its pointer aimed at the slot's centre.
// Tapping outside it (other than on a slot) closes it.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { PartTile } from './board/PartTile';

interface Props {
  options: string[];
  current: string | null;
  /** The selected slot and the panel the picker is positioned in. */
  anchor: HTMLElement;
  container: HTMLElement;
  onPick: (id: string | null) => void;
  onClose: () => void;
}

const PER_PAGE = 8;

export function PartPicker({ options, current, anchor, container, onPick, onClose }: Props) {
  const el = useRef<HTMLDivElement>(null);
  const [page, setPage] = useState(0);
  const pages = Math.max(1, Math.ceil(options.length / PER_PAGE));
  const pg = Math.min(page, pages - 1);
  const items = options.slice(pg * PER_PAGE, pg * PER_PAGE + PER_PAGE);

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
        {items.map((id) => (
          <button key={id} className={'mini' + (id === current ? ' cur' : '')} onClick={() => onPick(id)} aria-label={id.replace(/_/g, ' ')}>
            <PartTile id={id} />
          </button>
        ))}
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
