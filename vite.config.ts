import react from '@vitejs/plugin-react'
import { configDefaults } from 'vitest/config'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  test: {
    // resources/reference holds third-party projects kept for reading only.
    exclude: [...configDefaults.exclude, 'resources/**'],
  },
})
