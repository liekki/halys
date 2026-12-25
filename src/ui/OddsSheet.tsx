// Details behind the odds bar: the ships left after combat by who wins, initiative, and how close the odds are if they aren't exact.
import type { ApproximateMeta, BattleResult } from '../combat/types';
import type { Look } from '../scene/looks';
import type { SideId } from '../state/battle';
import type { BuiltBattle } from '../state/toBattle';
import { plural } from '../state/toBattle';
import { GitHub } from './board/Icons';
import { pct } from './pct';
import { Sheet } from './Sheet';
import { ShipIcon } from './ShipPicture';
import { useShipPictures } from './shipPictures';

interface Props {
  result: BattleResult;
  /** Better odds are on their way. */
  refining: boolean;
  built: BuiltBattle;
  looks: Record<SideId, Look>;
  onClose: () => void;
}

export function OddsSheet({ result, refining, built, looks, onClose }: Props) {
  const pictures = useShipPictures();
  // None so rare that they'd read 0.00%.
  const top = result.outcomes.filter((o) => o.probability >= 0.00005).slice(0, 12);
  const draw = Math.max(0, 1 - result.attackerWin - result.defenderWin);
  /** Marks a side's total as in the header. */
  const total = result.approximate ? '≈' : '';
  const rarer = result.outcomes.length - top.length;
  const sides = [
    { winner: 'attacker', title: 'Lower fleet wins', p: result.attackerWin, look: looks.attacker, labels: built.attackerLabels, models: built.attackerModels },
    { winner: 'defender', title: 'Upper fleet wins', p: result.defenderWin, look: looks.defender, labels: built.defenderLabels, models: built.defenderModels },
  ];
  // Each fleet has a column per ship type, in an area as wide for both so their meters line up; at least room for the titles.
  const columns = Math.max(2, ...sides.map((sd) => sd.labels.length));
  const grid = { '--ships': columns * (columns > 4 ? 44 : columns > 3 ? 60 : 76) + 'px' };
  return (
    <Sheet title="Battle odds" onClose={onClose}>
      <h4>Ships left after combat</h4>
      {sides.map((sd) => (
        <section key={sd.winner} className={sd.labels.length > 4 ? 'left many' : 'left'} style={{ '--c': sd.look.glow, '--n': sd.labels.length, ...grid } as React.CSSProperties}>
          <h5>
            <span>{sd.title}</span>
            <Chance p={sd.p} total={total} />
          </h5>
          {top.some((o) => o.winner === sd.winner) && (
            <>
              <div className="names" aria-hidden>
                <div className="cells">
                  {sd.labels.map((l, g) => (
                    <span key={g}>{l}</span>
                  ))}
                </div>
              </div>
              <ul>
                {top.map((o, i) =>
                  o.winner === sd.winner ? (
                    <li key={i}>
                      <span className="survivors cells" role="img" aria-label={o.survivors.flatMap((n, g) => (n > 0 ? [`${n} ${plural(sd.labels[g], n)}`] : [])).join(', ')}>
                        {o.survivors.map((n, g) => (
                          <span key={g} className={n > 0 ? undefined : 'lost'}>
                            {pictures && <ShipIcon model={sd.models[g]} look={sd.look} />}
                            <b>{n}</b>
                          </span>
                        ))}
                      </span>
                      <Chance p={o.probability} />
                    </li>
                  ) : null,
                )}
              </ul>
            </>
          )}
        </section>
      ))}
      {draw > 0.0005 && (
        <section className="left" style={grid as React.CSSProperties}>
          <h5>
            <span>Both fleets destroyed</span>
            <Chance p={draw} total={total} />
          </h5>
        </section>
      )}
      {rarer > 0 && <p className="muted">…and {rarer} rarer {rarer === 1 ? 'result' : 'results'}.</p>}
      <h4>Initiative</h4>
      <ol className="initiative">
        {result.firingOrder.map((f, i) => {
          // The solver labels lines "Attacker: …" / "Defender: …"; show the fleet's colour instead.
          const [, who, name] = /^(Attacker|Defender):\s*(.*)$/.exec(f)!;
          const side = who === 'Attacker' ? 'attacker' : 'defender';
          const g = built.battle[side].groups.findIndex((x) => x.profile.label === name);
          const model = built[`${side}Models`][g];
          return (
            <li key={i} style={{ color: looks[side].glow }}>
              {pictures && model && <ShipIcon model={model} look={looks[side]} />}
              <span>
                <small>{ordinal(i + 1)}</small>
                {name}
              </span>
            </li>
          );
        })}
      </ol>
      {result.approximate && <p className="muted small">{accuracy(result.approximate, refining)}</p>}
      <footer className="sheet-foot">
        <a href="https://github.com/liekki/halys" target="_blank" rel="noreferrer">
          <GitHub />
          Halys on GitHub
        </a>
      </footer>
    </Sheet>
  );
}

/** How far off odds that aren't exact may be. */
function accuracy(a: ApproximateMeta, refining: boolean): string {
  if (a.method === 'sampled') return refining ? 'Rough estimate, within several points, still being refined' : 'Rough estimate, within several points';
  if (a.maxDamaged === 2) return 'Very close estimate, within about 0.1 points';
  return refining ? 'Close estimate, still being refined' : 'Close estimate, within about 1 point';
}

/** 1st, 2nd, 3rd, 4th… */
const ordinal = (n: number) => n + ((n % 100 > 10 && n % 100 < 14 ? '' : ['', 'st', 'nd', 'rd'][n % 10]) || 'th');

/** A chance as a meter from 0 to 100%, and in figures. A side's `total` is larger, as far as its column has room, with a mark before it if it's an estimate. */
function Chance({ p, total }: { p: number; total?: string }) {
  const text = (total ?? '') + pct(p);
  return (
    <>
      <span className="meter" aria-hidden>
        <i style={{ width: `${p * 100}%` }} />
      </span>
      <b className="chance" style={total === undefined ? undefined : { fontSize: Math.min(22, 120 / text.length) }}>
        {text}
      </b>
    </>
  );
}
