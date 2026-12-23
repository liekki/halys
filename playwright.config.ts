// Browser tests of the built app. Run `npm run build` first, or use `npm run test:browser`.
import { defineConfig, devices } from '@playwright/test';

const PORT = 4319;

export default defineConfig({
  testDir: 'browser',
  testMatch: '*.browser.ts', // not a name Vitest picks up
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  timeout: 30_000,
  expect: { timeout: 15_000 },
  reporter: 'list',
  use: {
    ...devices['Pixel 7'],
    baseURL: `http://localhost:${PORT}`,
    // It would answer the requests that tests make fail. The offline test allows it.
    serviceWorkers: 'block',
    trace: 'retain-on-failure',
    // No WebGL: drawn in software, as in CI, the scene takes many seconds. The fleets are a list instead.
    launchOptions: { args: ['--disable-3d-apis'] },
  },
  webServer: {
    command: `npm run preview -- --port ${PORT} --strictPort`,
    port: PORT,
  },
});
