// One part tile, as printed: name on a pointed tab, initiative chevrons, the part's icon (dice, hull,
// computer, shield, drive, source), energy corner, and the rare / discovery marks.
import { PART_BY_ID } from '../../data/parts';
import type { ShipPart } from '../../data/types';
import { Bolt, Chevron, Die, Hex, HullIcon, JumpIcon, RepairIcon, Rocket, TabEdge } from './Icons';
import { diceOf, isSource, kindOf } from './parts';

/** A part by id, or a given part object (neutral ships' tiles aren't in the part list). */
export function PartTile({ id, part }: { id?: string | null; part?: ShipPart }) {
  const p = part ?? (id ? PART_BY_ID[id] : undefined);
  if (!p) return null;
  const kind = kindOf(p);
  const dice = diceOf(p);
  const source = isSource(p);
  // Two dice, or a die and hull, would reach the energy in the corner.
  const wide = !!dice && p.energy !== 0 && (dice.n > 1 || p.hull > 0);
  const word = Math.max(...p.name.split(' ').map((w) => w.length));
  let icon;
  if (dice) {
    const cls = 'die' + (dice.n > 2 || p.hull > 0 ? ' small' : '');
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
        {p.repair && <RepairIcon />}
        {p.jump && <JumpIcon />}
        {p.isDrive && !p.jump && (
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
        <TabEdge />
        <span style={{ position: 'relative' }}>{p.name}</span>
        {p.initiative > 0 && (
          <span className="chev">
            {Array.from({ length: p.initiative }, (_, i) => (
              <Chevron key={i} />
            ))}
          </span>
        )}
      </div>
      <div className={'ico' + (wide ? ' wide' : '')}>{icon}</div>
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
