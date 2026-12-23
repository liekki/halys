// Blueprints and part stats checked against scans of the printed species boards and photos of the
// tiles (see the source notes in src/data). Pinned here so they don't drift.
import { describe, expect, it, test } from 'vitest';
import { TEMPLATES, templateFor } from '../src/data/blueprints';
import { labelOf, layoutFor } from '../src/data/boardLayout';
import { defaultBattle, loadBattle, playerSide } from '../src/state/battle';
import { PART_BY_ID } from '../src/data/parts';
import type { ShipType } from '../src/data/types';

const STD = {
  interceptor: ['ion_cannon', null, 'nuclear_source', 'nuclear_drive'],
  cruiser: ['ion_cannon', 'hull', null, 'nuclear_source', 'electron_computer', 'nuclear_drive'],
  dreadnought: ['ion_cannon', 'ion_cannon', 'hull', 'hull', null, 'nuclear_source', 'electron_computer', 'nuclear_drive'],
  starbase: ['ion_cannon', 'hull', 'hull', 'electron_computer', null],
} as const;
const sorted = (xs: readonly (string | null)[]) => xs.map(String).sort();

describe('species boards', () => {
  test.each(['terran', 'eridani'])('%s slots and initiative', (sp) => {
    for (const [ship, slots] of Object.entries(STD)) {
      const t = templateFor(sp, ship as keyof typeof STD)!;
      expect(sorted(t.slots)).toEqual(sorted(slots));
      expect(t.base.initiative).toBe({ interceptor: 2, cruiser: 1, dreadnought: 0, starbase: 4 }[ship]);
      expect(t.source).not.toMatch(/unverified/i);
    }
  });

  test('eridani energy tabs', () => {
    expect(['interceptor', 'cruiser', 'dreadnought', 'starbase'].map((s) => templateFor('eridani', s as 'cruiser')!.base.energy)).toEqual([1, 1, 1, 3]);
  });

  test('planta drops the empty slot on Interceptor/Starbase, the computer on Cruiser/Dreadnought', () => {
    const p = (s: keyof typeof STD) => templateFor('planta', s)!;
    expect(sorted(p('interceptor').slots)).toEqual(sorted(['ion_cannon', 'nuclear_source', 'nuclear_drive']));
    expect(sorted(p('cruiser').slots)).toEqual(sorted(['ion_cannon', 'hull', null, 'nuclear_source', 'nuclear_drive']));
    expect(sorted(p('dreadnought').slots)).toEqual(sorted(['ion_cannon', 'ion_cannon', 'hull', 'hull', null, 'nuclear_source', 'nuclear_drive']));
    expect(sorted(p('starbase').slots)).toEqual(sorted(['ion_cannon', 'hull', 'hull', 'electron_computer']));
    expect((['interceptor', 'cruiser', 'dreadnought', 'starbase'] as const).map((s) => [p(s).base.initiative, p(s).base.energy, p(s).base.computer])).toEqual([
      [0, 2, 1],
      [0, 2, 1],
      [0, 2, 1],
      [2, 5, 1],
    ]);
  });
});

describe('tile photos', () => {
  test('corrected parts', () => {
    expect(PART_BY_ID.soliton_missile.initiative).toBe(1);
    expect(PART_BY_ID.ion_turret.energy).toBe(0);
    expect(PART_BY_ID.ion_turret_exile.energy).toBe(-1);
    expect(PART_BY_ID.fusion_source.energy).toBe(6);
  });
  test('every part has a source', () => {
    for (const p of Object.values(PART_BY_ID)) expect(p.source, p.id).not.toBe('unverified');
  });
});

describe('expansion boards', () => {
  test('exiles: Electron Computer in the usual empty slot; 3-slot Orbital with 2 hull and 4 energy', () => {
    for (const s of ['interceptor', 'cruiser', 'dreadnought'] as const) {
      const t = templateFor('exiles', s)!;
      expect(t.slots).not.toContain(null);
      expect(t.slots.filter((p) => p === 'electron_computer').length).toBe(s === 'interceptor' ? 1 : 2);
    }
    const o = templateFor('exiles', 'orbital')!;
    expect(sorted(o.slots)).toEqual(sorted(['hull', 'ion_turret_exile', 'electron_computer']));
    expect(o.base).toMatchObject({ initiative: 0, energy: 4, hull: 2 });
  });

  test('every slot of every template lands on the board', () => {
    for (const t of TEMPLATES) expect(layoutFor(t).flatMap((c) => c.nodes).length, `${t.species} ${t.shipType}`).toBe(t.slots.length);
  });

  test('Planta and the Orion Starbase have their parts where their own boards print them', () => {
    const at = (species: string, ship: ShipType) => layoutFor(templateFor(species, ship)!).map((c) => c.nodes.map((n) => templateFor(species, ship)!.slots[n.slot]));
    expect(at('planta', 'interceptor')).toEqual([['nuclear_source'], ['ion_cannon'], ['nuclear_drive']]);
    expect(at('planta', 'cruiser')).toEqual([['nuclear_source'], ['ion_cannon', 'hull'], [null, 'nuclear_drive']]);
    expect(at('planta', 'dreadnought')).toEqual([['nuclear_source'], ['ion_cannon', 'hull'], ['ion_cannon', 'hull'], [null, 'nuclear_drive']]);
    expect(at('planta', 'starbase')).toEqual([['electron_computer'], ['ion_cannon'], ['hull', 'hull']]);
    expect(at('orion', 'starbase')).toEqual([['electron_computer', 'hull'], ['ion_cannon'], ['gauss_shield', 'hull']]);
  });

  test('no blueprint is unverified', () => {
    expect(TEMPLATES.filter((t) => /unverified/i.test(t.source))).toEqual([]);
  });

  test('orion: a Gauss Shield in the usual empty slot, and initiative 3/2/1/5', () => {
    const ships = (['interceptor', 'cruiser', 'dreadnought', 'starbase'] as const).map((s) => templateFor('orion', s)!);
    expect(ships.map((t) => t.base.initiative)).toEqual([3, 2, 1, 5]);
    for (const t of ships) {
      expect(t.slots).not.toContain(null);
      expect(t.slots.filter((p) => p === 'gauss_shield')).toHaveLength(1);
    }
  });

  test('each species has its own class names and costs', () => {
    expect(labelOf('rho_indi', 'interceptor')).toEqual({ cls: 'Privateer', cost: 4 });
    expect(labelOf('rho_indi', 'cruiser')).toEqual({ cls: 'Corsair', cost: 6 });
    expect(labelOf('rho_indi', 'starbase')).toEqual({ cls: 'Marauder', cost: 4 });
    expect(labelOf('mechanema', 'dreadnought')).toEqual({ cls: 'Alpha', cost: 7 });
    expect(labelOf('exiles', 'orbital')).toEqual({ cls: 'Steel', cost: 5 });
    expect(labelOf('terran', 'cruiser')).toEqual({ cls: undefined, cost: 5 });
    for (const t of TEMPLATES) {
      const label = labelOf(t.species, t.shipType);
      expect(label, `${t.species} ${t.shipType}`).toBeDefined();
      if (t.species !== 'terran') expect(label!.cls, `${t.species} ${t.shipType}`).toBeTruthy();
    }
  });
});

test('a saved blueprint with an outdated slot count is reset to the board', () => {
  const s = defaultBattle();
  s.attacker = playerSide('planta', { cruiser: 1 });
  s.attacker.blueprints.cruiser = { ...s.attacker.blueprints.cruiser!, slots: ['ion_cannon', 'hull', 'nuclear_source', 'electron_computer', 'nuclear_drive', null] };
  const back = loadBattle(JSON.stringify(s));
  expect(back.attacker.kind === 'player' && back.attacker.blueprints.cruiser!.slots).toEqual(templateFor('planta', 'cruiser')!.slots);
});

describe('neutral tiles as blueprints', () => {
  it('GCDS: four ion cannons, a +2 computer module and a +7 hull module', async () => {
    const { NEUTRALS, neutralParts } = await import('../src/data/neutrals');
    const parts = neutralParts(NEUTRALS.find((n) => n.id === 'gcds')!);
    expect(parts.map((p) => p.name)).toEqual(['Ion Cannon', 'Ion Cannon', 'Ion Cannon', 'Ion Cannon', 'Computer', 'Hull']);
    expect(parts.find((p) => p.name === 'Computer')!.computer).toBe(2);
    expect(parts.find((p) => p.name === 'Hull')!.hull).toBe(7);
  });

  it('every neutral’s tiles add up to its combat profile, with no energy or initiative on them', async () => {
    const { NEUTRALS, neutralParts } = await import('../src/data/neutrals');
    const { DIE_COLOURS } = await import('../src/combat/types');
    for (const n of NEUTRALS) {
      const parts = neutralParts(n);
      const sum = (f: (p: (typeof parts)[number]) => number) => parts.reduce((s, p) => s + f(p), 0);
      expect([sum((p) => p.computer), sum((p) => p.shield), sum((p) => p.hull)], n.id).toEqual([n.profile.computer, n.profile.shield, n.profile.hull]);
      for (const c of DIE_COLOURS)
        for (const kind of ['cannon', 'missile'] as const)
          expect(sum((p) => p.dice.filter((d) => d.colour === c && d.kind === kind).reduce((s, d) => s + d.count, 0)), `${n.id} ${kind} ${c}`).toBe(
            n.profile[kind === 'cannon' ? 'cannons' : 'missiles'][c],
          );
      expect(parts.every((p) => p.energy === 0 && p.initiative === 0), n.id).toBe(true);
    }
  });
});

describe('neutral tiles laid out as printed', () => {
  const grid = async (id: string) => {
    const { NEUTRALS, neutralLayout } = await import('../src/data/neutrals');
    return neutralLayout(NEUTRALS.find((n) => n.id === id)!).map((c) => `${c.y}:${c.x}:${c.part.name}`);
  };
  it('GCDS: two dice, then die / +2 / die, hull below', async () => {
    expect(await grid('gcds')).toEqual(['0:0.5:Ion Cannon', '0:1.5:Ion Cannon', '1:0:Ion Cannon', '1:1:Computer', '1:2:Ion Cannon', '2:1:Hull']);
  });
  it('Ancient: two dice, the computer under them, hull below', async () => {
    expect(await grid('ancient')).toEqual(['0:0:Ion Cannon', '0:1:Ion Cannon', '1:0.5:Computer', '2:0.5:Hull']);
  });
  it('Guardian: die die / die +2, hull below', async () => {
    expect(await grid('guardian')).toEqual(['0:0:Ion Cannon', '0:1:Ion Cannon', '1:0:Ion Cannon', '1:1:Computer', '2:0.5:Hull']);
  });
});
