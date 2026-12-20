import { useEffect, useMemo, useRef, useState } from 'react';
import { toProfile } from './blueprint/stats';
import type { Battle, Side } from './combat/types';
import { NEUTRALS } from './data/neutrals';
import { BattleSetup } from './ui/BattleSetup';
import { BlueprintEditor } from './ui/BlueprintEditor';
import { Results, type SolveStatus } from './ui/Results';
import { usePersistentState, type AppState, type SideSetup } from './ui/state';
import type { WorkerResponse } from './worker';

function buildSide(setup: SideSetup, state: AppState): { side: Side; labels: string[] } | string {
  const neutral = setup.rows.some((r) => r.kind === 'neutral');
  if (neutral && setup.rows.some((r) => r.kind === 'blueprint')) return 'A side is either neutral ships or player ships, not both.';
  const labels: string[] = [];
  const groups = setup.rows.map((r) => {
    if (r.kind === 'neutral') {
      const n = NEUTRALS.find((x) => x.id === r.neutralId)!;
      labels.push(n.name);
      return { profile: n.profile, count: r.count };
    }
    const bp = state.blueprints.find((b) => b.id === r.blueprintId)!;
    labels.push(bp.name);
    return { profile: toProfile(bp), count: r.count };
  });
  return {
    side: {
      groups,
      isNeutral: neutral,
      antimatterSplitter: !neutral && setup.antimatterSplitter,
      rerolls: neutral ? 0 : setup.rerolls,
    },
    labels,
  };
}

export default function App() {
  const [state, update, reset] = usePersistentState();
  const [status, setStatus] = useState<SolveStatus>({ kind: 'idle', message: 'Set up both sides.' });
  const worker = useRef<Worker | null>(null);

  const built = useMemo(() => {
    const a = buildSide(state.attacker, state);
    const d = buildSide(state.defender, state);
    if (typeof a === 'string') return a;
    if (typeof d === 'string') return d;
    if (a.side.groups.length === 0 || d.side.groups.length === 0) return 'Add ships to both sides.';
    return { battle: { attacker: a.side, defender: d.side } as Battle, aLabels: a.labels, dLabels: d.labels };
  }, [state]);

  const battleKey = typeof built === 'string' ? built : JSON.stringify(built.battle);

  useEffect(() => {
    if (typeof built === 'string') {
      setStatus({ kind: 'idle', message: built });
      return;
    }
    const timer = setTimeout(() => {
      worker.current?.terminate();
      const w = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
      worker.current = w;
      setStatus({ kind: 'running', states: 0 });
      w.onmessage = (e: MessageEvent<WorkerResponse>) => {
        const msg = e.data;
        if (msg.type === 'progress') setStatus({ kind: 'running', states: msg.states });
        else {
          if (msg.type === 'done') setStatus({ kind: 'done', result: msg.result, ms: msg.ms });
          else setStatus({ kind: 'error', message: msg.tooLarge ? msg.message + ' Try fewer ships per side.' : msg.message });
          w.terminate();
          if (worker.current === w) worker.current = null;
        }
      };
      w.postMessage({ battle: built.battle });
    }, 300);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [battleKey]);

  useEffect(() => () => worker.current?.terminate(), []);

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark">◐</span>
          <div>
            <h1>Eclipse Combat Calculator</h1>
            <p>Second Dawn · exact odds under optimal play</p>
          </div>
        </div>
        <div className="settings">
          <label>
            <input
              type="checkbox"
              checked={state.expansions.outcasts}
              onChange={(e) => update((s) => ({ ...s, expansions: { ...s.expansions, outcasts: e.target.checked } }))}
            />
            Outcasts
          </label>
          <label>
            <input
              type="checkbox"
              checked={state.expansions.seekers}
              onChange={(e) => update((s) => ({ ...s, expansions: { ...s.expansions, seekers: e.target.checked } }))}
            />
            Seekers
          </label>
          <button
            className="link"
            onClick={() => {
              if (confirm('Reset all blueprints and battle setup?')) reset();
            }}
          >
            Reset
          </button>
        </div>
      </header>
      <main className="columns">
        <BlueprintEditor state={state} update={update} />
        <div className="right-col">
          <BattleSetup state={state} update={update} />
          <Results
            status={status}
            attackerLabels={typeof built === 'string' ? [] : built.aLabels}
            defenderLabels={typeof built === 'string' ? [] : built.dLabels}
          />
        </div>
      </main>
      <footer className="foot">
        ⚠ marks numbers not verified against a rulebook (Discovery parts, species slot layouts). Hover for the source.
      </footer>
    </div>
  );
}
