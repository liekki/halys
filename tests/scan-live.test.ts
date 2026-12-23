// When the live picture's readings are trusted, and how they help the photo's.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { boardOf, cornersOf } from '../src/scan/geometry';
import { extraSlots, onLarger } from '../src/scan/larger';
import { layoutFor, layoutOf } from '../src/data/boardLayout';
import { templateFor } from '../src/data/blueprints';
import { checkSpecies } from '../src/scan/species';
import { washedOut } from '../src/scan/model';
import { speciesVotes } from '../src/scan/strip';
import { votes, withSettled } from '../src/scan/live';
import { follower } from '../src/scan/motion';
import type { Crew } from '../src/ui/scan/crew';
import { liveScan } from '../src/ui/scan/liveScan';
import type { SlotReading } from '../src/scan/recognise';

const r = (slot: number, part: string | null, sure = true): SlotReading => ({ slot, part, sure, runnerUp: null, fit: sure ? 0.85 : 0.4 });
const after = (frames: SlotReading[][], every = 300) => {
  const v = votes();
  frames.forEach((f, i) => v.add(f, i * every));
  return v.settled().map((x) => [x.slot, x.part]);
};

describe('settling', () => {
  it('needs three sure frames that agree', () => {
    expect(after([[r(0, 'hull')], [r(0, 'hull')]])).toEqual([]);
    expect(after([[r(0, 'hull')], [r(0, 'hull')], [r(0, 'hull')]])).toEqual([[0, 'hull']]);
    expect(after([[r(0, 'hull')], [r(0, 'hull', false)], [r(0, 'hull')]])).toEqual([]);
  });
  it('needs only two when both are very sure', () => {
    const very = [{ ...r(0, 'hull'), fit: 0.95 }];
    expect(after([very])).toEqual([]);
    expect(after([very, very])).toEqual([[0, 'hull']]);
    expect(after([very, very], 50)).toEqual([]);
  });
  it('needs them spread over time, as frames taken at once share their mistakes', () => {
    expect(after([[r(0, 'hull')], [r(0, 'hull')], [r(0, 'hull')]], 50)).toEqual([]);
  });
  it('bridges frames where a reflection hides the slot', () => {
    expect(after([[r(0, 'hull')], [r(0, null, false)], [r(0, 'hull')], [r(0, 'ion_cannon', false)], [r(0, 'hull')]])).toEqual([[0, 'hull']]);
  });
  it('settles an empty slot as fast as a part', () => {
    expect(after([[r(0, null)], [r(0, null)], [r(0, null)]])).toEqual([[0, null]]);
  });
  it('counts only frames where the picture was in the same place, as elsewhere a slot shows its neighbour', () => {
    const v = votes(), add = (part: string, at: number, x: number) => v.add([r(0, part)], at, [x, 0]);
    [0, 300, 600].forEach((t) => add('hull', t, 0));
    v.add([], 900, [1, 0]);
    expect([v.settled(), v.latest()]).toEqual([[], []]);
    v.add([], 1200, [0.2, 0]);
    expect(v.settled().map((x) => x.part)).toEqual(['hull']);
  });
  it('goes by the latest sure frames, so what was seen while aiming holds nothing back', () => {
    const hull = Array.from({ length: 3 }, () => [r(0, 'hull')]), ion = (n: number) => Array.from({ length: n }, () => [r(0, 'ion_cannon')]);
    expect(after([...hull, ...ion(2)])).toEqual([]);
    expect(after([...hull, ...ion(3)])).toEqual([[0, 'ion_cannon']]);
    expect(after([...ion(1), ...hull.slice(1), ...ion(1), ...hull.slice(1)])).toEqual([]);
  });
});

it('sees when a reflection could be hiding a part', () => {
  const slot = (white: number) => ({ width: 136, height: 136, data: Uint8ClampedArray.from({ length: 136 * 136 * 4 }, (_, i) => (i % 4 === 3 || Math.floor(i / 4 / 136) < white ? 255 : 50)) });
  expect(washedOut(slot(0))).toBe(false);
  expect(washedOut(slot(70))).toBe(true);
});

describe('helping the photo', () => {
  it('fills in slots the photo is unsure of', () => {
    expect(withSettled([r(0, 'hull', false)], [r(0, 'gauss_shield')])).toEqual([{ ...r(0, 'gauss_shield'), runnerUp: 'hull' }]);
    expect(withSettled([r(0, 'hull', false)], [r(0, 'hull')])[0]).toMatchObject({ part: 'hull', sure: true });
  });
  it('asks to check a slot when both are sure and disagree', () => {
    expect(withSettled([r(0, 'hull')], [r(0, 'gauss_shield')])[0]).toMatchObject({ part: 'hull', sure: false, runnerUp: 'gauss_shield' });
  });
  it('leaves slots that never settled alone', () => {
    expect(withSettled([r(0, 'hull'), r(1, null, false)], [])).toEqual([r(0, 'hull'), r(1, null, false)]);
  });
});

it('takes a hidden slot for no sign of another species', () => {
  const seen = (hidden: boolean) => [r(0, 'ion_cannon'), { ...r(1, null, false), runnerUp: 'gauss_shield', hidden }, r(2, 'nuclear_source'), r(3, 'nuclear_drive')];
  const check = (hidden: boolean) => checkSpecies(seen(hidden), { energy: null, shield: false, initiative: null }, 'orion', 'interceptor', ['orion', 'terran']);
  expect(check(false).others).toEqual(['terran']);
  expect(check(true)).toMatchObject({ others: [], readings: [{}, { part: 'gauss_shield', sure: false }, {}, {}] });
});

describe('an outline on part of a bigger ship', () => {
  const board = (s: 'interceptor' | 'cruiser' | 'dreadnought') => boardOf(layoutFor(templateFor('terran', s)!));
  const photo = { width: 8, height: 8, data: new Uint8ClampedArray(256) }, small = board('interceptor');
  let n = 0;
  const on = (seen: (string | null)[], sure = true) => onLarger(photo, small, cornersOf(small), [board('cruiser')], [null, 'hull'], (crops) => crops.map((c) => r(c.slot, seen[n++ % 2], sure)));
  it('knows where the bigger ship has more slots', () => {
    expect(extraSlots(small, board('cruiser')).every((w) => w.length === 2)).toBe(true);
    expect(extraSlots(board('dreadnought'), small)).toEqual([]);
  });
  it('also looks above one side and below the other, as on a board turned a little', () => {
    const at = extraSlots(small, board('cruiser')).map((w) => w.map(([x, y]) => `${x},${y.toFixed(1)}`).sort().join(' '));
    expect(at).toEqual(expect.arrayContaining(['0,-0.2 2,-0.2', '0,1.8 2,1.8', '0,-0.2 2,1.8', '0,1.8 2,-0.2']));
  });
  beforeEach(() => void (n = 0));
  it('needs parts there, of which one may be the empty slot', () => {
    expect(on(['hull', 'hull'])).toBe(true);
    expect(on(['hull', null])).toBe(true);
    expect(on([null, null])).toBe(false);
    expect(on(['hull', 'hull'], false)).toBe(false);
  });
});

describe('a bigger ship under the outline', () => {
  it('is not taken for the smaller one after a single check that misses it', async () => {
    let now = 0;
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => now);
    const board = { slots: [{ slot: 0, x: 0, y: 0 }], w: 1, h: 1 }, larger = [true, false, true, false, false, false];
    let asked = 0;
    const answers = { frame: () => ({ readings: [{ slot: 0, part: 'hull', sure: true, runnerUp: null, fit: 1 }], at: [0, 0], ms: 1 }), ship: () => ({ wrong: larger[asked++], place: 'on', strip: { species: null, ship: null, guess: null } }), keep: () => ({ data: new Uint8ClampedArray(4), width: 1, height: 1 }), align: () => [] };
    const fake = { ready: () => {}, stop: () => {}, ask: async (_: string, job: keyof typeof answers) => answers[job]() } as unknown as Crew;
    const scan = liveScan(fake, board, [board], 'interceptor', [[null, 'hull']], (r) => ({ sure: r, complete: r.length === 1 }));
    let got: Awaited<ReturnType<typeof scan.look>> = null;
    for (let i = 0; i < 40 && !(got && 'photo' in got); i++) {
      now += 150;
      got = await scan.look(async () => ({ frame: { data: new Uint8ClampedArray(4), width: 1, height: 1 }, corners: [[0, 0], [1, 0], [1, 1], [0, 1]] }) as never);
    }
    clock.mockRestore();
    expect(got && 'photo' in got).toBe(true);
    expect(asked).toBe(larger.length); // finished only after three clear checks in a row
  });
});

it('never finishes with the outline beside the ship, and looks longer when its place cannot be told', async () => {
  const run = async (places: ('on' | 'beside' | null)[]) => {
    let now = 0, asked = 0;
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => now), told: string[] = [], pic = () => ({ data: new Uint8ClampedArray(4), width: 1, height: 1 });
    const answers = { frame: () => ({ readings: [r(0, 'hull')], at: [0, 0], ms: 1 }), ship: () => ({ wrong: false, place: places[Math.min(asked++, places.length - 1)], strip: { species: null, ship: null, guess: null } }), keep: pic, align: () => [] };
    const fake = { ready: () => {}, stop: () => {}, ask: async (_: string, job: keyof typeof answers) => answers[job]() } as unknown as Crew;
    const scan = liveScan(fake, { slots: [{ slot: 0, x: 0, y: 0 }], w: 1, h: 1 }, [], 'interceptor', [['hull']], (x) => ({ sure: x, complete: x.length === 1 }));
    for (let i = 0; i < 30; i++) {
      now += 150;
      const got = await scan.look(async () => ({ frame: pic(), corners: [[0, 0], [1, 0], [1, 1], [0, 1]] }) as never);
      if (got && 'photo' in got) {
        clock.mockRestore();
        return { asked, told };
      }
      if (got?.wrong) told.push(...Object.keys(got.wrong));
    }
    clock.mockRestore();
    return null;
  };
  expect(await run(['on'])).toEqual({ asked: 1, told: [] });
  expect(await run(['beside'])).toBe(null);
  expect((await run(['beside', 'on']))?.told).toContain('beside');
  expect(await run([null])).toEqual({ asked: 3, told: [] });
});

it('follows the picture as the phone moves', () => {
  const blob = (x: number, y: number) => Math.sin(x / 31) * 60 + Math.cos(y / 23 + x / 57) * 50 + Math.sin((x * y) / 9000) * 40 + 120;
  const at = (dx: number, dy: number) => ({ width: 360, height: 640, data: Uint8ClampedArray.from({ length: 360 * 640 * 4 }, (_, i) => blob(((i >> 2) % 360) + dx, Math.floor((i >> 2) / 360) + dy)) });
  const follow = follower();
  let p = follow(at(0, 0));
  for (const x of [20, 40, 60, 80]) p = follow(at(x, x / 4));
  expect(Math.hypot(p[0] + 80, p[1] + 20)).toBeLessThan(8);
  p = follow(at(0, 0));
  expect(Math.hypot(...p)).toBeLessThan(8);
});

it("asks for another outline when the strip names a species whose slots lie otherwise", async () => {
  const corners = [[0, 0], [1, 0], [1, 1], [0, 1]], look = async (chosen: string, named: string, ship: 'interceptor' | 'starbase') => {
    const board = boardOf(layoutOf(chosen, ship)), strip = { species: named, ship, guess: { species: named, chance: 1 } };
    const answers = { frame: () => ({ readings: board.slots.map(({ slot }) => r(slot, null, slot > 0)), at: [0, 0], ms: 1 }), ship: () => ({ wrong: false, place: 'on', strip }), align: () => corners };
    const fake = { ready: () => {}, stop: () => {}, ask: async (_: string, job: keyof typeof answers) => answers[job]() } as unknown as Crew;
    const scan = liveScan(fake, board, [], ship, board.slots.map(() => [null]), (x) => ({ sure: x.filter((y) => y.sure), complete: false }));
    for (let i = 0; i < 12; i++) {
      const got = await scan.look(async () => ({ frame: { data: new Uint8ClampedArray(4), width: 1, height: 1 }, corners }) as never);
      if (got && 'wrong' in got && got.wrong) return got.wrong;
    }
    return null;
  };
  expect(await look('terran', 'planta', 'interceptor')).toEqual({ species: 'planta' });
  expect(await look('planta', 'hydran', 'interceptor')).toEqual({ species: 'hydran' });
  expect(await look('terran', 'orion', 'starbase')).toEqual({ species: 'orion' });
  expect(await look('terran', 'orion', 'interceptor')).toBe(null);
});

it('weighs several looks at the strip', () => {
  const told = (...looks: [string, number][]) => {
    const v = speciesVotes();
    for (const [species, chance] of looks) v.add({ species: null, ship: null, guess: { species, chance } });
    return v.winner();
  };
  expect(told(['draco', 0.95])).toBe('draco');
  expect(told(['draco', 0.6])).toBe(null);
  expect(told(['mechanema', 0.6], ['mechanema', 0.5], ['mechanema', 0.5])).toBe('mechanema');
  expect(told(['draco', 0.85], ['mechanema', 0.95], ['mechanema', 0.9])).toBe('mechanema');
  expect(told(['draco', 0.85], ['mechanema', 0.9])).toBe(null);
});
