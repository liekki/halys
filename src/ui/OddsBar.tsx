// The header over the top of the battlefield: the lower fleet's win odds in the top-left corner, the
// upper fleet's in the top-right, the logo between them, and the split as a flat bar along
// the top edge. Each fleet's odds are a framed plate with its name on a pointed tab, like the board's part
// tiles. A draw (both fleets destroyed, Rift weapons only) is the dark gap left between the two fills; the odds sheet gives its number. The header opens the odds sheet, except the name under
// each fleet's odds, which opens that fleet's settings (species, neutral or player), and under it the rerolls of a Lyra fleet.
import type { BattleResult } from '../combat/types';
import { MAX_REROLLS, type SideId } from '../state/battle';
import { HangingEdge, TabEdge } from './board/Icons';
import { Count } from './Count';
import { Logo } from './Logo';
import { pct } from './pct';
import type { SolveStatus } from './useSolver';

interface Props {
  status: SolveStatus;
  /** Last finished result, shown dimmed while a new one solves. */
  last: BattleResult | null;
  colors: { attacker: string; defender: string };
  /** Who each fleet belongs to: a species, or "Neutrals". */
  names: Record<SideId, string>;
  /** Each fleet's rerolls; null when it isn't Lyra's. */
  rerolls: Record<SideId, number | null>;
  onRerolls: (side: SideId, n: number) => void;
  onOpen: () => void;
  onSide: (side: SideId) => void;
  /** Installs the app; null where it can't be, or already is. */
  onInstall: (() => void) | null;
  /** Loads the new version; null when this is the newest. Shown instead of installing. */
  onUpdate: (() => void) | null;
}

export function OddsBar({ status, last, colors, names, rerolls, onRerolls, onOpen, onSide, onInstall, onUpdate }: Props) {
  const result = status.kind === 'done' || status.kind === 'refining' ? status.result : status.kind === 'running' ? last : null;
  const message = status.kind === 'idle' || status.kind === 'error' ? status.message : null;
  const approx = result?.approximate ? '≈' : '';
  const a = result?.attackerWin ?? 0, d = result?.defenderWin ?? 0;
  // Four digits: smaller on phones, to stay clear of the logo.
  const long = !!result && Math.max(pct(a).length, pct(d).length) > 5;
  const draw = result ? Math.max(0, 1 - a - d) : 0;
  const label = result
    ? `Win odds: lower fleet ${pct(a)}, upper fleet ${pct(d)}${draw > 0.0005 ? `, both destroyed ${pct(draw)}` : ''}. Show details`
    : (message ?? 'Solving') || 'No odds';
  return (
    <div
      className={'odds-bar' + (status.kind === 'running' ? ' solving' : '') + (long ? ' long' : '')}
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
        <span className="flag">
          <Who side="attacker" name={names.attacker} onSide={onSide} />
          <Rerolls side="attacker" n={rerolls.attacker} onRerolls={onRerolls} />
        </span>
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
        <span className="flag">
          <Who side="defender" name={names.defender} onSide={onSide} />
          <Rerolls side="defender" n={rerolls.defender} onRerolls={onRerolls} />
        </span>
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

/** Lyra's unused Colony Ships. Hangs from the fleet's name tab, over the battlefield. */
function Rerolls({ side, n, onRerolls }: { side: SideId; n: number | null; onRerolls: Props['onRerolls'] }) {
  if (n === null) return null;
  const fleet = side === 'attacker' ? 'Lower' : 'Upper';
  return (
    <span className="rerolls" role="group" aria-label={`${fleet} fleet: rerolls`}>
      <HangingEdge />
      <Count n={n} min={0} max={MAX_REROLLS} onChange={(to) => onRerolls(side, to)} less="One reroll fewer" more="One reroll more">
        <span className="unit">{n === 1 ? 'Reroll' : 'Rerolls'}</span>
      </Count>
    </span>
  );
}

const Glyph = ({ d }: { d: string }) => (
  <svg viewBox="0 0 10 10" aria-hidden>
    <path d={d} fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);
