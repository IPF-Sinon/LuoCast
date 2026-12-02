import { describe, expect, it } from 'vitest'
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'

/**
 * The offline assets the WASM deck parser needs.
 *
 * The parser is a 10 MB WebAssembly module loaded from a URL, plus font subsets loaded by
 * relative dynamic import. Both have to be real files inside the bundle: a classroom
 * machine has no network, so a parser that reached for a CDN would fail exactly where the
 * app is used.
 *
 * Asserted against the filesystem rather than a rendered page because the failure is a
 * missing file, and a missing file is what a build has to catch.
 */
const root = resolve(__dirname, '../..')
const require = createRequire(import.meta.url)
const pkgRoot = dirname(require.resolve('@extend-ai/react-pptx/package.json'))
const distDir = join(pkgRoot, 'dist')

/** Where scripts/copy-pptx-assets.mjs puts things. */
const publicPptx = join(root, 'src', 'renderer', 'public', 'assets', 'pptx')

describe('the pptx parser assets', () => {
  it('ships a prebuilt wasm module in the package', () => {
    // The premise of the copy script: the package bundles its own wasm, so no wasm-pack
    // or Rust toolchain is needed to build the renderer.
    const wasm = join(distDir, 'pptx_wasm_bg.wasm')
    expect(existsSync(wasm)).toBe(true)
  })

  // The copy destination is the Vite publicDir, which is gitignored: a fresh checkout has
  // no assets there until the build runs. Asserting on the directory as it stands made
  // these two tests pass locally and fail on CI, where nothing had copied yet — the same
  // shape of mistake as asserting on any other build output. So the script is run here
  // and the result inspected, which tests what the script does rather than whether someone
  // happened to run it first.
  const runCopy = (): void => {
    execFileSync(process.execPath, [join(root, 'scripts', 'copy-pptx-assets.mjs')], {
      cwd: root,
      stdio: 'pipe'
    })
  }

  it('copies that module into the renderer public dir', () => {
    runCopy()
    const copied = join(publicPptx, 'pptx_wasm_bg.wasm')
    expect(existsSync(copied)).toBe(true)
    // Same bytes, not merely a file with the right name: a truncated copy would load as
    // a valid module header and then fail to instantiate.
    const source = readFileSync(join(distDir, 'pptx_wasm_bg.wasm'))
    expect(readFileSync(copied).equals(source)).toBe(true)
  })

  /**
   * The font subsets are NOT copied, and this test exists to keep it that way.
   *
   * Vite already bundles them: the package reaches each one through a literal dynamic
   * import in its own module graph, so the bundler emits them into assets/ with its own
   * hash and rewrites the reference. Copying them into public/ as well shipped a second,
   * byte-different set that nothing ever requested — 5.6 MB in every installer.
   *
   * Verified against a real build: out/renderer/assets/*-data-*.js are present after
   * this change, and the only assets/pptx/ reference in the bundle is the wasm.
   */
  it('does not copy the font subsets, because vite already bundles them', () => {
    runCopy()
    const chunks = readdirSync(distDir).filter((n) => n.endsWith('.js') && n.includes('-data-'))
    // The premise: the package really does have chunks to bundle. If a release stops
    // shipping them this test should fail loudly rather than quietly pass on an empty list.
    expect(chunks.length).toBeGreaterThan(0)
    for (const name of chunks) {
      expect(existsSync(join(publicPptx, name))).toBe(false)
    }
  })

  it('removes font chunks a previous build left behind', () => {
    // The public dir is not emptied by the build, so an older checkout still holds the
    // copies. Without the sweep they would keep shipping until someone deleted them.
    const stale = join(publicPptx, 'arimo-data-STALE0000.js')
    writeFileSync(stale, 'stale')
    runCopy()
    expect(existsSync(stale)).toBe(false)
  })

  it('ships the font licence even though it no longer ships the fonts', () => {
    // The wasm parser still embeds nothing, but the package's licence file travels with
    // the redistribution, so dropping it alongside the fonts would be wrong.
    runCopy()
    expect(existsSync(join(publicPptx, 'Office-Font-Licenses.txt'))).toBe(true)
  })

  it('points the parser at a bundled URL rather than a CDN', () => {
    const main = readFileSync(join(root, 'src/renderer/src/main.tsx'), 'utf8')
    expect(main).toMatch(/setWasmSource\(/)
    // Relative to the page, so it resolves under whatever path the shell serves.
    expect(main).toMatch(/assets\/pptx\/pptx_wasm_bg\.wasm/)
    expect(main).not.toMatch(/https?:\/\/[^'"]*pptx_wasm/)
  })
})

describe('the build wiring', () => {
  it('runs the copy script before vite build', () => {
    // Order matters: vite empties outDir, so anything written straight into
    // out/renderer beforehand is deleted. The script writes into the public dir, which
    // vite copies in after the sweep.
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
    const build = String(pkg.scripts.build)
    expect(build).toContain('copy-pptx-assets.mjs')
    expect(build.indexOf('copy-pptx-assets.mjs')).toBeLessThan(build.indexOf('vite build'))
  })
})

describe('the content security policy', () => {
  /** The policy Tauri injects, which has to allow the wasm to compile. */
  const csp = (): string =>
    String(JSON.parse(readFileSync(join(root, 'src-tauri/tauri.conf.json'), 'utf8')).app.security.csp)

  it('allows wasm compilation', () => {
    // WebAssembly.instantiate is gated behind 'wasm-unsafe-eval' in a CSP that does not
    // also allow 'unsafe-eval'. Without it the parser fails to start with a bare
    // CompileError, which reads as a corrupt wasm file rather than a policy denial.
    const scriptSrc = csp()
      .split(';')
      .map((d) => d.trim())
      .find((d) => d.startsWith('script-src'))
    expect(scriptSrc).toBeDefined()
    expect(scriptSrc).toContain("'wasm-unsafe-eval'")
  })

  it('still allows the scripts the app needs', () => {
    // A narrower policy that dropped these would break the shell in a way that looks
    // nothing like a CSP problem.
    const policy = csp()
    expect(policy).toContain("'self'")
    expect(policy).toContain('http://home.localhost')
  })
})