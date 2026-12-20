import { validate } from '../blueprint/stats';
import { NEUTRALS } from '../data/neutrals';
import { uid, type AppState, type FleetRow, type SideSetup } from './state';

interface Props {
  state: AppState;
  update: (f: (s: AppState) => AppState) => void;
}

export function BattleSetup({ state, update }: Props) {
  const hasNeutral = state.defender.rows.some((r) => r.kind === 'neutral');
  return (
    <section className="panel battle">
      <header className="panel-head">
        <h2>Battle</h2>
      </header>
      <div className="sides">
        <SideEditor title="Attacker" sideKey="attacker" state={state} update={update} allowNeutrals={false} />
        <div className="versus">VS</div>
        <SideEditor title="Defender" sideKey="defender" state={state} update={update} allowNeutrals />
      </div>
      <p className="hint">
        Ties on initiative go to the Defender. Neutrals always defend
        {hasNeutral ? ' and assign hits by the fixed rule: destroy the largest ships possible, otherwise do the most damage, largest first.' : '.'}
        {' '}Battles are fought to the death (no retreat).
      </p>
    </section>
  );
}

function SideEditor({
  title,
  sideKey,
  state,
  update,
  allowNeutrals,
}: {
  title: string;
  sideKey: 'attacker' | 'defender';
  state: AppState;
  update: Props['update'];
  allowNeutrals: boolean;
}) {
  const side = state[sideKey];
  const setSide = (f: (s: SideSetup) => SideSetup) => update((s) => ({ ...s, [sideKey]: f(s[sideKey]) }));
  const setRow = (id: string, f: (r: FleetRow) => FleetRow) =>
    setSide((s) => ({ ...s, rows: s.rows.map((r) => (r.id === id ? f(r) : r)) }));

  const hasNeutral = side.rows.some((r) => r.kind === 'neutral');
  const hasPlayer = side.rows.some((r) => r.kind === 'blueprint');
  const lyra = state.expansions.seekers;

  return (
    <div className={'side ' + sideKey}>
      <h3>{title}</h3>
      {side.rows.length === 0 && <p className="muted">No ships yet.</p>}
      {side.rows.map((r) => {
        const value = r.kind === 'blueprint' ? 'bp:' + r.blueprintId : 'n:' + r.neutralId;
        const bp = r.kind === 'blueprint' ? state.blueprints.find((b) => b.id === r.blueprintId) : undefined;
        const invalid = bp ? validate(bp).length > 0 : false;
        return (
          <div className="fleet-row" key={r.id}>
            <input
              type="number"
              min={1}
              max={12}
              value={r.count}
              onChange={(e) => {
                const n = Math.max(1, Math.min(12, Number(e.target.value) || 1));
                setRow(r.id, (x) => ({ ...x, count: n }));
              }}
            />
            <span className="times">×</span>
            <select
              value={value}
              onChange={(e) => {
                const [kind, id] = e.target.value.split(':');
                setRow(r.id, (x) =>
                  kind === 'bp'
                    ? { id: x.id, kind: 'blueprint', blueprintId: id, count: x.count }
                    : { id: x.id, kind: 'neutral', neutralId: id, count: x.count },
                );
              }}
            >
              <optgroup label="Your blueprints">
                {state.blueprints.map((b) => (
                  <option key={b.id} value={'bp:' + b.id}>
                    {b.name}
                  </option>
                ))}
              </optgroup>
              {allowNeutrals && (
                <optgroup label="Neutral ships">
                  {NEUTRALS.map((n) => (
                    <option key={n.id} value={'n:' + n.id}>
                      {n.name}
                    </option>
                  ))}
                </optgroup>
              )}
            </select>
            {invalid && (
              <span className="warn" title="This blueprint breaks the upgrade rules (see editor). It is still simulated.">
                ⚠
              </span>
            )}
            <button className="icon" onClick={() => setSide((s) => ({ ...s, rows: s.rows.filter((x) => x.id !== r.id) }))} title="Remove">
              ✕
            </button>
          </div>
        );
      })}
      <div className="row-actions">
        <button
          onClick={() =>
            setSide((s) => ({
              ...s,
              rows: [...s.rows, { id: uid(), kind: 'blueprint', blueprintId: state.blueprints[0].id, count: 1 }],
            }))
          }
        >
          + Ship
        </button>
        {allowNeutrals && (
          <button
            onClick={() => setSide((s) => ({ ...s, rows: [...s.rows, { id: uid(), kind: 'neutral', neutralId: 'ancient', count: 1 }] }))}
          >
            + Neutral
          </button>
        )}
      </div>
      {hasNeutral && hasPlayer && <p className="error-text">A side is either neutral ships or player ships, not both.</p>}
      {!hasNeutral && (
        <div className="side-options">
          <label>
            <input
              type="checkbox"
              checked={side.antimatterSplitter}
              onChange={(e) => setSide((s) => ({ ...s, antimatterSplitter: e.target.checked }))}
            />
            Antimatter Splitter
          </label>
          {lyra && (
            <label title="Enlightened of Lyra: each unused Colony Ship may be flipped to reroll one of your own dice">
              Lyra rerolls
              <input
                type="number"
                min={0}
                max={4}
                value={side.rerolls}
                onChange={(e) => setSide((s) => ({ ...s, rerolls: Math.max(0, Math.min(4, Number(e.target.value) || 0)) }))}
              />
            </label>
          )}
        </div>
      )}
    </div>
  );
}
