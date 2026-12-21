// The ship's totals under the board, in the board's iconography.
import type { BlueprintStats } from '../../blueprint/stats';
import { DIE_COLOURS, DIE_DAMAGE } from '../../combat/types';
import { Bolt, Chevron, DieFace, HullIcon, NoDrive } from './Icons';
import { DIE_HEX, RIFT_HEX } from './parts';

export function Tally({ s, noDrive }: { s: BlueprintStats; noDrive: boolean }) {
  const dice = DIE_COLOURS.flatMap((c) => Array.from({ length: s.cannons[c] + s.missiles[c] }, (_, i) => ({ c, i })));
  return (
    <div className="tally">
      <span title="Initiative">
        <span className="chevs">
          <Chevron />
        </span>
        {s.initiative}
      </span>
      <span title="Energy used / available" className={s.energyUsed > s.energyProduced ? 'bad' : ''}>
        <Bolt />
        {s.energyUsed}/{s.energyProduced}
      </span>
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
      {dice.length + s.rift > 0 && (
        <span title="Weapons">
          {dice.map(({ c, i }) => (
            <span key={c + i} className="tdie" style={{ background: DIE_HEX[c] }}>
              <DieFace dmg={DIE_DAMAGE[c]} />
            </span>
          ))}
          {Array.from({ length: s.rift }, (_, i) => (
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
