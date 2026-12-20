import { describe, expect, it } from 'vitest';
import { categoryProbabilities, compositions } from '../src/combat/dice';

describe('dice categories', () => {
  it('ion cannon vs shield 0 hits on 6 only', () => {
    expect(categoryProbabilities(0, [0])[1]).toBeCloseTo(1 / 6, 15);
  });
  it('+2 computers vs shield 0 hits on 4-6', () => {
    expect(categoryProbabilities(2, [0])[1]).toBeCloseTo(3 / 6, 15);
  });
  it('+2 computers vs shield 2 hits on 6 only', () => {
    expect(categoryProbabilities(2, [2])[1]).toBeCloseTo(1 / 6, 15);
  });
  it('a 1 always misses even with huge computers', () => {
    expect(categoryProbabilities(10, [0])[0]).toBeCloseTo(1 / 6, 15);
  });
  it('a 6 always hits even through huge shields', () => {
    expect(categoryProbabilities(0, [9])[1]).toBeCloseTo(1 / 6, 15);
  });
  it('splits faces between shield thresholds', () => {
    // computer 1, shields 0 and 2: faces 5,6 beat 0 (5+1=6); 6 beats 2 (7-2=5? no -> only 6 auto)
    const p = categoryProbabilities(1, [0, 2]);
    expect(p[0]).toBeCloseTo(4 / 6, 15); // 1-4 miss everything
    expect(p[1]).toBeCloseTo(1 / 6, 15); // 5 hits shield 0 only
    expect(p[2]).toBeCloseTo(1 / 6, 15); // 6 hits everything
  });
  it('multinomial probabilities sum to 1', () => {
    const outs = compositions(5, [0.5, 1 / 3, 1 / 6]);
    expect(outs.length).toBe(21);
    expect(outs.reduce((a, o) => a + o.p, 0)).toBeCloseTo(1, 14);
  });
});
