import { DIE_COLOURS, DIE_DAMAGE, type DiceCounts, type DieColour } from '../combat/types';
import type { ShipPart } from '../data/types';

export function Die({ colour, missile }: { colour: DieColour; missile?: boolean }) {
  return (
    <span className={`die ${colour}${missile ? ' missile' : ''}`} title={`${colour} die: ${DIE_DAMAGE[colour]} damage`}>
      {'✹'.repeat(DIE_DAMAGE[colour])}
    </span>
  );
}

export function DiceRow({ dice, missile }: { dice: DiceCounts; missile?: boolean }) {
  const list = DIE_COLOURS.flatMap((c) => new Array(dice[c]).fill(c) as DieColour[]);
  if (list.length === 0) return <span className="muted">none</span>;
  return (
    <span className="dice-row">
      {list.map((c, i) => (
        <Die key={i} colour={c} missile={missile} />
      ))}
    </span>
  );
}

export function Warn({ title }: { title: string }) {
  return (
    <span className="warn" title={title}>
      ⚠
    </span>
  );
}

export function PartTile({ part, locked }: { part: ShipPart; locked?: boolean }) {
  const bits: React.ReactNode[] = [];
  part.dice.forEach((d, i) =>
    bits.push(
      <span key={'d' + i} className="dice-row">
        {d.kind === 'missile' && <span className="missile-tag">MSL</span>}
        {new Array(d.count).fill(0).map((_, j) => (
          <Die key={j} colour={d.colour} />
        ))}
      </span>,
    ),
  );
  if (part.computer) bits.push(<span key="c" className="chip computer">+{part.computer}</span>);
  if (part.shield) bits.push(<span key="s" className="chip shield">−{part.shield}</span>);
  if (part.hull) bits.push(<span key="h" className="chip hull">{part.hull} ✹</span>);
  if (part.drive) bits.push(<span key="m" className="chip drive">{part.drive} ⬡</span>);
  if (part.energy > 0) bits.push(<span key="e" className="chip energy">{part.energy} ⚡</span>);
  return (
    <span className={'part-tile' + (locked ? ' locked' : '') + (part.discovery ? ' discovery' : '')}>
      <span className="part-name">
        {part.name}
        {part.source === 'unverified' && <Warn title="Stats unverified: check against your tile" />}
      </span>
      <span className="part-body">{bits}</span>
      <span className="part-foot">
        {part.initiative > 0 && <span className="init">▲{part.initiative}</span>}
        {part.energy < 0 && <span className="cost">{-part.energy}⚡</span>}
      </span>
    </span>
  );
}
