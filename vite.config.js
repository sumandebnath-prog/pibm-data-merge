import { defineConfig } from 'vite'

export default defineConfig({
  resolve: { preserveSymlinks: true },
  worker: { format: 'es' },
  build: { assetsInlineLimit: 0 },
})
