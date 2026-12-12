import { resolve } from 'node:path'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

/**
 * Verification-only build of the real application for a plain browser.
 *
 * Not part of the shipped bundle. It exists so a measurement and a screenshot come from the
 * application itself — its loader, its repair pass, its overlays — rather than from the
 * library in isolation, which is what an earlier harness did and why it could not see the
 * table identifier bug.
 */
export default defineConfig({
  root: resolve(__dirname, 'browser'),
  base: './',
  publicDir: resolve(__dirname, 'src/renderer/public'),
  resolve: {
    alias: {
      '@shared': resolve(__dirname, 'src/shared'),
      '@renderer': resolve(__dirname, 'src/renderer/src')
    }
  },
  plugins: [react()],
  build: {
    outDir: resolve(__dirname, 'out/app-harness'),
    emptyOutDir: true,
    target: 'es2022',
    rollupOptions: {
      input: { app: resolve(__dirname, 'browser/app.html') }
    }
  }
})
