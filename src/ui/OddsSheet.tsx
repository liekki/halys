// Details behind the odds bar: most likely endings, firing order, and how the numbers were found.
import { useState } from 'react';
import type { BattleResult } from '../combat/types';
import type { BuiltBattle } from '../state/toBattle';
import { plural } from '../state/toBattle';
import { battleInStateForge } from './automaton/stateforge';
import { pct } from './OddsBar';
import { Sheet } from './Sheet';

interface Props {
  result: BattleResult;
  ms: number;
  built: BuiltBattle;
  colors: { attacker: string; defender: string };
  onDraw: () => void;
  onClose: () => void;
}

export function OddsSheet({ result, ms, built, colors, onDraw, onClose }: Props) {
  const [refusal, setRefusal] = useState<string | null>(null);
  const openStateForge = () => {
    const r = battleInStateForge(built.battle, result.order);
    if ('url' in r) window.open(r.url, '_blank', 'noopener');
    setRefusal('message' in r ? r.message : null);
  };
  const top = result.outcomes.slice(0, 12);
  const approx = result.approximate;
  const elapsed = ms < 1000 ? Math.round(ms) + ' ms' : (ms / 1000).toFixed(1) + ' s';
  const draw = Math.max(0, 1 - result.attackerWin - result.defenderWin);
  return (
    <Sheet title="Battle odds" onClose={onClose}>
      <div className="odds-split">
        <span style={{ color: colors.attacker }}>
          Lower fleet <b>{pct(result.attackerWin)}</b>
        </span>
        <span style={{ color: colors.defender }}>
          Upper fleet <b>{pct(result.defenderWin)}</b>
        </span>
      </div>
      {draw > 0.0005 && <p className="muted">Draw (both fleets destroyed): {pct(draw)}</p>}
      <h4>Most likely endings</h4>
      <ul className="endings">
        {top.map((o, i) => {
          if (o.winner === 'draw')
            return (
              <li key={i}>
                <span className="pills muted">Both fleets destroyed</span>
                <span className="num">{pct(o.probability)}</span>
              </li>
            );
          const labels = o.winner === 'attacker' ? built.attackerLabels : built.defenderLabels;
          const c = o.winner === 'attacker' ? colors.attacker : colors.defender;
          return (
            <li key={i}>
              <span className="pills">
                {o.survivors.map((n, g) =>
                  n > 0 ? (
                    <span key={g} className="pill" style={{ '--c': c } as React.CSSProperties}>
                      <b>{n}×</b>
                      {plural(labels[g], n)}
                    </span>
                  ) : null,
                )}
              </span>
              <span className="num">{pct(o.probability)}</span>
            </li>
          );
        })}
      </ul>
      {result.outcomes.length > top.length && <p className="muted">…and {result.outcomes.length - top.length} rarer endings.</p>}
      <h4>Firing order</h4>
      <ol className="order">
        {result.firingOrder.map((f, i) => {
          // The solver labels lines "Attacker: …" / "Defender: …"; show the fleet's colour instead.
          const m = /^(Attacker|Defender):\s*(.*)$/.exec(f);
          return (
            <li key={i} style={m ? { color: m[1] === 'Attacker' ? colors.attacker : colors.defender } : undefined}>
              {m ? m[2] : f}
            </li>
          );
        })}
      </ol>
      <p className="muted small">
        {approx
          ? `Estimate: ±${(approx.margin95 * 100).toFixed(2)}% (95% margin, ${approx.samples.toLocaleString()} samples${approx.exactEndgameStates > 0 ? `, ${approx.exactEndgameStates.toLocaleString()} exact endgame states` : ''}, ${elapsed})`
          : `Exact, under optimal play (${result.states.toLocaleString()} states, ${elapsed})`}
      </p>
      <button className="link" onClick={onDraw}>
        Draw as a state machine
      </button>
      <br />
      <button className="link" onClick={openStateForge}>
        Open in StateForge
      </button>
      {refusal && (
        <p className="muted small" role="alert">
          {refusal}
        </p>
      )}
    </Sheet>
  );
}
