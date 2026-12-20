import type { BattleResult } from '../combat/types';

export type SolveStatus =
  | { kind: 'idle'; message: string }
  | { kind: 'running'; states: number }
  | { kind: 'done'; result: BattleResult; ms: number }
  | { kind: 'error'; message: string };

interface Props {
  status: SolveStatus;
  attackerLabels: string[];
  defenderLabels: string[];
}

const pct = (p: number) => (p * 100).toFixed(p > 0.9995 || p < 0.0005 ? 3 : 1) + '%';

export function Results({ status, attackerLabels, defenderLabels }: Props) {
  return (
    <section className="panel results">
      <header className="panel-head">
        <h2>Odds</h2>
        {status.kind === 'running' && <span className="spinner">solving… {status.states.toLocaleString()} states</span>}
      </header>
      {status.kind === 'idle' && <p className="muted">{status.message}</p>}
      {status.kind === 'error' && <p className="error-text">{status.message}</p>}
      {status.kind === 'done' && <Done {...status} attackerLabels={attackerLabels} defenderLabels={defenderLabels} />}
    </section>
  );
}

function Done({ result, ms, attackerLabels, defenderLabels }: { result: BattleResult; ms: number; attackerLabels: string[]; defenderLabels: string[] }) {
  const top = result.outcomes.slice(0, 12);
  const approx = result.approximate;
  const elapsed = ms < 1000 ? Math.round(ms) + ' ms' : (ms / 1000).toFixed(1) + ' s';
  return (
    <>
      <div className="odds">
        <div className="odds-side attacker">
          <span className="odds-label">Attacker wins</span>
          <span className="odds-value">{pct(result.attackerWin)}</span>
        </div>
        <div className="odds-side defender">
          <span className="odds-label">Defender wins</span>
          <span className="odds-value">{pct(result.defenderWin)}</span>
        </div>
      </div>
      <div className="odds-bar" aria-hidden>
        <div className="odds-bar-a" style={{ width: result.attackerWin * 100 + '%' }} />
      </div>

      <h3>Most likely endings</h3>
      <table className="outcomes">
        <tbody>
          {top.map((o, i) => {
            const labels = o.winner === 'attacker' ? attackerLabels : defenderLabels;
            const ships = o.survivors
              .map((n, g) => (n > 0 ? `${n}× ${labels[g]}` : null))
              .filter(Boolean)
              .join(', ');
            return (
              <tr key={i} className={o.winner}>
                <td className="who">{o.winner === 'attacker' ? 'Attacker' : 'Defender'}</td>
                <td>{ships}</td>
                <td className="num">{pct(o.probability)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {result.outcomes.length > top.length && <p className="muted">…and {result.outcomes.length - top.length} rarer endings.</p>}

      <h3>Firing order</h3>
      <ol className="order">
        {result.firingOrder.map((f, i) => (
          <li key={i}>{f}</li>
        ))}
      </ol>
      <p className="muted small">
        {approx
          ? `Hybrid estimate (±${(approx.margin95 * 100).toFixed(2)}% 95% CI · ${approx.samples.toLocaleString()} samples${approx.exactEndgameStates > 0 ? ` · ${approx.exactEndgameStates.toLocaleString()} exact endgame states` : ''}) · ${elapsed}`
          : `Exact solution under optimal play · ${result.states.toLocaleString()} states · ${elapsed}`}
      </p>
    </>
  );
}
