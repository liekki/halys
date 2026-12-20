// A neutral group's panel: its tile image when the local copy exists, else a stat card in the board's
// style. Neutral stats are fixed; only the count changes.
import { useState, type Dispatch } from 'react';
import { DIE_COLOURS, DIE_DAMAGE } from '../combat/types';
import { NEUTRALS } from '../data/neutrals';
import type { Action, BattleState, GroupRef } from '../state/battle';
import { Stepper } from './BlueprintPanel';
import { Chevron, Die, HullIcon, Rocket } from './board/Icons';
import { DIE_HEX } from './board/parts';

const TILES = new Set(['ancient', 'guardian', 'gcds']);

export function NeutralCard({ state, refG, dispatch }: { state: BattleState; refG: GroupRef; dispatch: Dispatch<Action> }) {
  const n = NEUTRALS.find((x) => x.id === refG.key)!;
  const [failed, setFailed] = useState(false);
  const p = n.profile;
  const tile = TILES.has(n.id) && !failed ? `${import.meta.env.BASE_URL}models/tiles/${n.id}.jpg` : null;
  const row = (dice: typeof p.cannons, missile: boolean) =>
    DIE_COLOURS.filter((c) => dice[c] > 0).map((c) => {
      const ds = Array.from({ length: dice[c] }, (_, i) => <Die key={i} color={DIE_HEX[c]} dmg={DIE_DAMAGE[c]} />);
      return missile ? (
        <div key={c} className="mis">
          <Rocket color={DIE_HEX[c]} />
          <div className="row">{ds}</div>
        </div>
      ) : (
        <div key={c} className="row">
          {ds}
        </div>
      );
    });
  return (
    <div className="panel-inner">
      <div className="bp-head">
        <span className="bp-name">{n.name.replace(/ \(.*\)$/, '').toUpperCase()}</span>
        {n.id.endsWith('_adv') && <span className="bp-class">ADVANCED</span>}
        <Stepper state={state} refG={refG} dispatch={dispatch} />
      </div>
      {tile ? (
        <div className="npc" role="img" aria-label={`${n.name} tile`} style={{ backgroundImage: `url(${tile})` }}>
          <img src={tile} alt="" hidden onError={() => setFailed(true)} />
        </div>
      ) : (
        <div className="npc-card" style={{ '--u': '100px' } as React.CSSProperties}>
          <div className="npc-ini" title="Initiative">
            {Array.from({ length: p.initiative }, (_, i) => (
              <Chevron key={i} />
            ))}
          </div>
          <div className="npc-dice">
            {row(p.missiles, true)}
            {row(p.cannons, false)}
          </div>
          <div className="npc-stats">
            {p.computer > 0 && <div className="comp">+{p.computer}</div>}
            {p.shield > 0 && <div className="comp shield">−{p.shield}</div>}
            {p.hull > 0 && (
              <span className="num">
                {p.hull}
                <HullIcon />
              </span>
            )}
          </div>
        </div>
      )}
      <div className="npc-note">Fixed stats · {n.source}</div>
    </div>
  );
}
