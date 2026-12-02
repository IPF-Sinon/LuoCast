/**
 * Copy the react-pptx runtime assets the renderer serves.
 *
 * The package ships its WebAssembly parser prebuilt and loads its font subsets through
 * dynamic import('./<name>-data-<hash>.js'). Both have to sit next to the built bundle:
 * the app is expected to work with no network at all, so nothing here may be fetched
 * from a CDN at runtime.
 *
 * The wasm is the important one. 10 MB of parser cannot be inlined into the JS bundle,
 * and Emscripten's default is to fetch it relative to the module — which resolves under
 * the tauri:// origin, where a bare relative path lands on a route the shell does not
 * serve. Copying it to assets/pptx/ and pointing setWasmSource at that exact URL (done
 * in src/renderer/src/main.tsx) is what makes it load at all.
 *
 * The font chunks are NOT copied, and this is deliberate.
 *
 * Vite already bundles them. The package reaches each subset through a literal
 * dynamic import in its own module graph — load: () => import('./arimo-data-XXXX.js') —
 * so the bundler emits them into assets/ with its own content hash and rewrites the
 * reference. Copying them into public/ as well therefore produced a second, identical
 * set that nothing ever requested: 5.6 MB of dead weight in every installer, and the
 * shipped bundle references only the hashed copies.
 *
 * Do not "restore" this. If a future release stops emitting the chunks — check
 * out/renderer/assets/*-data-*.js after a build — then they will need copying again,
 * and the build will show it as missing fonts rather than as a silent regression.
 */

import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'

const require = createRequire(import.meta.url)
const pkgRoot = dirname(require.resolve('@extend-ai/react-pptx/package.json'))
const distDir = join(pkgRoot, 'dist')

/**
 * Where the assets land, relative to the project root.
 *
 * This is the Vite publicDir, not out/renderer: the build empties outDir
 * (emptyOutDir: true), so anything written straight into out/renderer before vite build
 * would be deleted moments later. Public files are copied in by Vite after the sweep,
 * which is the same route the pdf.js worker already takes.
 */
const target = join(process.cwd(), 'src', 'renderer', 'public', 'assets', 'pptx')

if (!existsSync(distDir)) {
  console.error('[copy-pptx-assets] missing package dist: ' + distDir)
  process.exit(1)
}

mkdirSync(target, { recursive: true })

/** The WebAssembly parser. */
const wasmName = 'pptx_wasm_bg.wasm'
const wasmFrom = join(distDir, wasmName)
if (!existsSync(wasmFrom)) {
  // A hard failure, not a warning: without this file the deck parser cannot start at
  // all, and the app would build and ship in a state where every presentation fails to
  // open. Better to break the build here.
  console.error('[copy-pptx-assets] missing wasm: ' + wasmFrom)
  process.exit(1)
}
cpSync(wasmFrom, join(target, wasmName))
const wasmBytes = statSync(wasmFrom).size
console.log('[copy-pptx-assets] wasm copied (' + Math.round(wasmBytes / 1024 / 1024) + ' MB)')

/**
 * Remove any font chunks a previous build left behind.
 *
 * The public dir is not emptied by the build, so a checkout that ran the old script
 * still holds the copies. Without this they would keep shipping until someone deleted
 * them by hand, which is exactly the kind of leftover that outlives its reason.
 */
let removed = 0
for (const name of readdirSync(target)) {
  if (!name.endsWith('.js')) continue
  if (!name.includes('-data-')) continue
  rmSync(join(target, name), { force: true })
  removed += 1
}
if (removed > 0) {
  console.log('[copy-pptx-assets] removed ' + removed + ' stale font chunks from public/')
}
console.log('[copy-pptx-assets] font chunks skipped: Vite bundles them into assets/')

/**
 * The licence file for the bundled Office fonts.
 *
 * Arimo, Carlito, Cousine, Tinos and the Intel One fonts are redistributed inside this
 * package, and shipping them without their licence is a licensing problem rather than a
 * tidiness one.
 */
const licenceName = 'Office-Font-Licenses.txt'
if (existsSync(join(distDir, licenceName))) {
  cpSync(join(distDir, licenceName), join(target, licenceName))
  console.log('[copy-pptx-assets] font licences copied')
}