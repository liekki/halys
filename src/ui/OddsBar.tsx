// The header over the top of the battlefield: the lower fleet's win odds in the top-left corner, the
// upper fleet's in the top-right, the wordmark between them, and the split as a glowing hairline along
// the top edge. A draw (both fleets destroyed, Rift weapons only) is the dotted gap left between the
// two fills; the odds sheet gives its number. The whole header opens the odds sheet.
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
  const draw = result ? Math.max(0, 1 - a - d) : 0;
  const label = result
    ? `Win odds: lower fleet ${pct(a)}, upper fleet ${pct(d)}${draw > 0.0005 ? `, both destroyed ${pct(draw)}` : ''}. Show details`
    : (message ?? 'Solving');
  return (
    <button
      className={'odds-bar' + (status.kind === 'running' ? ' solving' : '')}
      style={{ '--a': colors.attacker, '--d': colors.defender } as React.CSSProperties}
      onClick={onOpen}
      disabled={!result}
      aria-label={label}
    >
      <span className="odds-hair">
        <i className="fill-a" style={{ width: a * 100 + '%' }} />
        <i className="fill-d" style={{ width: d * 100 + '%' }} />
        {status.kind === 'running' && <span className="odds-progress" />}
      </span>
      <span className="odds-side a">
        <b>
          {approx}
          {result ? pct(a) : '…'}
        </b>
        <small>Lower fleet</small>
      </span>
      <span className="odds-mid">
        <span className="brand">SAROS</span>
        {message && <small className="odds-msg">{message}</small>}
      </span>
      <span className="odds-side d">
        <b>
          {approx}
          {result ? pct(d) : '…'}
        </b>
        <small>Upper fleet</small>
      </span>
    </button>
  );
}
