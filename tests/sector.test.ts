import { expect, it } from 'vitest';
import { sectorTile } from '../src/scene/tile';
import { pct } from '../src/ui/pct';

it.each([
  [320, 290, 5],
  [390, 456, 5],
  [460, 700, 5],
  [1280, 432, 415],
])('the sector hex stays between the header and the panel, inside the column (%i×%i)', (W, H, side) => {
  const { project } = sectorTile({ W, H, top: 94, bottom: 14, side });
  for (let i = 0; i < 6; i++) {
    const [x, y] = project(Math.cos((i * Math.PI) / 3), Math.sin((i * Math.PI) / 3));
    expect(x).toBeGreaterThanOrEqual(side - 1e-6);
    expect(x).toBeLessThanOrEqual(W - side + 1e-6);
    expect(y).toBeGreaterThanOrEqual(94 - 1e-6);
    expect(y).toBeLessThanOrEqual(H - 14 + 1e-6);
  }
});

it('shows odds a hair below zero as zero', () => {
  expect(pct(-1e-17)).toBe('0%');
  expect(pct(1 - 1e-15)).toBe('100%');
  expect(pct(0.00001)).toBe('0.00%');
  expect(pct(0.99999)).toBe('100.00%');
});
