import react from '@vitejs/plugin-react'
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineConfig, type Plugin } from 'vite'

/** Stamp a unique build id into dist/sw.js so installed apps detect every new version ("Update now"). */
function swBuildId(): Plugin {
  let outDir = 'dist'
  return {
    name: 'sixds-sw-build-id',
    apply: 'build',
    configResolved(c) { outDir = resolve(c.root, c.build.outDir) },
    closeBundle() {
      const f = resolve(outDir, 'sw.js')
      const id = new Date().toISOString().replace(/\D/g, '').slice(0, 14)
      writeFileSync(f, readFileSync(f, 'utf8').replace('__BUILD_ID__', id))
    },
  }
}

export default defineConfig({
  plugins: [react(), swBuildId()],
  // three.js (~550 kB) sits in its own chunk that is only fetched when a 3D view can actually run
  build: { chunkSizeWarningLimit: 600 },
  server: {
    port: 5173,
    proxy: {
      '/api': 'http://127.0.0.1:8000',
      '/ws': { target: 'ws://127.0.0.1:8000', ws: true },
    },
  },
})
