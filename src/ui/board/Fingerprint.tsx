// A ship's combat fingerprint in the tiles' iconography, icons only, in one tight box split by
// hairlines: initiative, hull, computer, cannon dice (Rift dice plain pink), then missiles after a
// rocket mark. Shown in the battlefield's group labels.
import { Fragment, type ReactNode } from 'react';
import { DIE_COLOURS, DIE_DAMAGE, type CombatProfile, type DiceCounts } from '../../combat/types';
import { Chevron, DieFace, HullIcon, Rocket } from './Icons';
import { DIE_HEX, RIFT_HEX } from './parts';

const dice = (d: DiceCounts, kind: string) =>
  DIE_COLOURS.flatMap((c) =>
    Array.from({ length: d[c] }, (_, i) => (
      <span key={kind + c + i} className="fp-die" style={{ background: DIE_HEX[c] }}>
        <DieFace dmg={DIE_DAMAGE[c]} />
      </span>
    )),
  );

export function Fingerprint({ p }: { p: CombatProfile }) {
  const cannons = [
    ...dice(p.cannons, 'c'),
    ...Array.from({ length: p.rift ?? 0 }, (_, i) => <span key={'rift' + i} className="fp-die" style={{ background: RIFT_HEX }} />),
  ];
  const missile = DIE_COLOURS.find((c) => p.missiles[c] > 0);
  const parts: [string, ReactNode][] = [
    [
      'Initiative',
      <>
        <Chevron />
        {p.initiative}
      </>,
    ],
  ];
  if (p.hull > 0)
    parts.push([
      'Hull',
      <>
        <HullIcon />
        {p.hull}
      </>,
    ]);
  if (p.computer > 0) parts.push(['Computer', <>+{p.computer}</>]);
  if (cannons.length) parts.push(['Cannons', cannons]);
  if (missile)
    parts.push([
      'Missiles',
      <>
        <Rocket color={DIE_HEX[missile]} />
        {dice(p.missiles, 'm')}
      </>,
    ]);
  return (
    <span className="fp">
      {parts.map(([title, body], i) => (
        <Fragment key={title}>
          {i > 0 && <i className="fp-sep" />}
          <span className="fp-part" title={title}>
            {body}
          </span>
        </Fragment>
      ))}
    </span>
  );
}
