import { describe, expect, it } from 'vitest';
import { TEMPLATES } from '../src/data/blueprints';
import { layoutFor } from '../src/data/boardLayout';
import { apply, boardOf, boardProjector, convex, cornersOf, focal, homography, tiltOf, upFromAngles, upFromTilt } from '../src/scan/geometry';

describe('scan geometry', () => {
  const view = { w: 390, h: 844 }, box = { x: 16, y: 120, w: 358, h: 600 };

  it('has a place for exactly the slots of every blueprint', () => {
    for (const t of TEMPLATES) {
      const b = boardOf(layoutFor(t));
      expect(b.slots.map((s) => s.slot).sort((x, y) => x - y)).toEqual(t.slots.map((_, i) => i));
      expect(Math.min(...b.slots.map((s) => s.x))).toBe(0);
      expect(Math.min(...b.slots.map((s) => s.y))).toBe(0);
    }
  });

  it('draws every outline inside its box, narrowing away from you, and can undo the view', () => {
    for (const t of TEMPLATES) for (const tilt of [0, 30, 45, 70]) {
      const b = boardOf(layoutFor(t)), p = boardProjector(b, upFromTilt(tilt), focal(844, 67), view, box), q = cornersOf(b).map(p);
      for (const [x, y] of q) {
        expect(x).toBeGreaterThan(box.x - 1);
        expect(x).toBeLessThan(box.x + box.w + 1);
        expect(y).toBeGreaterThan(box.y - 1);
        expect(y).toBeLessThan(box.y + box.h + 1);
      }
      const far = q[1][0] - q[0][0], near = q[2][0] - q[3][0];
      if (tilt) expect(far).toBeLessThan(near);
      else expect(far).toBeCloseTo(near);
      expect(convex(q)).toBe(true);
      const [x, y] = apply(homography(q, cornersOf(b))!, p([1.3, 0.7]));
      expect(x).toBeCloseTo(1.3);
      expect(y).toBeCloseTo(0.7);
    }
  });

  it('reads the same tilt whichever way the phone is held', () => {
    expect(tiltOf(upFromAngles(35, 0))).toBeCloseTo(35);
    for (const [beta, gamma, angle] of [[35, 0, 0], [0, -35, 90], [-35, 0, 180], [0, 35, 270]])
      upFromAngles(beta, gamma, angle).forEach((v, i) => expect(v).toBeCloseTo(upFromTilt(35)[i]));
  });

  it('rejects corners dragged across each other', () => {
    expect(convex([[0, 0], [1, 0], [1, 1], [0, 1]])).toBe(true);
    expect(convex([[1, 0], [0, 0], [1, 1], [0, 1]])).toBe(false);
  });
});
