import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

// Luminary's engine imports itself as 'src/...'; map that to the reference clone.
const luminarySrc = fileURLToPath(new URL('../resources/reference/luminary/src/', import.meta.url));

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
