// Win odds over the top of the battlefield: lower fleet's share on the left, upper fleet's on the right.
import type { BattleResult } from '../combat/types';
import type { SolveStatus } from './useSolver';

export const pct = (p: number) => (p * 100).toFixed(p > 0.9995 || p < 0.0005 ? 2 : p > 0.995 || p < 0.005 ? 1 : 0) + '%';

interface Props {
  status: SolveStatus;
  /** Last finished result, shown dimmed while a new one solves. */
  last: BattleResult | null;
  colors: { attacker: string; defender: string };
  onOpen: () => void;
}

export function OddsBar({ status, last, colors, onOpen }: Props) {
  const result = status.kind === 'done' ? status.result : status.kind === 'running' ? last : null;
  const message = status.kind === 'idle' || status.kind === 'error' ? status.message : null;
  const approx = result?.approximate ? '≈' : '';
  const a = result?.attackerWin ?? 0, d = result?.defenderWin ?? 0;
  return (
    <button
      className={'odds-bar' + (status.kind === 'running' ? ' solving' : '') + (message ? ' msg' : '')}
      style={{ '--a': colors.attacker, '--d': colors.defender } as React.CSSProperties}
      onClick={onOpen}
      disabled={!result}
      aria-label={result ? `Win odds: lower fleet ${pct(a)}, upper fleet ${pct(d)}. Show details` : (message ?? 'Solving')}
    >
      {message ? (
        <span className="odds-msg">{message}</span>
      ) : (
        <>
          <span className="odds-num a">
            {approx}
            {result ? pct(a) : '…'}
          </span>
          <span className="odds-track">
            <i className="fill-a" style={{ width: a * 100 + '%' }} />
            <i className="fill-d" style={{ width: d * 100 + '%' }} />
          </span>
          <span className="odds-num d">
            {approx}
            {result ? pct(d) : '…'}
          </span>
        </>
      )}
      {status.kind === 'running' && <span className="odds-progress" />}
    </button>
  );
}
