import { resolve } from 'node:path'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

/**
 * A second, verification-only build: the render harness.
 *
 * It bundles the same library, the same stylesheets and the same stage markup the app
 * ships, so a measurement taken in a real browser here is a measurement of what a user
 * sees. It is not part of the application bundle and is never packaged.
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
    outDir: resolve(__dirname, 'out/harness'),
    emptyOutDir: true,
    target: 'es2022',
    rollupOptions: {
      input: { harness: resolve(__dirname, 'browser/harness.html') }
    }
  }
})
