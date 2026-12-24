// The security headers in nginx.conf. The browser tests run with them.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const read = (name: string) => readFileSync(new URL(`../${name}`, import.meta.url), 'utf8');

it('the content security policy allows the scripts written out in index.html, and no others', () => {
  const scripts = [...read('index.html').matchAll(/<script>([\s\S]*?)<\/script>/g)].map(([, code]) => `'sha256-${createHash('sha256').update(code).digest('base64')}'`);
  const policy = /add_header Content-Security-Policy "([^"]*)"/.exec(read('nginx.conf'))![1];
  expect(scripts.length).toBeGreaterThan(0);
  expect(policy.match(/'sha256-[^']*'/g)).toEqual(scripts);
});
