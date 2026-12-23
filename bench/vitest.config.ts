import { fileURLToPath } from 'node:url';
import process from 'node:process';
import { defineConfig } from 'vitest/config';

// Luminary's engine imports itself as 'src/...'; map that to the reference clone.
// In a git worktree, HALYS_RESOURCES says where the resources folder is.
const resources = process.env.HALYS_RESOURCES ?? fileURLToPath(new URL('../resources', import.meta.url));
const luminarySrc = resources + '/reference/luminary/src/';

export default defineConfig({
  resolve: { alias: [{ find: /^src\//, replacement: luminarySrc }] },
  test: {
    root: fileURLToPath(new URL('..', import.meta.url)),
    include: ['bench/luminary-compare.ts'],
    sequence: { concurrent: false },
    fileParallelism: false,
    silent: false,
    testTimeout: 1_800_000,
  },
});
