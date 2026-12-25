import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { sallamAdapter } from '../scripts/sallam-adapter'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const appRoot = path.dirname(fileURLToPath(import.meta.url))

export default defineConfig({
  root: appRoot,
  base: './',
  publicDir: path.join(appRoot, 'public'),
  plugins: [react(), sallamAdapter()],
  resolve: {
    alias: {
      '@': path.join(appRoot, 'src'),
    },
  },
  build: {
    outDir: path.join(appRoot, 'dist'),
    emptyOutDir: true,
    rollupOptions: {
      input: {
        index: path.join(appRoot, 'index.mobile.html'),
      },
    },
  },
})
