import { useState } from 'react';
import { computeStats, newBlueprint, requireTemplate, validate } from '../blueprint/stats';
import { SPECIES, templateFor } from '../data/blueprints';
import { PARTS, getPart } from '../data/parts';
import { SHIP_TYPE_NAMES, type Blueprint, type ShipPart, type ShipType } from '../data/types';
import { DiceRow, PartTile, Warn } from './bits';
import type { AppState } from './state';

const SHIP_TYPES: ShipType[] = ['interceptor', 'cruiser', 'dreadnought', 'starbase', 'orbital'];

const CATEGORIES: { name: string; test: (p: ShipPart) => boolean }[] = [
  { name: 'Weapons', test: (p) => p.dice.length > 0 },
  { name: 'Computers', test: (p) => p.computer > 0 && p.dice.length === 0 && p.hull === 0 },
  { name: 'Shields', test: (p) => p.shield > 0 },
  { name: 'Hulls', test: (p) => p.hull > 0 },
  { name: 'Drives', test: (p) => p.isDrive },
  { name: 'Energy', test: (p) => p.energy > 0 && !p.isDrive && p.shield === 0 },
];

interface Props {
  state: AppState;
  update: (f: (s: AppState) => AppState) => void;
}

export function BlueprintEditor({ state, update }: Props) {
  const bp = state.blueprints.find((b) => b.id === state.selected) ?? state.blueprints[0];
  const [slot, setSlot] = useState<number | null>(null);
  const species = SPECIES.filter((s) => s.expansion === 'base' || state.expansions[s.expansion]);
  const parts = PARTS.filter((p) => p.expansion === 'base' || state.expansions[p.expansion]);

  const setBp = (f: (b: Blueprint) => Blueprint) =>
    update((s) => ({ ...s, blueprints: s.blueprints.map((b) => (b.id === bp.id ? f(b) : b)) }));

  const addBlueprint = () => {
    const b = newBlueprint(bp?.species ?? 'terran', 'interceptor', 'New blueprint');
    update((s) => ({ ...s, blueprints: [...s.blueprints, b], selected: b.id }));
  };
  const duplicate = () => {
    const b = { ...bp, id: Math.random().toString(36).slice(2, 10), name: bp.name + ' copy', slots: bp.slots.slice(), outside: bp.outside.slice() };
    update((s) => ({ ...s, blueprints: [...s.blueprints, b], selected: b.id }));
  };
  const remove = () => {
    if (state.blueprints.length <= 1) return;
    update((s) => {
      const blueprints = s.blueprints.filter((b) => b.id !== bp.id);
      const strip = (rows: AppState['attacker']['rows']) => rows.filter((r) => r.kind !== 'blueprint' || r.blueprintId !== bp.id);
      return {
        ...s,
        blueprints,
        selected: blueprints[0].id,
        attacker: { ...s.attacker, rows: strip(s.attacker.rows) },
        defender: { ...s.defender, rows: strip(s.defender.rows) },
      };
    });
  };

  if (!bp) return null;
  const template = requireTemplate(bp);
  const stats = computeStats(bp);
  const errors = validate(bp);
  const shipTypes = SHIP_TYPES.filter((t) => templateFor(bp.species, t));

  const changeHull = (speciesId: string, shipType: ShipType) => {
    const t = templateFor(speciesId, shipType) ?? templateFor(speciesId, 'interceptor')!;
    setSlot(null);
    setBp((b) => ({
      ...b,
      species: speciesId,
      shipType: t.shipType,
      slots: t.slots.slice(),
      outside: [],
      name: b.name === SHIP_TYPE_NAMES[b.shipType] ? SHIP_TYPE_NAMES[t.shipType] : b.name,
    }));
  };

  const place = (partId: string | null) => {
    if (slot === null) return;
    setBp((b) => ({ ...b, slots: b.slots.map((s, i) => (i === slot ? partId : s)) }));
  };

  const muon = bp.outside.includes('muon_source');

  return (
    <section className="panel editor">
      <header className="panel-head">
        <h2>Blueprints</h2>
        <div className="head-actions">
          <button onClick={addBlueprint}>New</button>
          <button onClick={duplicate}>Duplicate</button>
          <button onClick={remove} disabled={state.blueprints.length <= 1}>
            Delete
          </button>
        </div>
      </header>

      <div className="bp-tabs">
        {state.blueprints.map((b) => (
          <button
            key={b.id}
            className={'bp-tab' + (b.id === bp.id ? ' active' : '') + (validate(b).length ? ' invalid' : '')}
            onClick={() => {
              setSlot(null);
              update((s) => ({ ...s, selected: b.id }));
            }}
          >
            {b.name}
          </button>
        ))}
      </div>

      <div className="form-row">
        <label>
          Name
          <input value={bp.name} onChange={(e) => setBp((b) => ({ ...b, name: e.target.value }))} />
        </label>
        <label>
          Species
          <select value={bp.species} onChange={(e) => changeHull(e.target.value, bp.shipType)}>
            {species.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Ship
          <select value={bp.shipType} onChange={(e) => changeHull(bp.species, e.target.value as ShipType)}>
            {shipTypes.map((t) => (
              <option key={t} value={t}>
                {SHIP_TYPE_NAMES[t]}
              </option>
            ))}
          </select>
        </label>
      </div>
      {SPECIES.find((s) => s.id === bp.species)?.note && (
        <p className="species-note">{SPECIES.find((s) => s.id === bp.species)!.note}</p>
      )}

      <div className="blueprint-board">
        <div className="board-meta">
          <span className="init-badge" title="Initiative">
            ▲ {stats.initiative}
          </span>
          {(template.base.energy || template.base.computer || template.base.hull || template.extras.length > 0) && (
            <div className="extras" title="Printed outside the grid: cannot be replaced">
              {template.base.energy ? <span className="chip energy">+{template.base.energy} ⚡</span> : null}
              {template.base.computer ? <span className="chip computer">+{template.base.computer}</span> : null}
              {template.base.hull ? <span className="chip hull">{template.base.hull} ✹</span> : null}
              {template.extras.map((id, i) => (
                <PartTile key={i} part={getPart(id)} locked />
              ))}
            </div>
          )}
          {template.source.includes('unverified') && <Warn title={`Blueprint layout: ${template.source}`} />}
        </div>
        <div className={'slot-grid n' + bp.slots.length}>
          {bp.slots.map((id, i) => (
            <button key={i} className={'slot' + (slot === i ? ' selected' : '') + (id ? '' : ' empty')} onClick={() => setSlot(slot === i ? null : i)}>
              {id ? <PartTile part={getPart(id)} /> : <span className="empty-label">empty</span>}
            </button>
          ))}
        </div>
        {parts.some((p) => p.id === 'muon_source') && (
          <label className="outside-toggle">
            <input
              type="checkbox"
              checked={muon}
              onChange={() =>
                setBp((b) => ({
                  ...b,
                  outside: muon ? b.outside.filter((x) => x !== 'muon_source') : [...b.outside, 'muon_source'],
                }))
              }
            />
            Muon Source outside the grid
          </label>
        )}
      </div>

      <div className="stats">
        <Stat label="Initiative" value={stats.initiative} />
        <Stat label="Computer" value={'+' + stats.computer} />
        <Stat label="Shield" value={stats.shield ? '−' + stats.shield : '0'} />
        <Stat label="Hull" value={stats.hull} />
        <Stat label="Move" value={stats.movement} />
        <Stat label="Energy" value={`${stats.energyUsed} / ${stats.energyProduced}`} bad={stats.energyUsed > stats.energyProduced} />
        <div className="stat wide">
          <span className="stat-label">Cannons</span>
          <DiceRow dice={stats.cannons} />
        </div>
        <div className="stat wide">
          <span className="stat-label">Missiles</span>
          <DiceRow dice={stats.missiles} />
        </div>
      </div>
      {errors.length > 0 && (
        <ul className="errors">
          {errors.map((e) => (
            <li key={e}>{e}</li>
          ))}
        </ul>
      )}

      <div className={'palette' + (slot === null ? ' idle' : '')}>
        <div className="palette-head">
          {slot === null ? 'Select a slot above to change its part' : `Slot ${slot + 1}: choose a part`}
          {slot !== null && (
            <button className="link" onClick={() => place(null)}>
              Clear slot
            </button>
          )}
        </div>
        {slot !== null &&
          CATEGORIES.map((cat) => {
            const list = parts.filter((p) => cat.test(p) && p.id !== 'muon_source');
            const unique = list.filter((p) => CATEGORIES.find((c) => c.test(p)) === cat);
            if (unique.length === 0) return null;
            return (
              <div key={cat.name} className="palette-group">
                <h3>{cat.name}</h3>
                <div className="palette-items">
                  {unique.map((p) => (
                    <button key={p.id} className="palette-item" onClick={() => place(p.id)} title={partTitle(p)}>
                      <PartTile part={p} />
                    </button>
                  ))}
                </div>
              </div>
            );
          })}
      </div>
    </section>
  );
}

function partTitle(p: ShipPart): string {
  return `${p.name}${p.tech ? ` (tech: ${p.tech})` : p.discovery ? ' (Discovery)' : ''}\nSource: ${p.source}`;
}

function Stat({ label, value, bad }: { label: string; value: string | number; bad?: boolean }) {
  return (
    <div className={'stat' + (bad ? ' bad' : '')}>
      <span className="stat-label">{label}</span>
      <span className="stat-value">{value}</span>
    </div>
  );
}
