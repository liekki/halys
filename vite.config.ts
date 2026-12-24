import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import react from '@vitejs/plugin-react'
import { configDefaults } from 'vitest/config'
import { defineConfig } from 'vite'

/** The headers nginx sends with every page, for `npm run preview` and the browser tests. */
const headers = Object.fromEntries(
  [...readFileSync(join(import.meta.dirname, 'nginx.conf'), 'utf8').matchAll(/^ *add_header (\S+) "([^"]*)" always;/gm)].map(([, name, value]) => [name, value]),
)

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  preview: { headers },
  test: {
    // resources/reference holds third-party projects kept for reading only.
    exclude: [...configDefaults.exclude, 'resources/**'],
  },
})
