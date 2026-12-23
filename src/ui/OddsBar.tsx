// The header over the top of the battlefield: the lower fleet's win odds in the top-left corner, the
// upper fleet's in the top-right, the logo between them, and the split as a flat bar along
// the top edge. Each fleet's odds are a framed plate with its name on a pointed tab, like the board's part
// tiles. A draw (both fleets destroyed, Rift weapons only) is the dark gap left between the two fills; the odds sheet gives its number. The header opens the odds sheet, except the name under
// each fleet's odds, which opens that fleet's settings (species, neutral or player).
import type { BattleResult } from '../combat/types';
import type { SideId } from '../state/battle';
import { TabEdge } from './board/Icons';
import { Logo } from './Logo';
import type { SolveStatus } from './useSolver';

/** Rounding in the solver can leave a hair below 0: shown as 0, not −0. */
export const pct = (p: number) => (Math.max(0, p) * 100).toFixed(p > 0.9995 || p < 0.0005 ? 2 : p > 0.995 || p < 0.005 ? 1 : 0) + '%';

interface Props {
  status: SolveStatus;
  /** Last finished result, shown dimmed while a new one solves. */
  last: BattleResult | null;
  colors: { attacker: string; defender: string };
  /** Who each fleet belongs to: a species, or "Neutrals". */
  names: Record<SideId, string>;
  onOpen: () => void;
  onSide: (side: SideId) => void;
  /** Installs the app; null where it can't be, or already is. */
  onInstall: (() => void) | null;
  /** Loads the new version; null when this is the newest. Shown instead of installing. */
  onUpdate: (() => void) | null;
}

export function OddsBar({ status, last, colors, names, onOpen, onSide, onInstall, onUpdate }: Props) {
  const result = status.kind === 'done' || status.kind === 'refining' ? status.result : status.kind === 'running' ? last : null;
  const message = status.kind === 'idle' || status.kind === 'error' ? status.message : null;
  const approx = result?.approximate ? '≈' : '';
  const a = result?.attackerWin ?? 0, d = result?.defenderWin ?? 0;
  const draw = result ? Math.max(0, 1 - a - d) : 0;
  const label = result
    ? `Win odds: lower fleet ${pct(a)}, upper fleet ${pct(d)}${draw > 0.0005 ? `, both destroyed ${pct(draw)}` : ''}. Show details`
    : (message ?? 'Solving');
  return (
    <div
      className={'odds-bar' + (status.kind === 'running' ? ' solving' : '')}
      style={{ '--a': colors.attacker, '--d': colors.defender } as React.CSSProperties}
    >
      <button className="odds-open" onClick={onOpen} disabled={!result} aria-label={label} />
      <span className="odds-split-bar">
        {a > 0 && <i className="fill-a" style={{ width: a * 100 + '%' }} />}
        {d > 0 && <i className="fill-d" style={{ width: d * 100 + '%' }} />}
        {(status.kind === 'running' || status.kind === 'refining') && <span className="odds-progress" />}
      </span>
      <span className="odds-side a">
        <b>
          {approx}
          {result ? pct(a) : '…'}
        </b>
        <Who side="attacker" name={names.attacker} onSide={onSide} />
      </span>
      <span className="odds-mid">
        <Logo />
        {message ? (
          <small className="odds-msg">{message}</small>
        ) : onUpdate ? (
          <button className="install" onClick={onUpdate}>
            <Glyph d="M8.5 5a3.5 3.5 0 1 1-1-2.45M8.6 .7v2.2H6.4" />
            Update
          </button>
        ) : (
          onInstall && (
            <button className="install" onClick={onInstall}>
              <Glyph d="M5 1v5.4M2.6 4.2L5 6.6l2.4-2.4M1.5 9.2h7" />
              Install app
            </button>
          )
        )}
      </span>
      <span className="odds-side d">
        <b>
          {approx}
          {result ? pct(d) : '…'}
        </b>
        <Who side="defender" name={names.defender} onSide={onSide} />
      </span>
    </div>
  );
}

function Who({ side, name, onSide }: { side: SideId; name: string; onSide: (side: SideId) => void }) {
  return (
    <button className="who" onClick={() => onSide(side)} aria-label={`${side === 'attacker' ? 'Lower' : 'Upper'} fleet: ${name}. Change`}>
      <TabEdge />
      <span>{name}</span>
      <svg className="more" viewBox="0 0 8 5" aria-hidden>
        <path d="M1 1l3 3 3-3" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </button>
  );
}

const Glyph = ({ d }: { d: string }) => (
  <svg viewBox="0 0 10 10" aria-hidden>
    <path d={d} fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);
