// Battles as links and saves: the encoding, and what is let in from outside.
import { describe, expect, it } from 'vitest';
import { SPECIES, templateFor } from '../src/data/blueprints';
import { NEUTRALS } from '../src/data/neutrals';
import { PARTS } from '../src/data/parts';
import { checkBattle, defaultBattle, loadBattle, MAX_COUNT, openGroup, playerSide, reduce, SHIP_ORDER, shipTypesOf, type BattleState, type PlayerSide } from '../src/state/battle';
import { decodeBattle, DIGITS, encodeBattle, EXPANSION_BITS, LIMIT, NEUTRAL_CODES, pack, PART_CODES, SHIP_CODES, SPECIES_CODES, type Entry } from '../src/state/battleCode';
import { toBattle } from '../src/state/toBattle';
import { codeIn } from '../src/ui/share';

/** A battle without its random blueprint ids. */
const bare = (x: unknown) => JSON.parse(JSON.stringify(x, (k, v) => (k === 'id' ? undefined : v)));
const read = (code: string): BattleState => {
  const r = decodeBattle(code);
  if ('problem' in r) throw new Error(`${code}: ${r.problem}`);
  return r.battle;
};
const versus = (attacker: PlayerSide, defender: BattleState['defender'] = defaultBattle().defender): BattleState => ({ ...defaultBattle(), attacker, defender });
/** What the app does with a battle at once. */
const opens = (s: BattleState) => {
  toBattle(s);
  openGroup(s, null);
};

function randomBattle(rnd: () => number): BattleState {
  const pick = <T,>(xs: readonly T[]) => xs[Math.floor(rnd() * xs.length)];
  const side = (): PlayerSide => {
    const sd = playerSide(pick(SPECIES).id);
    const types = shipTypesOf(sd.species);
    for (const t of types) {
      if (rnd() < 0.5) sd.counts[t] = 1 + Math.floor(rnd() * MAX_COUNT[t]);
      if (rnd() < 0.5) sd.blueprints[t]!.slots = sd.blueprints[t]!.slots.map(() => (rnd() < 0.2 ? null : pick(PARTS).id));
      if (rnd() < 0.2) sd.blueprints[t]!.outside = ['muon_source'];
    }
    if (!Object.keys(sd.counts).length) sd.counts[types[0]] = 1;
    return { ...sd, antimatterSplitter: rnd() < 0.5, rerolls: sd.species === 'lyra' ? Math.floor(rnd() * 7) : 0 };
  };
  const neutral = { kind: 'neutral' as const, groups: NEUTRALS.filter((n) => n.id === 'gcds' || rnd() < 0.4).map((n) => ({ neutralId: n.id, count: MAX_COUNT[n.id] })) };
  return { version: 2, expansions: { outcasts: rnd() < 0.5, seekers: rnd() < 0.5, rift: rnd() < 0.5 }, attacker: side(), defender: rnd() < 0.5 ? side() : neutral };
}

describe('codes', () => {
  // Out in people's links. Add to this copy; never change what is in it.
  it('are never changed', () => {
    expect(SHIP_CODES).toEqual({ interceptor: 1, cruiser: 2, dreadnought: 3, starbase: 4, orbital: 5 });
    expect(DIGITS).toBe('123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz');
    expect(LIMIT).toEqual({ version: 8, expansions: 32, species: 32, switch: 2, rerolls: 8, ship: 8, count: 10, slots: 16, part: 64, neutral: 16, neutralCount: 8 });
    expect(EXPANSION_BITS).toEqual({ outcasts: 1, seekers: 2, rift: 4 });
    expect(SPECIES_CODES).toEqual({ terran: 1, eridani: 2, hydran: 3, planta: 4, draco: 5, mechanema: 6, orion: 7, exiles: 8, rho_indi: 9, magellan: 10, lyra: 11 });
    expect(NEUTRAL_CODES).toEqual({ ancient: 1, ancient_adv: 2, guardian: 3, guardian_adv: 4, gcds: 5, gcds_adv: 6 });
    expect(PART_CODES).toEqual({
      ion_cannon: 1, plasma_cannon: 2, soliton_cannon: 3, antimatter_cannon: 4, plasma_missile: 5, rift_cannon: 6, flux_missile: 7,
      electron_computer: 8, positron_computer: 9, gluon_computer: 10, gauss_shield: 11, phase_shield: 12, absorption_shield: 13, hull: 14,
      improved_hull: 15, conifold_field: 16, sentient_hull: 17, nuclear_drive: 18, fusion_drive: 19, tachyon_drive: 20, transition_drive: 21,
      nuclear_source: 22, fusion_source: 23, tachyon_source: 24, zero_point_source: 25, ion_disruptor: 26, ion_turret: 27, plasma_turret: 28,
      soliton_charger: 29, ion_missile: 30, antimatter_missile: 31, soliton_missile: 32, axion_computer: 33, flux_shield: 34, inversion_shield: 35,
      morph_shield: 36, shard_hull: 37, conformal_drive: 38, nonlinear_drive: 39, jump_drive: 40, hypergrid_source: 41, ion_turret_exile: 42,
      muon_source: 43, rift_conductor: 44,
    });
  });

  it('exist for everything, once each', () => {
    const check = (codes: Record<string, number>, ids: string[], limit: number) => {
      expect(Object.keys(codes).sort()).toEqual(ids.slice().sort());
      expect(new Set(Object.values(codes)).size).toBe(ids.length);
      for (const c of Object.values(codes)) expect(c > 0 && c < limit).toBe(true);
    };
    check(PART_CODES, PARTS.map((p) => p.id), LIMIT.part);
    check(SPECIES_CODES, SPECIES.map((s) => s.id), LIMIT.species);
    check(NEUTRAL_CODES, NEUTRALS.map((n) => n.id), LIMIT.neutral);
    check(SHIP_CODES, SHIP_ORDER, LIMIT.ship);
    for (const t of SHIP_ORDER) expect(MAX_COUNT[t]).toBeLessThan(LIMIT.count);
    for (const n of NEUTRALS) expect(MAX_COUNT[n.id]).toBeLessThan(LIMIT.neutralCount);
    expect(Object.keys(EXPANSION_BITS).sort()).toEqual(Object.keys(defaultBattle().expansions).sort());
  });
});

describe('round trip', () => {
  it('every species, ship, part and neutral', () => {
    for (const sp of SPECIES)
      for (const t of shipTypesOf(sp.id)) {
        const printed = versus(playerSide(sp.id, { [t]: MAX_COUNT[t] }), playerSide(sp.id, { [t]: 1 }));
        expect(bare(read(encodeBattle(printed)))).toEqual(bare(printed));
      }
    for (const p of PARTS) {
      const s = reduce(defaultBattle(), { type: 'setPart', ref: { side: 'attacker', key: 'cruiser' }, slot: 2, part: p.id });
      expect(read(encodeBattle(s)).attacker.blueprints.cruiser!.slots).toEqual(s.attacker.blueprints.cruiser!.slots);
    }
    for (const n of NEUTRALS) {
      const s = versus(playerSide('terran', { cruiser: 1 }), { kind: 'neutral', groups: [{ neutralId: n.id, count: MAX_COUNT[n.id] }] });
      expect(bare(read(encodeBattle(s)))).toEqual(bare(s));
    }
  });

  it('random battles, in codes of letters and digits only', () => {
    let seed = 7;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let i = 0; i < 1000; i++) {
      const s = randomBattle(rnd), code = encodeBattle(s);
      expect(code).toMatch(/^[1-9A-HJ-NP-Za-km-z]{5,100}$/);
      expect(bare(read(code))).toEqual(bare(s));
      expect(encodeBattle(read(code))).toBe(code);
    }
  });

  it('keeps a changed blueprint without ships, but no empty groups or benched fleet', () => {
    let s = reduce(defaultBattle(), { type: 'setPart', ref: { side: 'attacker', key: 'cruiser' }, slot: 0, part: 'plasma_cannon' });
    s = reduce(s, { type: 'setCount', ref: { side: 'attacker', key: 'cruiser' }, count: 0 });
    s = { ...s, benched: playerSide('draco', { cruiser: 1 }) };
    const back = read(encodeBattle(s));
    expect(back.attacker.counts).toEqual({ interceptor: 2 });
    expect(back.attacker.blueprints.cruiser!.slots[0]).toBe('plasma_cannon');
    expect(back.benched).toBeUndefined();
  });
});

// Links as they were first made. They have to open for good: don't change them.
const LINKS = ['2xFT4BSa4c', 'tqDFAeWFaR9qqipayDE', 'AgAqMj4gfNU3bgis5CnZr'];

const { version, expansions, species, switch: onOff, rerolls, ship, count, slots, part, neutral, neutralCount } = LIMIT;
const START: Entry[] = [[2, version], [7, expansions]];
const orion = (...groups: Entry[]): Entry[] => [[SPECIES_CODES.orion, species], [0, onOff], ...groups, [0, ship]];
const lyra = (n: number): Entry[] => [[SPECIES_CODES.lyra, species], [0, onOff], [n, rerolls], ...TWO, [0, ship]];
const ships = (type: number, n: number): Entry[] => [[type, ship], [n, count], [0, onOff]];
const TWO = ships(SHIP_CODES.interceptor, 2);
/** Two interceptors with these parts and, last, the one outside. */
const fitted = (length: number, ...parts: number[]): Entry[] => [[SHIP_CODES.interceptor, ship], [2, count], [1, onOff], [length, slots], ...parts.map((p): Entry => [p, part])];
const neutrals = (...groups: [number, number][]): Entry[] => [[0, species], ...groups.flatMap(([id, n]): Entry[] => [[id, neutral], [n, neutralCount]]), [0, neutral]];
const ANCIENTS = neutrals([NEUTRAL_CODES.ancient, 2]);
const { ion_cannon: ion, gauss_shield: gauss, nuclear_source: source, nuclear_drive: drive, muon_source: muon, hull } = PART_CODES;

describe('links already out there', () => {
  it('open', () => {
    expect(encodeBattle(defaultBattle())).toBe(LINKS[0]);
    expect(pack([...START, ...orion(...TWO, ...ships(SHIP_CODES.cruiser, 1)), ...ANCIENTS])).toBe(LINKS[0]);
    expect(read(LINKS[1])).toMatchObject({
      attacker: { species: 'lyra', antimatterSplitter: true, rerolls: 6, counts: { interceptor: 3, cruiser: 1 }, blueprints: { cruiser: { slots: ['plasma_cannon', 'hull', 'plasma_cannon', 'nuclear_source', 'electron_computer', 'nuclear_drive'], outside: ['muon_source'] } } },
      defender: { species: 'terran', counts: { dreadnought: 2, starbase: 4 } },
    });
    expect(read(LINKS[2])).toMatchObject({ expansions: { outcasts: true, seekers: true, rift: false }, attacker: { species: 'exiles', counts: { orbital: 2, interceptor: 1 } } });
  });
  it('restart a ship whose board has other slots now', () => {
    const s = read(pack([...START, ...orion(...fitted(2, ion, hull, 0)), ...ANCIENTS]));
    expect(s.attacker.blueprints.interceptor!.slots).toEqual(templateFor('orion', 'interceptor')!.slots);
  });
});

describe('bad links', () => {
  it('with one character changed, two neighbours swapped, or one or two cut off', () => {
    for (const code of LINKS) {
      const bad = (x: string) => expect(decodeBattle(x), x).toEqual({ problem: 'damaged' });
      for (const n of [1, 2]) bad(code.slice(0, -n));
      for (let i = 0; i < code.length; i++) {
        for (const c of DIGITS + '0OIl.-~ ') if (c !== code[i]) bad(code.slice(0, i) + c + code.slice(i + 1));
        if (i && code[i] !== code[i - 1]) bad(code.slice(0, i - 1) + code[i] + code[i - 1] + code.slice(i + 1));
      }
      bad(DIGITS[0] + code);
    }
  });
  it('cut off anywhere', () => {
    for (const code of LINKS) for (let i = 0; i < code.length; i++) expect(decodeBattle(code.slice(0, i)), code.slice(0, i)).toEqual({ problem: 'damaged' });
  });
  it.each<[string, Entry[]]>([
    ['a later version', [[3, version], [12345, 99999]]],
    ['an unknown expansion', [[2, version], [8, expansions], ...orion(...TWO), ...ANCIENTS]],
    ['an unknown species', [...START, [31, species], [0, onOff], ...TWO, [0, ship], ...ANCIENTS]],
    ['an unknown part', [...START, ...orion(...fitted(4, ion, 63, source, drive, 0)), ...ANCIENTS]],
    ['an unknown neutral', [...START, ...orion(...TWO), ...neutrals([15, 2])]],
    ['an unknown ship', [...START, ...orion(...ships(7, 2)), ...ANCIENTS]],
  ])('newer: %s', (_, entries) => expect(decodeBattle(pack(entries))).toEqual({ problem: 'newer' }));
  it.each<[string, Entry[]]>([
    ['too many ships', [...START, ...orion(...ships(SHIP_CODES.interceptor, 9)), ...ANCIENTS]],
    ['too many neutrals', [...START, ...orion(...TWO), ...neutrals([NEUTRAL_CODES.gcds, 2])]],
    ['no ships', [...START, ...orion(), ...ANCIENTS]],
    ['only empty groups', [...START, ...orion(...ships(SHIP_CODES.interceptor, 0)), ...ANCIENTS]],
    ['no defenders', [...START, ...orion(...TWO), ...neutrals()]],
    ['a neutral attacker', [...START, ...ANCIENTS, ...ANCIENTS]],
    ['a ship twice', [...START, ...orion(...TWO, ...TWO), ...ANCIENTS]],
    ['a neutral twice', [...START, ...orion(...TWO), ...neutrals([1, 1], [1, 1])]],
    ['a ship the species lacks', [...START, ...orion(...ships(SHIP_CODES.orbital, 1)), ...ANCIENTS]],
    ['too many rerolls', [...START, ...lyra(7), ...ANCIENTS]],
    ['a part that may not go outside', [...START, ...orion(...fitted(4, ion, gauss, source, drive, hull)), ...ANCIENTS]],
    ['a side missing', [...START, ...orion(...TWO)]],
    ['a side too many', [...START, ...orion(...TWO), ...ANCIENTS, ...ANCIENTS, [1, 2]]],
    ['the spelled-out version', [[1, version], [7, expansions], ...orion(...TWO), ...ANCIENTS]],
    ['nothing', []],
  ])('damaged: %s', (_, entries) => expect(decodeBattle(pack(entries))).toEqual({ problem: 'damaged' }));
  it('a part that may go outside is no problem', () => {
    expect(read(pack([...START, ...orion(...fitted(4, ion, gauss, source, drive, muon)), ...ANCIENTS])).attacker.blueprints.interceptor!.outside).toEqual(['muon_source']);
  });
  it('never throw, and whatever does open works', () => {
    let seed = 3, opened = 0;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const whole = [...START, ...lyra(6), ...orion(...fitted(4, ion, gauss, source, drive, muon))];
    for (let i = 0; i < 20000; i++) {
      const entries = whole.map((e): Entry => [...e]);
      for (let n = 0; n < 1 + rnd() * 3; n++) {
        const e = entries[Math.floor(rnd() * entries.length)];
        e[0] = Math.floor(rnd() * e[1]);
      }
      const r = decodeBattle(pack(entries));
      if ('battle' in r) {
        opens(r.battle);
        opened++;
      }
    }
    expect(opened).toBeGreaterThan(1000);
    for (const x of ['', '-', '__proto__', '#b=', 'é'.repeat(20), 'a'.repeat(1e6), '1-7-por00.i2.c1-n.an2-qb']) expect(decodeBattle(x)).toEqual({ problem: 'damaged' });
  });
});

describe('finding a code in text', () => {
  const [code] = LINKS;
  it.each([`https://halys.app/b/${code}`, `Look: https://halys.app/b/${code}. Nice!`, `https://halys.app/#b=${code}`, `#b=${code}`, code, ` ${code}\n`, `Look: https://halys.app/#b=${code}. Nice!`, `(http://10.0.0.5:5173/#b=${code})`])('%s', (text) => expect(codeIn(text)).toBe(code));
  it('finds none', () => {
    for (const x of ['', 'no link here', 'https://halys.app/#other thing']) expect(codeIn(x)).toBeNull();
  });
});

describe('saves', () => {
  const save = (): any => JSON.parse(JSON.stringify(defaultBattle()));
  it('as Halys wrote them load unchanged, down to groups at 0 and the benched fleet', () => {
    let s = reduce(defaultBattle(), { type: 'addGroup', side: 'attacker', key: 'dreadnought' });
    s = reduce(s, { type: 'setCount', ref: { side: 'attacker', key: 'dreadnought' }, count: 0 });
    s = reduce(s, { type: 'setDefenderKind', kind: 'player' });
    s = reduce(s, { type: 'setOutside', ref: { side: 'defender', key: 'interceptor' }, parts: ['muon_source'] });
    expect(s.benched).toBeDefined();
    expect(loadBattle(JSON.stringify(s))).toEqual(s);
  });
  it('take what is missing from the board and the defaults', () => {
    const s = save();
    delete s.expansions.rift;
    delete s.attacker.blueprints.starbase;
    const back = checkBattle(s)!;
    expect(back.expansions.rift).toBe(true);
    expect(back.attacker.blueprints.starbase!.slots).toEqual(templateFor('orion', 'starbase')!.slots);
  });
  it('let nothing unknown in, and leave what they were given alone', () => {
    const s = { ...save(), extra: 1 };
    s.attacker.blueprints.cruiser.name = '<b>';
    s.attacker.extra = 1;
    const before = JSON.stringify(s), back = checkBattle(s)!;
    expect(JSON.stringify(s)).toBe(before);
    expect(JSON.stringify(back)).not.toMatch(/extra|<b>/);
  });
  const broken: [string, (s: any) => void][] = [
    ['an unknown part', (s) => (s.attacker.blueprints.cruiser.slots[0] = 'nope')],
    ['a part named like an object’s own', (s) => (s.attacker.blueprints.cruiser.slots[0] = 'constructor')],
    ['no ships on either side', (s) => ((s.attacker.counts = {}), (s.defender.groups = []))],
    ['ships only at 0', (s) => (s.attacker.counts = { cruiser: 0 })],
    ['a count that is text', (s) => (s.attacker.counts.cruiser = '1')],
    ['half a ship', (s) => (s.attacker.counts.cruiser = 1.5)],
    ['fewer than no ships', (s) => (s.attacker.counts.cruiser = -1)],
    ['too many ships', (s) => (s.attacker.counts.cruiser = 1e9)],
    ['a ship type that isn’t one', (s) => (s.attacker.counts.toString = 1)],
    ['a hull outside the grid', (s) => (s.attacker.blueprints.cruiser.outside = ['hull'])],
    ['slots that are no list', (s) => (s.attacker.blueprints.cruiser.slots = 'abc')],
    ['a blueprint that is null', (s) => (s.attacker.blueprints.cruiser = null)],
    ['rerolls without end', (s) => (s.attacker.rerolls = 99)],
    ['a switch that is text', (s) => (s.expansions.rift = 'no')],
    ['a neutral attacker', (s) => (s.attacker = s.defender)],
    ['neutral groups that are null', (s) => (s.defender.groups = [null])],
  ];
  it.each(broken)('with %s give the starting battle', (_, damage) => {
    const s = save();
    damage(s);
    expect(checkBattle(s)).toBeNull();
    const back = loadBattle(JSON.stringify(s));
    expect(bare(back)).toEqual(bare(defaultBattle()));
    opens(back);
  });
  it('that are no battle at all', () => {
    for (const x of [null, undefined, 1, 'x', [], {}, { version: 2 }]) expect(checkBattle(x)).toBeNull();
  });
});
