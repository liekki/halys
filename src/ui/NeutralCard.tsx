// A neutral group's panel: its tile redrawn with the board's part tiles, laid out as the tile prints
// them (see `neutralLayout`), with the tile's initiative beside the top row. Read-only; only the
// count changes.
import { useState, type Dispatch } from 'react';
import type { LaidColumn } from '../data/boardLayout';
import { NEUTRALS, neutralLayout } from '../data/neutrals';
import type { Action, BattleState, GroupRef } from '../state/battle';
import { Stepper, useWidth } from './BlueprintPanel';
import { InitBracket } from './board/InitBracket';
import { PartTile } from './board/PartTile';

export function NeutralCard({ state, refG, dispatch }: { state: BattleState; refG: GroupRef; dispatch: Dispatch<Action> }) {
  const n = NEUTRALS.find((x) => x.id === refG.key)!;
  const [panel, setPanel] = useState<HTMLDivElement | null>(null);
  const width = useWidth(panel);
  const cells = neutralLayout(n);
  const wide = Math.max(...cells.map((c) => c.x + 1)), tall = Math.max(...cells.map((c) => c.y + 1));
  const U = Math.max(56, Math.min(96, Math.floor(((width || 362) - 60) / Math.max(wide, 3))));
  // Each tile is its own one-slot column, so the initiative bracket can hang off the top row.
  const cols: LaidColumn[] = cells.map((c, i) => ({ x: c.x, y: c.y, nodes: [{ dy: 0, slot: i }] }));
  const o = Math.round(0.05 * U);
  return (
    <div ref={setPanel} className="panel-inner">
      <div className="bp-head">
        <span className="bp-name">{n.name.replace(/ \(.*\)$/, '').toUpperCase()}</span>
        <span className="bp-class">{n.id.endsWith('_adv') ? 'ADVANCED · ' : ''}NEUTRAL</span>
        <Stepper state={state} refG={refG} dispatch={dispatch} />
      </div>
      <div className="bp" style={{ '--u': U + 'px', width: wide * U + 2, height: tall * U + 4 } as React.CSSProperties}>
        {cells.map((c, i) => (
          <div key={'h' + i} className="bp-halo" style={{ left: c.x * U - o, top: c.y * U - o, width: U + 2 + 2 * o, height: U + 2 + 2 * o }} />
        ))}
        {cells.map((c, i) => (
          <div key={i} className="bp-col" style={{ left: c.x * U, top: c.y * U, width: U + 2, height: U + 2 }}>
            <div className="slot fixed" style={{ top: 0, height: U }} aria-label={c.part.name}>
              <PartTile part={c.part} />
            </div>
          </div>
        ))}
        <InitBracket cols={cols} n={n.profile.initiative} U={U} />
      </div>
    </div>
  );
}
