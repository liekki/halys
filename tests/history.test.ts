import { describe, expect, it } from 'vitest';
import { countOf, defaultBattle, playerSide, reduce, type BattleState, type GroupRef, type SideId } from '../src/state/battle';
import { lastStep, MAX_STEPS, newHistory, nextStep, reduceHistory, type History, type HistoryAction } from '../src/state/history';

const INT: GroupRef = { side: 'attacker', key: 'interceptor' };
const CRU: GroupRef = { side: 'attacker', key: 'cruiser' };
const start = (): BattleState => ({ ...defaultBattle(), attacker: playerSide('terran', { interceptor: 2, cruiser: 1 }) });
const run = (h: History, ...actions: HistoryAction[]) => actions.reduce(reduceHistory, h);
const undo = (open: GroupRef | null = null): HistoryAction => ({ type: 'undo', open });
const redo = (open: GroupRef | null = null): HistoryAction => ({ type: 'redo', open });
const part = (slot: number, id: string | null, ref = INT): HistoryAction => ({ type: 'setPart', ref, slot, part: id });
const count = (n: number, ref = INT): HistoryAction => ({ type: 'setCount', ref, count: n });

describe('undo', () => {
  it('takes back one change at a time, newest first', () => {
    const h0 = newHistory(start());
    const h1 = run(h0, part(0, null)), h2 = run(h1, part(2, null));
    expect(run(h2, undo()).battle).toEqual(h1.battle);
    expect(run(h2, undo(), undo()).battle).toEqual(h0.battle);
  });

  it('does nothing without steps', () => {
    const h = newHistory(start());
    expect(run(h, undo())).toBe(h);
  });

  it('brings back blueprints lost to a species change, a reset or a scan, in one step', () => {
    const edited = run(newHistory(start()), part(0, null), part(1, null, CRU));
    const slots = (edited.battle.attacker.blueprints.interceptor!.slots).map(() => null);
    const wipes: HistoryAction[] = [
      { type: 'setSpecies', side: 'attacker', species: 'orion' },
      { type: 'reset' },
      { type: 'resetBlueprint', ref: INT },
      { type: 'setSlots', ref: INT, slots },
    ];
    for (const a of wipes) {
      const h = run(edited, a);
      expect(h.past).toHaveLength(edited.past.length + 1);
      expect(run(h, undo()).battle).toEqual(edited.battle);
    }
  });

  it('replaces the whole battle as one step', () => {
    const h0 = newHistory(start()), other = reduce(defaultBattle(), { type: 'setSpecies', side: 'attacker', species: 'mechanema' });
    const h = run(h0, { type: 'replace', battle: other });
    expect(h.battle).toBe(other);
    expect(run(h, undo()).battle).toEqual(h0.battle);
  });

  it('adds no step for an action that changes nothing', () => {
    const h = newHistory(start());
    const slots = h.battle.attacker.blueprints.interceptor!.slots;
    expect(run(h, part(0, slots[0]), count(2), { type: 'setSpecies', side: 'attacker', species: 'terran' }, { type: 'resetBlueprint', ref: INT })).toBe(h);
    expect(run(h, { type: 'setExpansion', id: 'rift', on: h.battle.expansions.rift })).toBe(h);
    const fresh = newHistory(defaultBattle());
    expect(run(fresh, { type: 'reset' })).toBe(fresh);
  });

  it('ignores the order of neutral groups', () => {
    const groups = [{ neutralId: 'ancient', count: 2 }, { neutralId: 'guardian', count: 1 }];
    const h = newHistory({ ...start(), defender: { kind: 'neutral', groups } });
    const anc: GroupRef = { side: 'defender', key: 'ancient' };
    expect(run(h, count(2, anc))).toBe(h);
    expect(run(h, count(3, anc), count(2, anc)).past).toHaveLength(0);
  });

  it('joins consecutive count changes to the same group', () => {
    const h0 = newHistory(start());
    const h = run(h0, count(3), count(4), count(5));
    expect(h.past).toHaveLength(1);
    expect(run(h, undo()).battle).toEqual(h0.battle);
    expect(run(h, count(2, CRU), count(6)).past).toHaveLength(3);
    expect(run(h, part(0, null), count(6)).past).toHaveLength(3);
    // Back where it began: no step.
    expect(run(h, count(2)).past).toHaveLength(0);
  });

  it('takes back a run of reroll changes at once, for one fleet at a time', () => {
    const rerolls = (side: SideId, value: number): HistoryAction => ({ type: 'setSideOption', side, option: 'rerolls', value });
    const h0 = newHistory({ ...start(), attacker: playerSide('lyra', { interceptor: 2 }), defender: playerSide('lyra', { interceptor: 2 }) });
    const h = run(h0, rerolls('attacker', 1), rerolls('attacker', 2), rerolls('defender', 1));
    expect(h.past).toHaveLength(2);
    expect(run(h, undo()).battle.attacker.rerolls).toBe(2);
    expect(run(h, undo(), undo()).battle).toEqual(h0.battle);
    expect(run(h0, rerolls('attacker', 1), rerolls('attacker', 0)).past).toHaveLength(0);
  });

  it('removes emptied groups without a step, and brings them back', () => {
    const h0 = newHistory(start());
    const h = run(h0, count(0, CRU), { type: 'prune' });
    expect(countOf(h.battle, CRU)).toBeUndefined();
    expect(h.past).toHaveLength(1);
    expect(run(h, undo(INT)).battle).toEqual(h0.battle);
  });

  it('keeps a group at 0 ships only if its blueprint will be open', () => {
    const emptied = run(newHistory(start()), count(0, CRU));
    const other: HistoryAction = { type: 'setSideOption', side: 'attacker', option: 'antimatterSplitter', value: true };
    expect(countOf(run(emptied, other, undo(CRU)).battle, CRU)).toBe(0);
    expect(countOf(run(emptied, other, undo(INT)).battle, CRU)).toBeUndefined();
    // Undo opens the group that the step changed, whichever was open.
    expect(countOf(run(emptied, part(0, null, CRU), undo(INT)).battle, CRU)).toBe(0);
  });

  it('remembers which group a step changed', () => {
    const h = run(newHistory(start()), part(0, null, CRU));
    expect(lastStep(h)?.ref).toEqual(CRU);
    expect(lastStep(run(h, { type: 'reset' }))?.ref).toBeNull();
  });

  it('never numbers two steps alike', () => {
    const h = run(newHistory(start()), part(0, null), part(2, null));
    expect(lastStep(run(h, undo(), part(3, null)))!.n).toBeGreaterThan(lastStep(h)!.n);
  });

  it('keeps a limited number of steps', () => {
    let h = newHistory(start());
    for (let i = 0; i < MAX_STEPS + 5; i++) h = run(h, { type: 'setExpansion', id: 'rift', on: !h.battle.expansions.rift });
    expect(h.past).toHaveLength(MAX_STEPS);
    expect(lastStep(h)!.n).toBe(MAX_STEPS + 5);
  });
});

describe('redo', () => {
  it('makes undone changes again, in the order they were made', () => {
    const h0 = newHistory(start());
    const h1 = run(h0, part(0, null)), h2 = run(h1, part(2, null, CRU));
    const back = run(h2, undo(), undo());
    expect(nextStep(back)?.ref).toEqual(INT);
    expect(run(back, redo()).battle).toEqual(h1.battle);
    expect(run(back, redo(), redo()).battle).toEqual(h2.battle);
    expect(run(back, redo(), redo(), undo(), undo()).battle).toEqual(h0.battle);
  });

  it('does nothing when nothing was undone', () => {
    const h = run(newHistory(start()), part(0, null));
    expect(run(h, redo())).toBe(h);
  });

  it('is cleared by a new change, but not by one that changes nothing', () => {
    const h = run(newHistory(start()), count(3), part(0, null), undo());
    expect(run(h, count(3)).undone).toHaveLength(1);
    expect(run(h, { type: 'prune' }).undone).toHaveLength(1);
    expect(run(h, part(2, null)).undone).toHaveLength(0);
    // Joining the step before, or cancelling it out, is a change too.
    expect(run(h, count(4)).undone).toHaveLength(0);
    expect(run(h, count(2)).undone).toHaveLength(0);
  });

  it('keeps a group at 0 ships only if its blueprint will be open', () => {
    const h = run(newHistory(start()), count(0, CRU), undo());
    expect(countOf(run(h, redo(INT)).battle, CRU)).toBe(0);
    const later = run(newHistory(start()), count(0, CRU), { type: 'setSideOption', side: 'attacker', option: 'antimatterSplitter', value: true }, undo(CRU));
    expect(countOf(run(later, redo(CRU)).battle, CRU)).toBe(0);
    expect(countOf(run(later, redo(INT)).battle, CRU)).toBeUndefined();
  });

  it('numbers a step made again as a new one', () => {
    const h = run(newHistory(start()), part(0, null), part(2, null));
    expect(lastStep(run(h, undo(), redo()))!.n).toBeGreaterThan(lastStep(h)!.n);
  });
});
