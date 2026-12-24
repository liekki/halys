import { describe, expect, it } from 'vitest';
import { newBlueprint, toProfile, validate } from '../src/blueprint/stats';
import { solveBattle } from '../src/combat/solver';
import { TEMPLATES } from '../src/data/blueprints';
import { layoutFor } from '../src/data/boardLayout';
import { NEUTRALS } from '../src/data/neutrals';
import { PART_BY_ID } from '../src/data/parts';
import { ROW_GAP, SLOTS, layoutFleet, type FleetGroup } from '../src/scene/formation';
import { addable, convert, defaultBattle, discoveriesInUse, groupsOf, isDefaultBlueprint, loadBattle, playerSide, reduce, type BattleState, type GroupRef } from '../src/state/battle';
import { groupInfos, toBattle } from '../src/state/toBattle';
import { familyOf, FAMILIES, kindOf, pickerOrder } from '../src/ui/board/parts';

const ALL_ON = { outcasts: true, seekers: true, rift: true };

describe('formations', () => {
  const g = (key: string, count: number, len = 1, still = false): FleetGroup => ({ key, count, len, still });
  const minGap = (pts: { x: number; z: number }[]) => {
    let min = Infinity;
    for (let i = 0; i < pts.length; i++) for (let j = i + 1; j < pts.length; j++) min = Math.min(min, Math.hypot(pts[i].x - pts[j].x, pts[i].z - pts[j].z));
    return min;
  };

  it('has a slot for each of 8 ships, none overlapping', () => {
    expect(SLOTS).toHaveLength(8);
    expect(minGap(SLOTS.map(([x, z]) => ({ x, z })))).toBeGreaterThanOrEqual(1);
  });

  it('adding a ship leaves the others in place', () => {
    for (let n = 1; n < 8; n++) {
      const [a] = layoutFleet([g('in', n)]);
      const [b] = layoutFleet([g('in', n + 1)]);
      expect(b.ships).toHaveLength(n + 1);
      expect(b.ships.slice(0, n)).toEqual(a.ships);
    }
  });

  it('puts smaller ships in front and immobile ones last, whatever the input order', () => {
    const groups = [g('sb', 2, 1.25, true), g('dr', 1, 1.4), g('in', 3, 0.8), g('cr', 2, 1.05)];
    const placed = layoutFleet(groups);
    expect(placed.map((p) => p.key)).toEqual(['in', 'cr', 'dr', 'sb']);
    expect(layoutFleet([...groups].reverse())).toEqual(placed);
  });

  it('keeps the row gap clear of what the ships reach, not just their length', () => {
    const dr = { ...g('dr', 2, 1.4), reach: { front: 0.8, back: 1.2 } };
    const sb = { ...g('sb', 4, 1.25, true), reach: { front: 0.75, back: 0.7 } };
    const [a, b] = layoutFleet([dr, sb]);
    const rear = Math.min(...a.ships.map((s) => a.x + s.x)) - dr.reach.back;
    const front = Math.max(...b.ships.map((s) => b.x + s.x)) + sb.reach.front;
    expect(rear - front).toBeCloseTo(ROW_GAP);
    expect(layoutFleet([sb])[0].x).toBeCloseTo(0); // no extra space in front of the leading row
  });

  it('skips empty groups, centres each row and keeps rows apart', () => {
    const placed = layoutFleet([g('in', 8, 0.8), g('cr', 4, 1.05), g('dr', 0, 1.4), g('sb', 2, 1.25, true)]);
    expect(placed.map((p) => p.key)).toEqual(['in', 'cr', 'sb']);
    for (const p of placed) {
      const zs = p.ships.map((s) => p.z + s.z);
      expect(Math.min(...zs) + Math.max(...zs)).toBeCloseTo(0);
    }
    for (let i = 1; i < placed.length; i++) {
      const rear = Math.min(...placed[i - 1].ships.map((s) => placed[i - 1].x + s.x));
      const front = Math.max(...placed[i].ships.map((s) => placed[i].x + s.x));
      expect(rear - front).toBeGreaterThan(1);
    }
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

describe('discovery parts in use', () => {
  const cruiser: GroupRef = { side: 'attacker', key: 'cruiser' };
  const enemy: GroupRef = { side: 'defender', key: 'cruiser' };
  const start: BattleState = { ...defaultBattle(), attacker: playerSide('terran', { interceptor: 1, cruiser: 2 }), defender: playerSide('orion', { cruiser: 1 }) };
  const put = (s: BattleState, ref: GroupRef, slot: number, part: string) => reduce(s, { type: 'setPart', ref, slot, part });
  const used = (s: BattleState, ref: GroupRef, slot: number | 'out') => Object.fromEntries(discoveriesInUse(s, { ref, slot }));

  it('are found on every ship of either fleet, but not in the slot being filled', () => {
    const s = put(start, cruiser, 0, 'morph_shield');
    expect(used(s, cruiser, 0)).toEqual({});
    expect(used(s, cruiser, 1)).toEqual({ morph_shield: cruiser });
    expect(used(s, { side: 'attacker', key: 'interceptor' }, 0)).toEqual({ morph_shield: cruiser });
    expect(used(s, enemy, 0)).toEqual({ morph_shield: cruiser });
  });

  it('leave out other parts, rare techs included', () => {
    expect(used(put(put(start, cruiser, 0, 'conifold_field'), cruiser, 1, 'gauss_shield'), enemy, 0)).toEqual({});
  });

  it('leave out ships that are not in the battle', () => {
    const s = put(start, enemy, 0, 'shard_hull');
    expect(used(s, cruiser, 0)).toEqual({ shard_hull: enemy });
    expect(used(reduce(s, { type: 'setDefenderKind', kind: 'neutral' }), cruiser, 0)).toEqual({});
    const t = put(start, cruiser, 0, 'shard_hull');
    expect(used(reduce(t, { type: 'setCount', ref: cruiser, count: 0 }), enemy, 0)).toEqual({});
  });

  it('count outside the grid too', () => {
    const s = reduce(start, { type: 'setOutside', ref: cruiser, parts: ['muon_source'] });
    expect(used(s, cruiser, 'out')).toEqual({});
    expect(used(s, enemy, 'out')).toEqual({ muon_source: cruiser });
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

  it('offers a 0-ship group again, and adding it gives it a ship', () => {
    let s = reduce(defaultBattle(), { type: 'addGroup', side: 'attacker', key: 'starbase' });
    s = reduce(s, { type: 'setCount', ref: att('interceptor'), count: 0 });
    s = reduce(s, { type: 'prune' });
    s = reduce(s, { type: 'setCount', ref: att('starbase'), count: 0 });
    expect(addable(s, 'attacker')).toEqual(['interceptor', 'dreadnought', 'starbase']);
    expect(count(reduce(s, { type: 'addGroup', side: 'attacker', key: 'starbase' }), 'attacker', 'starbase')).toBe(1);
    // Adding another type instead: the emptied one goes.
    const other = reduce(reduce(s, { type: 'addGroup', side: 'attacker', key: 'interceptor' }), { type: 'prune' });
    expect(other.attacker.counts).toEqual({ cruiser: 1, interceptor: 1 });

    s = reduce(defaultBattle(), { type: 'addGroup', side: 'defender', key: 'guardian' });
    s = reduce(s, { type: 'setCount', ref: def('guardian'), count: 0 });
    expect(addable(s, 'defender')).toContain('guardian');
    expect(count(reduce(s, { type: 'addGroup', side: 'defender', key: 'guardian' }), 'defender', 'guardian')).toBe(1);
  });

  it('allows one group per ship type', () => {
    const s = defaultBattle();
    expect(reduce(s, { type: 'addGroup', side: 'attacker', key: 'interceptor' })).toBe(s);
    expect(reduce(s, { type: 'addGroup', side: 'defender', key: 'ancient' })).toBe(s);
  });

  it('resetting a blueprint restores only that ship', () => {
    let s = reduce(defaultBattle(), { type: 'setSpecies', side: 'attacker', species: 'planta' });
    const printed = s.attacker.blueprints.cruiser!.slots;
    s = reduce(s, { type: 'setPart', ref: att('cruiser'), slot: 0, part: 'plasma_cannon' });
    s = reduce(s, { type: 'setOutside', ref: att('cruiser'), parts: ['hull'] });
    s = reduce(s, { type: 'setPart', ref: att('interceptor'), slot: 0, part: 'plasma_cannon' });
    expect(isDefaultBlueprint(s.attacker.blueprints.cruiser!)).toBe(false);
    const r = reduce(s, { type: 'resetBlueprint', ref: att('cruiser') });
    expect(r.attacker.blueprints.cruiser).toMatchObject({ species: 'planta', slots: printed, outside: [] });
    expect(isDefaultBlueprint(r.attacker.blueprints.cruiser!)).toBe(true);
    expect(r.attacker.blueprints.interceptor).toBe(s.attacker.blueprints.interceptor);
    expect(r.attacker.counts).toEqual(s.attacker.counts);
    expect(r.defender).toBe(s.defender);
  });

  it('an outside part alone makes a blueprint resettable', () => {
    const s = reduce(defaultBattle(), { type: 'setOutside', ref: att('cruiser'), parts: ['hull'] });
    expect(isDefaultBlueprint(s.attacker.blueprints.cruiser!)).toBe(false);
    const r = reduce(s, { type: 'resetBlueprint', ref: att('cruiser') });
    expect(r.attacker.blueprints.cruiser!.outside).toEqual([]);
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

  it('starts, and resets to, the Orion Hegemony against Ancients', () => {
    const changed = reduce(defaultBattle(), { type: 'setSpecies', side: 'attacker', species: 'planta' });
    for (const s of [loadBattle(null), reduce(changed, { type: 'reset' })]) {
      expect(s.attacker).toMatchObject({ species: 'orion', counts: { interceptor: 2, cruiser: 1 } });
      expect(s.defender).toEqual({ kind: 'neutral', groups: [{ neutralId: 'ancient', count: 2 }] });
    }
  });

  it('switches the defender between player and neutral', () => {
    const s = reduce(defaultBattle(), { type: 'setDefenderKind', kind: 'player' });
    expect(s.defender.kind).toBe('player');
    expect(groupsOf(s, 'defender').length).toBeGreaterThan(0);
    expect(reduce(s, { type: 'setDefenderKind', kind: 'neutral' }).defender.kind).toBe('neutral');
  });

  it('keeps each kind of defender while the other is in play', () => {
    let s = reduce(defaultBattle(), { type: 'addGroup', side: 'defender', key: 'gcds' });
    s = reduce(s, { type: 'addGroup', side: 'defender', key: 'guardian' });
    s = reduce(s, { type: 'setCount', ref: def('guardian'), count: 0 });
    s = reduce(s, { type: 'setSpecies', side: 'defender', species: 'orion' });
    expect(s.defender).toMatchObject({ kind: 'player', species: 'orion' });
    s = reduce(s, { type: 'addGroup', side: 'defender', key: 'cruiser' });
    s = reduce(s, { type: 'setPart', ref: def('cruiser'), slot: 0, part: 'plasma_cannon' });
    const orion = s.defender;

    s = loadBattle(JSON.stringify(reduce(s, { type: 'setDefenderKind', kind: 'neutral' })));
    expect(groupsOf(s, 'defender').map((g) => [g.ref.key, g.count])).toEqual([['ancient', 2], ['gcds', 1]]); // the emptied group is gone

    s = reduce(s, { type: 'setSpecies', side: 'defender', species: 'orion' });
    expect(s.defender).toEqual(orion);
    // Another species keeps the ships but starts from its own boards.
    s = reduce(reduce(s, { type: 'setDefenderKind', kind: 'neutral' }), { type: 'setSpecies', side: 'defender', species: 'draco' });
    expect(count(s, 'defender', 'cruiser')).toBe(1);
    expect(s.defender.kind === 'player' && s.defender.blueprints.cruiser!.slots).toEqual(newBlueprint('draco', 'cruiser').slots);
  });

  it('drops a broken benched fleet without losing the battle, and forgets it on reset', () => {
    const s = reduce(defaultBattle(), { type: 'setSpecies', side: 'defender', species: 'orion' });
    const loaded = loadBattle(JSON.stringify({ ...s, benched: { kind: 'neutral', groups: [{ neutralId: 'nope', count: 1 }] } }));
    expect(loaded.defender).toEqual(s.defender);
    expect(loaded.benched).toBeUndefined();
    const fresh = reduce(s, { type: 'reset' });
    expect(fresh.defender).toEqual(defaultBattle().defender);
    expect(fresh.benched).toBeUndefined();
    expect(reduce(s, { type: 'setSpecies', side: 'defender', species: 'nope' })).toBe(s);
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
          { profile: toProfile(newBlueprint('orion', 'interceptor')), count: 2 },
          { profile: toProfile(newBlueprint('orion', 'cruiser')), count: 2 },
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

  it('leaves out ships without power until they have it again', () => {
    const ref: GroupRef = { side: 'attacker', key: 'cruiser' };
    const start = defaultBattle();
    const source = start.attacker.blueprints.cruiser!.slots.indexOf('nuclear_source');
    const cut = reduce(start, { type: 'setPart', ref, slot: source, part: 'plasma_cannon' });
    expect(groupInfos(cut, 'attacker').map((g) => [g.ref.key, g.count, g.powered])).toEqual([['interceptor', 2, true], ['cruiser', 1, false]]);
    const built = toBattle(cut);
    if (typeof built === 'string') throw new Error(built);
    expect(built.attackerLabels).toEqual(['Interceptor']);
    expect(built.attackerModels).toHaveLength(1);
    expect(built.battle.attacker.groups).toHaveLength(1);
    expect(toBattle(reduce(cut, { type: 'setPart', ref, slot: source, part: 'nuclear_source' }))).toEqual(toBattle(start));
  });

  it('gives the win to the other side when none of a side’s ships have power', () => {
    const s = defaultBattle();
    s.attacker.counts = { cruiser: 1 };
    s.attacker.blueprints.cruiser!.slots.fill('plasma_cannon');
    const built = toBattle(s);
    if (typeof built === 'string') throw new Error(built);
    expect(built.battle.attacker.groups).toEqual([]);
    expect(solveBattle(built.battle)).toMatchObject({ attackerWin: 0, defenderWin: 1 });
    // Nobody can fight: no odds, and no message.
    expect(toBattle({ ...s, defender: s.attacker })).toBe('');
    s.defender = { kind: 'neutral', groups: [] };
    expect(toBattle(s)).toBe('Add ships to both sides');
  });

  it('never counts neutrals, or a ship using exactly what it makes, as unpowered', () => {
    const s = defaultBattle();
    s.defender = { kind: 'neutral', groups: NEUTRALS.map((n) => ({ neutralId: n.id, count: 1 })) };
    expect(groupInfos(s, 'defender').every((g) => g.powered)).toBe(true);
    // Orion Interceptor: 3 from its source and 1 built in, against 1 for the drive and 3 for the cannon.
    const bp = s.attacker.blueprints.interceptor!;
    bp.slots[bp.slots.indexOf('ion_cannon')] = 'soliton_cannon';
    expect(groupInfos(s, 'attacker').find((g) => g.ref.key === 'interceptor')!.powered).toBe(true);
  });
});

describe('accepting a scan', () => {
  const ref: GroupRef = { side: 'attacker', key: 'interceptor' };
  const att = (key: string): GroupRef => ({ side: 'attacker', key });
  const slotsOf = (s: BattleState) => s.attacker.blueprints.interceptor!.slots;

  it('replaces every slot at once and nothing else', () => {
    const s = defaultBattle(), slots = slotsOf(s).map(() => 'hull');
    const next = reduce(s, { type: 'setSlots', ref, slots });
    expect(slotsOf(next)).toEqual(slots);
    expect(next.attacker.blueprints.cruiser).toBe(s.attacker.blueprints.cruiser);
    expect(next.attacker.counts).toEqual(s.attacker.counts);
  });

  it('as another species, turns the whole fleet into it and keeps the other ships’ parts', () => {
    let s = reduce(defaultBattle(), { type: 'setSpecies', side: 'attacker', species: 'terran' });
    s = reduce(s, { type: 'setPart', ref: att('cruiser'), slot: 0, part: 'plasma_cannon' });
    s = reduce(s, { type: 'setPart', ref: att('cruiser'), slot: 3, part: 'fusion_source' });
    const slots = slotsOf(s).map(() => 'hull');
    const next = reduce(s, { type: 'convertSpecies', ref, species: 'orion', slots });
    expect(next.attacker.species).toBe('orion');
    expect(slotsOf(next)).toEqual(slots);
    const printed = newBlueprint('orion', 'cruiser').slots;
    expect(next.attacker.blueprints.cruiser!.slots).toEqual(['plasma_cannon', printed[1], printed[2], 'fusion_source', ...printed.slice(4)]);
    expect(next.attacker.blueprints.dreadnought!.slots).toEqual(newBlueprint('orion', 'dreadnought').slots);
    expect(next.attacker.counts).toEqual(s.attacker.counts);
  });

  it('as another species, never leaves another ship without energy, and tells which ships leave', () => {
    let s = reduce(defaultBattle(), { type: 'addGroup', side: 'attacker', key: 'dreadnought' }); // Orion: 2 more energy on the Cruiser
    s = reduce(s, { type: 'setPart', ref: att('cruiser'), slot: 0, part: 'plasma_cannon' });
    s = reduce(s, { type: 'setPart', ref: att('cruiser'), slot: 1, part: 'plasma_cannon' });
    expect(validate(s.attacker.blueprints.cruiser!)).toEqual([]);
    expect(convert(s.attacker, 'terran')).toMatchObject({ gone: [], restarted: ['cruiser'] });
    const next = reduce(s, { type: 'convertSpecies', ref, species: 'terran', slots: slotsOf(s) });
    expect(next.attacker.blueprints.cruiser!.slots).toEqual(newBlueprint('terran', 'cruiser').slots);
    expect(convert(s.attacker, 'rho_indi').gone).toEqual(['dreadnought']);
  });

  it('ignores a scan of a different blueprint', () => {
    const s = defaultBattle();
    expect(slotsOf(reduce(s, { type: 'setSlots', ref, slots: ['hull'] }))).toEqual(slotsOf(s));
    expect(reduce(s, { type: 'setSlots', ref: { side: 'defender', key: 'ancient' }, slots: [] }).defender).toEqual(s.defender);
  });
});
