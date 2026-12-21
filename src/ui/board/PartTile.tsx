// One part tile, as printed: name on a pointed tab, initiative chevrons, the part's icon (dice, hull,
// computer, shield, drive, source), energy corner, and the rare / discovery marks.
import { PART_BY_ID } from '../../data/parts';
import type { ShipPart } from '../../data/types';
import { Bolt, Chevron, Die, Hex, HullIcon, Rocket } from './Icons';
import { diceOf, isSource, kindOf } from './parts';

const Edge = () => (
  <svg className="edge" viewBox="0 0 100 100" preserveAspectRatio="none">
    <path d="M0 1 H94 L99.5 50 L94 99 H0 Z" fill="#ffffff1c" />
    <path d="M0 1 H94 L99.5 50 L94 99 H0" fill="none" stroke="#e9f1fa" strokeWidth="1.6" vectorEffect="non-scaling-stroke" />
  </svg>
);

/** A part by id, or a given part object (neutral ships' tiles aren't in the part list). */
export function PartTile({ id, part }: { id?: string | null; part?: ShipPart }) {
  const p = part ?? (id ? PART_BY_ID[id] : undefined);
  if (!p) return null;
  const kind = kindOf(p);
  const dice = diceOf(p);
  const source = isSource(p);
  const word = Math.max(...p.name.split(' ').map((w) => w.length));
  let icon;
  if (dice) {
    const cls = 'die' + (dice.n > 2 ? ' small' : '');
    const row = Array.from({ length: dice.n }, (_, i) => <Die key={i} className={cls} color={dice.color} dmg={dice.dmg} />);
    icon = dice.missile ? (
      <div className="mis">
        <Rocket color={dice.color} />
        <div className="row">{row}</div>
      </div>
    ) : p.hull > 0 ? (
      // Rift Conductor: a die and a hull point.
      <>
        {row}
        <span className="num">
          {p.hull}
          <HullIcon />
        </span>
      </>
    ) : (
      row
    );
  } else {
    icon = (
      <>
        {p.hull > 0 && (
          <span className="num">
            {p.hull}
            <HullIcon />
          </span>
        )}
        {p.computer > 0 && <div className={'comp' + (p.hull ? ' small' : '')}>+{p.computer}</div>}
        {p.shield > 0 && <div className="comp shield">−{p.shield}</div>}
        {p.isDrive && (
          <span className="num">
            {p.drive}
            <Hex />
          </span>
        )}
        {source && (
          <span className="num">
            {p.energy}
            <Bolt />
          </span>
        )}
      </>
    );
  }
  return (
    <>
      {kind === 'disc' && <div className="discbg" title="Discovery" />}
      <div className={'tab' + (p.initiative ? ' ini' : '')} style={word > 10 ? { fontSize: `calc(var(--u) * ${(1.25 / word).toFixed(3)})` } : undefined}>
        <Edge />
        <span style={{ position: 'relative' }}>{p.name}</span>
        {p.initiative > 0 && (
          <span className="chev">
            {Array.from({ length: p.initiative }, (_, i) => (
              <Chevron key={i} />
            ))}
          </span>
        )}
      </div>
      <div className="ico">{icon}</div>
      {p.energy < 0 && (
        <div className="cost">
          <i />
          <Bolt />
          <b>{-p.energy}</b>
        </div>
      )}
      {p.energy > 0 && !source && (
        <div className="cost plus">
          <i />
          <Bolt />
          <b>+{p.energy}</b>
        </div>
      )}
      {kind === 'rare' && <span className="tag rare" title="Rare tech" />}
    </>
  );
}
