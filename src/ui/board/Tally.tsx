// A ship's totals, in the board's iconography: under a player's board, and on the add sheet's cards.
import { useLayoutEffect, useRef } from 'react';
import { isShortOfEnergy, type BlueprintStats } from '../../blueprint/stats';
import { DIE_COLOURS, DIE_DAMAGE, type CombatProfile } from '../../combat/types';
import { Bolt, Chevron, DieFace, HullIcon, NoDrive, RepairIcon } from './Icons';
import { DIE_HEX, RIFT_HEX } from './parts';

/** The smallest the totals shrink to before they wrap instead. */
const MIN_SCALE = 0.75;

/** Keeps the totals on one line: shrinks them to the room the row has left. */
function useOneLine() {
  const ref = useRef<HTMLDivElement>(null);
  // After every render, since any part can change the width.
  useLayoutEffect(() => {
    const el = ref.current, row = el?.parentElement;
    if (!el || !row) return;
    const fit = () => {
      el.classList.remove('wrap');
      el.style.fontSize = '';
      if (el.scrollWidth <= el.clientWidth) return;
      const full = parseFloat(getComputedStyle(el).fontSize);
      // Half-pixel steps, as rounding can leave the scaled width slightly over.
      for (let size = full - 0.5; size >= full * MIN_SCALE; size -= 0.5) {
        el.style.fontSize = size + 'px';
        if (el.scrollWidth <= el.clientWidth) return;
      }
      el.style.fontSize = '';
      el.classList.add('wrap');
      // More lines than the row is high: smaller here too.
      for (let size = full - 0.5; size >= full * MIN_SCALE && el.offsetHeight > row.clientHeight; size -= 0.5) el.style.fontSize = size + 'px';
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(row);
    let live = true;
    void document.fonts?.ready.then(() => live && fit());
    return () => {
      live = false;
      ro.disconnect();
    };
  });
  return ref;
}

/** `s` is a blueprint's stats, or a combat profile, which has no energy to show. */
export function Tally({ s, noDrive = false }: { s: BlueprintStats | CombatProfile; noDrive?: boolean }) {
  const rift = s.rift ?? 0;
  const dice = DIE_COLOURS.flatMap((c) => Array.from({ length: s.cannons[c] + s.missiles[c] }, (_, i) => ({ c, i })));
  const ref = useOneLine();
  return (
    <div ref={ref} className="tally">
      <span title="Initiative">
        <span className="chevs">
          <Chevron />
        </span>
        {s.initiative}
      </span>
      {'energyUsed' in s && (
        <span title="Energy used / available" className={isShortOfEnergy(s) ? 'bad' : ''}>
          <Bolt />
          {s.energyUsed}/{s.energyProduced}
        </span>
      )}
      {s.hull > 0 && (
        <span title="Hull">
          {s.hull}
          <HullIcon />
        </span>
      )}
      {s.computer > 0 && (
        <span title="Computer">
          <span className="tcomp">+{s.computer}</span>
        </span>
      )}
      {s.shield > 0 && (
        <span title="Shield">
          <span className="tcomp tshield">−{s.shield}</span>
        </span>
      )}
      {!!s.repair && (
        <span title={`Repair: removes ${s.repair} damage after each engagement round`}>
          <RepairIcon />
        </span>
      )}
      {dice.length + rift > 0 && (
        <span title="Weapons">
          {dice.map(({ c, i }) => (
            <span key={c + i} className="tdie" style={{ background: DIE_HEX[c] }}>
              <DieFace dmg={DIE_DAMAGE[c]} />
            </span>
          ))}
          {Array.from({ length: rift }, (_, i) => (
            <span key={'rift' + i} className="tdie" style={{ background: RIFT_HEX }}>
              <DieFace dmg={0} />
            </span>
          ))}
        </span>
      )}
      {noDrive && (
        <span title="No drive: this ship can't move" className="bad nodrive">
          <NoDrive />
        </span>
      )}
    </div>
  );
}
