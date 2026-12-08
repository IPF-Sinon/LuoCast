/**
 * Copy the react-docx runtime assets the renderer serves.
 *
 * Same reason as the presentation parser: the Word engine ships its WebAssembly parser
 * prebuilt and would otherwise fetch it relative to the module, which under the tauri://
 * origin is a route the shell does not serve. The app must open a document on a machine
 * with no network, so the binary is copied beside the bundle and pointed at explicitly.
 */
import { cpSync, existsSync, mkdirSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'

const require = createRequire(import.meta.url)
const pkgRoot = dirname(require.resolve('@extend-ai/react-docx/package.json'))
const distDir = join(pkgRoot, 'dist')
const target = join(process.cwd(), 'src', 'renderer', 'public', 'assets', 'docx')

if (!existsSync(distDir)) {
  console.error('[copy-docx-assets] missing package dist: ' + distDir)
  process.exit(1)
}

mkdirSync(target, { recursive: true })

const wasmName = 'docx_wasm_bg.wasm'
const wasmFrom = join(distDir, wasmName)
if (!existsSync(wasmFrom)) {
  // A hard failure: without the parser every Word document fails to open, and a build
  // that ships in that state is worse than one that stops here.
  console.error('[copy-docx-assets] missing wasm: ' + wasmFrom)
  process.exit(1)
}
cpSync(wasmFrom, join(target, wasmName))
const bytes = statSync(wasmFrom).size
console.log('[copy-docx-assets] wasm copied (' + Math.round(bytes / 1024 / 1024) + ' MB)')

/** The licence for the fonts the Word engine redistributes. */
const licence = 'Office-Font-Licenses.txt'
if (existsSync(join(distDir, licence))) {
  cpSync(join(distDir, licence), join(target, licence))
  console.log('[copy-docx-assets] font licences copied')
}
