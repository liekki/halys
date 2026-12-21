import { describe, expect, it } from 'vitest';
import { newBlueprint, toProfile } from '../src/blueprint/stats';
import { TEMPLATES } from '../src/data/blueprints';
import { layoutFor } from '../src/data/boardLayout';
import { NEUTRALS } from '../src/data/neutrals';
import { PART_BY_ID } from '../src/data/parts';
import { FORMATIONS, STATIC_FORMATIONS, layoutFleet, planRows, type FleetGroup } from '../src/scene/formation';
import { defaultBattle, groupsOf, loadBattle, reduce, type BattleState, type GroupRef } from '../src/state/battle';
import { toBattle } from '../src/state/toBattle';
import { familyOf, FAMILIES, kindOf, pickerOrder } from '../src/ui/board/parts';

const ALL_ON = { outcasts: true, seekers: true, rift: true };

describe('formations', () => {
  const tables = [...Object.entries(FORMATIONS), ...Object.entries(STATIC_FORMATIONS)];
  it.each(tables)('%s ships: one slot per ship, none overlapping', (n, slots) => {
    expect(slots).toHaveLength(Number(n));
    for (let i = 0; i < slots.length; i++)
      for (let j = i + 1; j < slots.length; j++) {
        const [a, b] = [slots[i], slots[j]];
        expect(Math.hypot(a[0] - b[0], a[1] - b[1]), `${n}: ${i}/${j}`).toBeGreaterThanOrEqual(0.9);
      }
  });

  const g = (key: string, count: number, initiative: number, still = false): FleetGroup => ({ key, count, initiative, len: 1, still });

  it('ranks fastest first, immobile ships last', () => {
    const rows = planRows([g('sb', 2, 4, true), g('cr', 2, 2), g('in', 3, 3)]);
    expect(rows.map((r) => r.map((x) => x.group.key))).toEqual([['in'], ['cr'], ['sb']]);
  });

  it('never trails a single ship straight behind another single-ship row', () => {
    const rows = planRows([g('in', 1, 3), g('cr', 1, 2), g('dr', 1, 1)]);
    expect(rows).toHaveLength(2);
    expect(rows[1].map((x) => [x.group.key, x.wing])).toEqual([
      ['cr', false],
      ['dr', true],
    ]);
  });

  it('skips empty groups and lays groups out without overlap', () => {
    const placed = layoutFleet([g('in', 8, 3), g('cr', 4, 2), g('dr', 0, 1)]);
    expect(placed.map((p) => p.key)).toEqual(['in', 'cr']);
    const pts = placed.flatMap((p) => p.ships.map((s) => [p.x + s.x, p.z + s.z]));
    expect(pts).toHaveLength(12);
    for (let i = 0; i < pts.length; i++)
      for (let j = i + 1; j < pts.length; j++) expect(Math.hypot(pts[i][0] - pts[j][0], pts[i][1] - pts[j][1])).toBeGreaterThan(0.5);
  });
});

describe('picker order', () => {
  const t = TEMPLATES.find((x) => x.species === 'terran' && x.shipType === 'cruiser')!;
  const sb = TEMPLATES.find((x) => x.species === 'terran' && x.shipType === 'starbase')!;

  it('puts the replaced part’s family first, then the fixed family order, base → rare → discovery', () => {
    const order = pickerOrder(t, 'electron_computer', ALL_ON);
    const fams = order.map((id) => familyOf(PART_BY_ID[id]));
    expect(fams[0]).toBe('computer');
    const rest = fams.filter((f) => f !== 'computer');
    const idx = rest.map((f) => FAMILIES.indexOf(f));
    expect(idx).toEqual([...idx].sort((a, b) => a - b));
    for (const f of FAMILIES) {
      const kinds = order.filter((id) => familyOf(PART_BY_ID[id]) === f).map((id) => ['base', 'rare', 'disc'].indexOf(kindOf(PART_BY_ID[id])));
      expect(kinds, f).toEqual([...kinds].sort((a, b) => a - b));
    }
  });

  it('starts with weapons for an empty slot, and lists every grid part once', () => {
    const order = pickerOrder(t, null, ALL_ON);
    expect(familyOf(PART_BY_ID[order[0]])).toBe('weapon');
    expect(new Set(order).size).toBe(order.length);
    expect(order).not.toContain('muon_source');
  });

  it('hides drives where a ship can’t take them', () => {
    expect(pickerOrder(sb, null, ALL_ON).some((id) => PART_BY_ID[id].isDrive)).toBe(false);
    expect(pickerOrder(t, null, ALL_ON).some((id) => PART_BY_ID[id].isDrive)).toBe(true);
  });

  it('sentient hull counts as a hull, rare techs and discoveries are marked', () => {
    expect(familyOf(PART_BY_ID.sentient_hull)).toBe('hull');
    expect(kindOf(PART_BY_ID.conifold_field)).toBe('rare');
    expect(kindOf(PART_BY_ID.shard_hull)).toBe('disc');
    expect(kindOf(PART_BY_ID.plasma_cannon)).toBe('base');
  });
});

describe('board layout', () => {
  it.each(TEMPLATES.map((t) => [`${t.species} ${t.shipType}`, t] as const))('%s: every slot on exactly one node', (_, t) => {
    const slots = layoutFor(t).flatMap((c) => c.nodes.map((n) => n.slot));
    expect([...slots].sort((a, b) => a - b)).toEqual(t.slots.map((_, i) => i));
  });
});

describe('battle state', () => {
  const att = (key: string): GroupRef => ({ side: 'attacker', key });
  const def = (key: string): GroupRef => ({ side: 'defender', key });
  const count = (s: BattleState, side: 'attacker' | 'defender', key: string) => groupsOf(s, side).find((g) => g.ref.key === key)?.count;

  it('clamps counts to the ship limits', () => {
    let s = reduce(defaultBattle(), { type: 'setCount', ref: att('interceptor'), count: 20 });
    expect(count(s, 'attacker', 'interceptor')).toBe(8);
    s = reduce(s, { type: 'addGroup', side: 'attacker', key: 'dreadnought' });
    s = reduce(s, { type: 'setCount', ref: att('dreadnought'), count: 3 });
    expect(count(s, 'attacker', 'dreadnought')).toBe(2);
    s = reduce(s, { type: 'setCount', ref: def('ancient'), count: 5 });
    expect(count(s, 'defender', 'ancient')).toBe(3);
  });

  it('never empties a side', () => {
    let s = reduce(defaultBattle(), { type: 'setCount', ref: def('ancient'), count: 0 });
    expect(count(s, 'defender', 'ancient')).toBe(1);
    s = reduce(s, { type: 'removeGroup', ref: def('ancient') });
    expect(count(s, 'defender', 'ancient')).toBe(1);
    s = reduce(s, { type: 'setCount', ref: att('cruiser'), count: 0 });
    expect(count(s, 'attacker', 'cruiser')).toBe(0);
    s = reduce(s, { type: 'setCount', ref: att('interceptor'), count: 0 });
    expect(count(s, 'attacker', 'interceptor')).toBe(1);
  });

  it('keeps a 0-ship group until pruned', () => {
    let s = reduce(defaultBattle(), { type: 'setCount', ref: att('cruiser'), count: 0 });
    expect(count(s, 'attacker', 'cruiser')).toBe(0);
    s = reduce(s, { type: 'prune' });
    expect(count(s, 'attacker', 'cruiser')).toBeUndefined();
  });

  it('allows one group per ship type', () => {
    const s = defaultBattle();
    expect(reduce(s, { type: 'addGroup', side: 'attacker', key: 'interceptor' })).toBe(s);
    expect(reduce(s, { type: 'addGroup', side: 'defender', key: 'ancient' })).toBe(s);
  });

  it('changing species resets blueprints and drops ship types the species lacks', () => {
    let s = reduce(defaultBattle(), { type: 'setPart', ref: att('cruiser'), slot: 2, part: 'plasma_cannon' });
    s = reduce(s, { type: 'addGroup', side: 'attacker', key: 'dreadnought' });
    s = reduce(s, { type: 'setSpecies', side: 'attacker', species: 'rho_indi' });
    expect(s.attacker.species).toBe('rho_indi');
    expect(s.attacker.blueprints.cruiser!.slots[2]).toBeNull();
    expect(s.attacker.blueprints.dreadnought).toBeUndefined();
    expect(count(s, 'attacker', 'dreadnought')).toBeUndefined();
    expect(count(s, 'attacker', 'interceptor')).toBe(2);
  });

  it('switches the defender between player and neutral', () => {
    const s = reduce(defaultBattle(), { type: 'setDefenderKind', kind: 'player' });
    expect(s.defender.kind).toBe('player');
    expect(groupsOf(s, 'defender').length).toBeGreaterThan(0);
    expect(reduce(s, { type: 'setDefenderKind', kind: 'neutral' }).defender.kind).toBe('neutral');
  });

  it('round-trips through storage and ignores old or broken saves', () => {
    const s = reduce(defaultBattle(), { type: 'setCount', ref: att('interceptor'), count: 5 });
    expect(loadBattle(JSON.stringify(s))).toEqual(s);
    for (const raw of [null, '{', '{"expansions":{},"blueprints":[]}', JSON.stringify({ ...s, version: 1 }), JSON.stringify({ ...s, attacker: { ...s.attacker, species: 'nope' } })])
      expect(loadBattle(raw).attacker.counts).toEqual(defaultBattle().attacker.counts);
  });
});

describe('toBattle', () => {
  it('builds the same solver input as the old form-based setup', () => {
    let s = reduce(defaultBattle(), { type: 'setSideOption', side: 'attacker', option: 'antimatterSplitter', value: true });
    s = reduce(s, { type: 'setCount', ref: { side: 'attacker', key: 'cruiser' }, count: 2 });
    const built = toBattle(s);
    if (typeof built === 'string') throw new Error(built);
    const ancient = NEUTRALS.find((n) => n.id === 'ancient')!;
    expect(built.battle).toEqual({
      attacker: {
        groups: [
          { profile: toProfile(newBlueprint('terran', 'interceptor')), count: 2 },
          { profile: toProfile(newBlueprint('terran', 'cruiser')), count: 2 },
        ],
        isNeutral: false,
        antimatterSplitter: true,
        rerolls: 0,
      },
      defender: { groups: [{ profile: ancient.profile, count: 2 }], isNeutral: true, antimatterSplitter: false, rerolls: 0 },
    });
    expect(built.attackerLabels).toEqual(['Interceptor', 'Cruiser']);
  });

  it('leaves out 0-ship groups and reports an empty side', () => {
    let s = reduce(defaultBattle(), { type: 'setCount', ref: { side: 'attacker', key: 'cruiser' }, count: 0 });
    const built = toBattle(s);
    expect(typeof built !== 'string' && built.battle.attacker.groups).toHaveLength(1);
    s = { ...s, defender: { kind: 'neutral', groups: [{ neutralId: 'ancient', count: 0 }] } };
    expect(toBattle(s)).toBe('Add ships to both sides');
  });
});
