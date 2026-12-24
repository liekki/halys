// Sharing the open battle as a link, saving or resetting it, and the battles saved on this device.
import { useMemo, useState, type FormEvent } from 'react';
import type { BattleState } from '../state/battle';
import { decodeBattle, encodeBattle } from '../state/battleCode';
import { MAX_NAME, remove, rename, saveNew, update, type Saved } from '../state/savedBattles';
import { fleetName, groupInfos } from '../state/toBattle';
import { Bookmark, Share } from './board/Icons';
import { Sheet } from './Sheet';
import { codeIn, linkTo, PROBLEM, shareLink } from './share';
import { changeSaved, useSaved } from './useSaved';

const versus = (s: BattleState) => `${fleetName(s.attacker)} vs ${fleetName(s.defender)}`;
const ships = (s: BattleState) =>
  (['attacker', 'defender'] as const)
    .map((side) => groupInfos(s, side).filter((g) => g.count > 0).map((g) => g.label).join(', '))
    .join(' vs ');

function when(at: number): string {
  const d = new Date(at), sameYear = d.getFullYear() === new Date().getFullYear();
  return d.toLocaleString('en-GB', { day: 'numeric', month: 'short', ...(sameYear ? { hour: '2-digit', minute: '2-digit' } : { year: 'numeric' }) });
}

interface Props {
  state: BattleState;
  /** Opens a saved battle, or with null a link's. */
  onOpen: (code: string, saved: Saved | null) => void;
  /** Starts over with the starting battle. */
  onReset: () => void;
  onClose: () => void;
}

type Status = { text: string; bad?: boolean; link?: string } | null;
const NOT_SAVED: Status = { text: 'This browser has no room to save it, or doesn’t allow it.', bad: true };

export function BattlesSheet({ state, onOpen, onReset, onClose }: Props) {
  const store = useSaved();
  const [status, setStatus] = useState<Status>(null);
  /** Which name is being written: a new battle's, or a saved one's by id. */
  const [naming, setNaming] = useState<{ id: string | null } | null>(null);
  const [menu, setMenu] = useState<string | null>(null);
  const [pasted, setPasted] = useState('');
  const [pasteProblem, setPasteProblem] = useState<string | null>(null);

  const code = encodeBattle(state);
  const list = useMemo(
    () =>
      [...store.battles].sort((a, b) => b.at - a.at).map((saved) => {
        const read = decodeBattle(saved.code);
        return { saved, battle: 'battle' in read ? read.battle : null };
      }),
    [store],
  );
  const same = store.battles.find((b) => b.code === code && !b.auto);
  const from = store.battles.find((b) => b.id === store.open && b.code !== code);

  const share = async (what: string) => {
    const link = linkTo(what), how = await shareLink(link);
    setStatus(how === 'copied' ? { text: 'Link copied.' } : how === 'show' ? { text: 'Copy this link:', link } : null);
  };
  const stored = (ok: boolean, done: string) => {
    setStatus(ok ? { text: done } : NOT_SAVED);
    if (ok) setNaming(null);
  };

  return (
    <Sheet title="Battles" onClose={onClose}>
      <div className="battle-actions">
        <button className="choice" onClick={() => void share(code)}>
          <Share />
          Share
        </button>
        <button
          className="choice"
          onClick={() => {
            setStatus(null);
            setNaming(naming?.id === null ? null : { id: null });
          }}
        >
          <Bookmark />
          Save
        </button>
      </div>
      {naming?.id === null && (
        <>
          {from && (
            <button className="battle-update" onClick={() => stored(changeSaved((s) => update(s, from.id, code, Date.now())), `Updated “${from.name}”.`)}>
              Update “{from.name}”
            </button>
          )}
          <NameForm start={versus(state)} label={from ? 'Save as new' : 'Save'} onDone={(name) => stored(changeSaved((s) => saveNew(s, name, code, Date.now())), 'Saved.')} />
        </>
      )}
      <div role="status">
        {status ? (
          <p className={'battle-status' + (status.bad ? ' bad' : '')}>{status.text}</p>
        ) : (
          same && <p className="battle-status">The open battle is saved as “{same.name}”.</p>
        )}
      </div>
      {status?.link && <input className="battle-link" readOnly aria-label="Link" value={status.link} onFocus={(e) => e.currentTarget.select()} />}

      <button className="link danger battle-reset" onClick={onReset}>
        Reset battle
      </button>

      <h4>Saved battles</h4>
      {list.length === 0 && <p className="muted">None yet. They are kept on this device only.</p>}
      <ul className="battle-list">
        {list.map(({ saved, battle }) => (
          <li key={saved.id}>
            <div className="battle-row">
              <button className="battle-open" disabled={!battle} onClick={() => onOpen(saved.code, saved)}>
                <b>{saved.name}</b>
                <span>{battle ? ships(battle) : 'This battle can’t be read by this version of Halys.'}</span>
                <small>{(saved.auto ? 'Kept automatically, ' : '') + when(saved.at)}</small>
              </button>
              <button className="battle-more" aria-label={`More for ${saved.name}`} aria-expanded={menu === saved.id} onClick={() => setMenu(menu === saved.id ? null : saved.id)}>
                ⋯
              </button>
            </div>
            {naming?.id === saved.id ? (
              <NameForm start={saved.name} label="Rename" onDone={(name) => stored(changeSaved((s) => rename(s, saved.id, name)), 'Renamed.')} />
            ) : (
              menu === saved.id && (
                <div className="battle-menu">
                  {battle && <button onClick={() => void share(saved.code)}>Share</button>}
                  {battle && (
                    <button
                      onClick={() => {
                        setMenu(null);
                        setNaming({ id: saved.id });
                      }}
                    >
                      Rename
                    </button>
                  )}
                  <button
                    className="danger"
                    onClick={() => {
                      if (confirm(`Delete “${saved.name}”?`)) stored(changeSaved((s) => remove(s, saved.id)), 'Deleted.');
                    }}
                  >
                    Delete
                  </button>
                </div>
              )
            )}
          </li>
        ))}
      </ul>
      {list.some((x) => x.saved.auto) && <p className="muted small">Halys keeps the last five automatic copies. Rename one to keep it for good.</p>}

      <h4>Open a link</h4>
      <form
        className="battle-form"
        onSubmit={(e) => {
          e.preventDefault();
          const found = codeIn(pasted), read = decodeBattle(found ?? '');
          if ('battle' in read) onOpen(found!, null);
          else setPasteProblem(found === null ? 'There’s no Halys link in this text.' : PROBLEM[read.problem]);
        }}
      >
        <input
          value={pasted}
          placeholder="Paste a link"
          aria-label="Link to a battle"
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          onChange={(e) => {
            setPasted(e.target.value);
            setPasteProblem(null);
          }}
        />
        <button disabled={!pasted.trim()}>Open</button>
      </form>
      <div role="status">{pasteProblem && <p className="battle-status bad">{pasteProblem}</p>}</div>
      <div className="battles-end" />
    </Sheet>
  );
}

function NameForm({ start, label, onDone }: { start: string; label: string; onDone: (name: string) => void }) {
  const [name, setName] = useState(start);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    onDone(name);
  };
  return (
    <form className="battle-form" onSubmit={submit}>
      <input autoFocus value={name} maxLength={MAX_NAME} aria-label="Name" autoComplete="off" onFocus={(e) => e.currentTarget.select()} onChange={(e) => setName(e.target.value)} />
      <button disabled={!name.trim()}>{label}</button>
    </form>
  );
}
