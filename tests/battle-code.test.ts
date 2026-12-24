// Battles as links and saves: the encoding, and what is let in from outside.
import { describe, expect, it } from 'vitest';
import { SPECIES, templateFor } from '../src/data/blueprints';
import { NEUTRALS } from '../src/data/neutrals';
import { PARTS } from '../src/data/parts';
import { checkBattle, defaultBattle, loadBattle, MAX_COUNT, openGroup, playerSide, reduce, SHIP_ORDER, shipTypesOf, type BattleState, type PlayerSide } from '../src/state/battle';
import { checksum, decodeBattle, EMPTY, encodeBattle, EXPANSION_BITS, NEUTRAL_CODES, PART_CODES, SHIP_CODES, SPECIES_CODES } from '../src/state/battleCode';
import { toBattle } from '../src/state/toBattle';
import { codeIn } from '../src/ui/share';

/** A battle without its random blueprint ids. */
const bare = (x: unknown) => JSON.parse(JSON.stringify(x, (k, v) => (k === 'id' ? undefined : v)));
const read = (code: string): BattleState => {
  const r = decodeBattle(code);
  if ('problem' in r) throw new Error(`${code}: ${r.problem}`);
  return r.battle;
};
const signed = (body: string) => `${body}-${checksum(body)}`;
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
    expect(SHIP_CODES).toEqual({ interceptor: 'i', cruiser: 'c', dreadnought: 'd', starbase: 's', orbital: 'o' });
    expect(EXPANSION_BITS).toEqual({ outcasts: 1, seekers: 2, rift: 4 });
    expect(SPECIES_CODES).toEqual({ terran: 'te', eridani: 'er', hydran: 'hy', planta: 'pl', draco: 'dr', mechanema: 'me', orion: 'or', exiles: 'ex', rho_indi: 'rh', magellan: 'ma', lyra: 'ly' });
    expect(NEUTRAL_CODES).toEqual({ ancient: 'an', ancient_adv: 'aa', guardian: 'gu', guardian_adv: 'ga', gcds: 'gc', gcds_adv: 'gd' });
    expect(PART_CODES).toEqual({
      ion_cannon: 'ic', plasma_cannon: 'pc', soliton_cannon: 'sc', antimatter_cannon: 'ac', plasma_missile: 'pm', rift_cannon: 'rc', flux_missile: 'fm',
      electron_computer: 'ec', positron_computer: 'po', gluon_computer: 'gl', gauss_shield: 'gs', phase_shield: 'ps', absorption_shield: 'as',
      hull: 'hu', improved_hull: 'ih', conifold_field: 'cf', sentient_hull: 'sh', nuclear_drive: 'nd', fusion_drive: 'fd', tachyon_drive: 'td', transition_drive: 'tr',
      nuclear_source: 'ns', fusion_source: 'fs', tachyon_source: 'ts', zero_point_source: 'zp', ion_disruptor: 'id', ion_turret: 'it', plasma_turret: 'pt',
      soliton_charger: 'sg', ion_missile: 'im', antimatter_missile: 'am', soliton_missile: 'sm', axion_computer: 'ax', flux_shield: 'fl', inversion_shield: 'is',
      morph_shield: 'mo', shard_hull: 'sd', conformal_drive: 'co', nonlinear_drive: 'nl', jump_drive: 'jd', hypergrid_source: 'hs', ion_turret_exile: 'ie',
      muon_source: 'mu', rift_conductor: 'rd',
    });
  });

  it('exist for everything, once each', () => {
    const check = (codes: Record<string, string>, ids: string[], length: number) => {
      expect(Object.keys(codes).sort()).toEqual(ids.slice().sort());
      expect(new Set(Object.values(codes)).size).toBe(ids.length);
      for (const c of Object.values(codes)) expect(c).toMatch(new RegExp(`^[a-z]{${length}}$`));
    };
    check(PART_CODES, PARTS.map((p) => p.id), 2);
    check(SPECIES_CODES, SPECIES.map((s) => s.id), 2);
    check(NEUTRAL_CODES, NEUTRALS.map((n) => n.id), 2);
    check(SHIP_CODES, SHIP_ORDER, 1);
    expect(Object.keys(EXPANSION_BITS).sort()).toEqual(Object.keys(defaultBattle().expansions).sort());
    expect(Object.values(PART_CODES)).not.toContain(EMPTY);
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

  it('random battles, in codes safe to put in a chat', () => {
    let seed = 7;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let i = 0; i < 1000; i++) {
      const s = randomBattle(rnd), code = encodeBattle(s);
      expect(code).toMatch(/^[0-9A-Za-z.-]+[0-9a-z]$/);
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
const OLD_LINKS = ['1-7-por00.i2.c1-n.an2-qb', '1-7-ply16.i3.c1pchupcnsecndOmu-pte00.d2.s4-vy', '1-3-pex00.o2.c0icxxecnspond.i1-n.aa1.gu1.gd1-3r'];

describe('links already out there', () => {
  it('open', () => {
    expect(encodeBattle(defaultBattle())).toBe(OLD_LINKS[0]);
    expect(read(OLD_LINKS[1])).toMatchObject({
      attacker: { species: 'lyra', antimatterSplitter: true, rerolls: 6, counts: { interceptor: 3, cruiser: 1 }, blueprints: { cruiser: { slots: ['plasma_cannon', 'hull', 'plasma_cannon', 'nuclear_source', 'electron_computer', 'nuclear_drive'], outside: ['muon_source'] } } },
      defender: { species: 'terran', counts: { dreadnought: 2, starbase: 4 } },
    });
    expect(read(OLD_LINKS[2])).toMatchObject({ expansions: { outcasts: true, seekers: true, rift: false }, attacker: { species: 'exiles', counts: { orbital: 2, interceptor: 1 } } });
  });
  it('restart a ship whose board has other slots now', () => {
    const s = read(signed('1-7-por00.c1ichu-n.an2'));
    expect(s.attacker.blueprints.cruiser!.slots).toEqual(templateFor('orion', 'cruiser')!.slots);
  });
});

describe('bad links', () => {
  const [, code] = OLD_LINKS;
  it('cut off anywhere, or with any one character changed', () => {
    for (let i = 0; i < code.length; i++) expect(decodeBattle(code.slice(0, i)), code.slice(0, i)).toEqual({ problem: 'damaged' });
    for (let i = 0; i < code.length; i++)
      for (const c of '0129abxzAO.-~ ') if (c !== code[i]) expect(decodeBattle(code.slice(0, i) + c + code.slice(i + 1))).toEqual({ problem: 'damaged' });
  });
  it.each([
    ['a later version', '2-whatever-comes'],
    ['an unknown expansion', '1-8-por00.i2-n.an2'],
    ['an unknown species', '1-7-pzz00.i2-n.an2'],
    ['an unknown part', '1-7-por00.i2iczznsnd-n.an2'],
    ['an unknown neutral', '1-7-por00.i2-n.zz2'],
    ['an unknown ship', '1-7-por00.z2-n.an2'],
  ])('newer: %s', (_, body) => expect(decodeBattle(signed(body))).toEqual({ problem: 'newer' }));
  it.each([
    ['too many ships', '1-7-por00.i9-n.an2'],
    ['too many neutrals', '1-7-por00.i2-n.gc2'],
    ['no ships', '1-7-por00-n.an2'],
    ['only empty groups', '1-7-por00.i0-n.an2'],
    ['no defenders', '1-7-por00.i2-n'],
    ['a neutral attacker', '1-7-n.an2-n.an2'],
    ['a ship twice', '1-7-por00.i2.i1-n.an2'],
    ['a neutral twice', '1-7-por00.i2-n.an1.an1'],
    ['a ship the species lacks', '1-7-por00.o1-n.an2'],
    ['too many rerolls', '1-7-ply09.i2-n.an2'],
    ['a part that may not go outside', '1-7-por00.i2icgsnsndOhu-n.an2'],
    ['two parts outside', '1-7-por00.i2icgsnsndOmumu-n.an2'],
    ['nothing outside', '1-7-por00.i2icgsnsndOxx-n.an2'],
    ['half a part', '1-7-por00.i2icgsnsn-n.an2'],
    ['a side missing', '1-7-por00.i2'],
    ['a side too many', '1-7-por00.i2-n.an2-n.an2'],
    ['version 0', '0-7-por00.i2-n.an2'],
  ])('damaged: %s', (_, body) => expect(decodeBattle(signed(body))).toEqual({ problem: 'damaged' }));
  it('never throw, and whatever does open works', () => {
    let seed = 3;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const chars = '0123456789abcdehilmnoprstxOp.-';
    for (let i = 0; i < 20000; i++) {
      const body = code.slice(0, -3).split('');
      for (let n = 0; n < 1 + rnd() * 3; n++) body[Math.floor(rnd() * body.length)] = chars[Math.floor(rnd() * chars.length)];
      const r = decodeBattle(signed(body.join('')));
      if ('battle' in r) opens(r.battle);
    }
    for (const x of ['', '-', '__proto__', '#b=', 'é'.repeat(20), 'a'.repeat(1e6)]) expect(decodeBattle(x)).toEqual({ problem: 'damaged' });
  });
});

describe('finding a code in text', () => {
  const [code] = OLD_LINKS;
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
