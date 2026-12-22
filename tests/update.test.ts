import { describe, expect, it } from 'vitest';
import { isNewer } from '../src/ui/update';

const page = (js: string, css: string) =>
  `<html><head><script type="module" crossorigin src="/assets/index-${js}.js"></script><link rel="stylesheet" crossorigin href="/assets/index-${css}.css"></head></html>`;

describe('noticing an update', () => {
  it('sees new code or new styles', () => {
    expect(isNewer(page('a1', 'b1'), page('a2', 'b1'))).toBe(true);
    expect(isNewer(page('a1', 'b1'), page('a1', 'b2'))).toBe(true);
  });
  it('ignores the same build, however the page is written out', () => {
    expect(isNewer(page('a1', 'b1'), page('a1', 'b1'))).toBe(false);
    expect(isNewer(page('a1', 'b1').replace('crossorigin', 'crossorigin=""'), page('a1', 'b1'))).toBe(false);
  });
  it('ignores pages that are not the app', () => {
    expect(isNewer(page('a1', 'b1'), '<html><h1>502 Bad Gateway</h1></html>')).toBe(false);
    expect(isNewer(page('a1', 'b1'), '')).toBe(false);
  });
});
