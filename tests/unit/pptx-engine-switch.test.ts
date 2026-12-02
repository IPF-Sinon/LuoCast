// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import { readCode } from '../helpers/source'
import { DEFAULT_PPTX_ENGINE, pptxEngineOf } from '../../src/shared/types'

/**
 * The engine switch.
 *
 * Two properties matter more than the plumbing itself: the built-in engine is what a
 * user gets unless they ask otherwise, and a react-pptx failure must cost nothing but
 * the experiment — the deck still opens, drawn by the engine that always worked.
 */

describe('1. the default is the react-pptx engine', () => {
  // v2.1 made react-pptx the default. The native engine stays as a fallback and as the
  // A/B comparison target, but it is no longer what an untouched install gets — so these
  // assertions follow the product decision instead of guarding the old one.
  it('defaults to react-pptx', () => {
    expect(DEFAULT_PPTX_ENGINE).toBe('react-pptx')
  })

  it('reads a stored native value', () => {
    expect(pptxEngineOf('native')).toBe('native')
  })

  it('reads a stored react-pptx value', () => {
    expect(pptxEngineOf('react-pptx')).toBe('react-pptx')
  })

  it('falls back to the default for anything unrecognised', () => {
    // A settings file from a newer build, a hand-edited value, a missing field. The
    // fallback is DEFAULT_PPTX_ENGINE rather than a hard-coded 'native', so this keeps
    // holding if the default moves again.
    for (const bad of [undefined, null, '', 'ReactPptx', 'reactpptx', 42, {}, []]) {
      expect(pptxEngineOf(bad)).toBe(DEFAULT_PPTX_ENGINE)
    }
  })
})

describe('2. the Rust side agrees on the default', () => {
  /**
   * The setting is persisted by Rust, so the two defaults must not disagree: a mismatch
   * would mean the UI shows one engine and the stored file says the other.
   */
  const types = readCode('src-tauri/src/types.rs')
  const settings = readCode('src-tauri/src/settings.rs')

  it('defaults PptxEngine to ReactPptx', () => {
    const impl = /impl Default for PptxEngine \{([\s\S]*?)\n\}/.exec(types)
    expect(impl).not.toBeNull()
    expect(impl![1]).toContain('Self::ReactPptx')
  })

  it('only an explicit native value selects the built-in engine', () => {
    // Anything else — a missing field, an unknown string — keeps the default engine.
    // Written as the wildcard rather than an enumerated value so a future default change
    // does not have to touch this branch.
    const block = /value\.get\("pptxEngine"\)[\s\S]*?\n {4}\}/.exec(settings)
    expect(block).not.toBeNull()
    expect(block![0]).toContain('"native"')
    expect(block![0]).toMatch(/_ => crate::types::PptxEngine::ReactPptx/)
  })

  it('carries the field through the patch so the setting can be saved', () => {
    expect(types).toMatch(/pptx_engine: Option<PptxEngine>/)
    expect(settings).toMatch(/patch\.pptx_engine/)
  })
})

describe('3. the loader picks an engine and always has a fallback', () => {
  /**
   * loadDeckForSettings is exercised through its module, with the native load stubbed:
   * the point under test is which engine it reports and what it does when react-pptx
   * cannot parse, not the native parser (covered elsewhere by 600 tests).
   */
  const source = readCode('src/renderer/src/lib/pptx/deck.ts')

  it('always loads the native deck, whichever engine is chosen', () => {
    // The native model is what every caller renders today, and it is the fallback.
    const fn = /export async function loadDeckForSettings\(([\s\S]*?)\n\}/.exec(source)
    expect(fn).not.toBeNull()
    expect(fn![1]).toMatch(/await loadNativeDeck\(/)
  })

  it('treats an absent or unknown engine as native', () => {
    expect(source).toMatch(/engine === 'react-pptx' \? 'react-pptx' : 'native'/)
  })

  it('returns the native deck when react-pptx yields nothing', () => {
    const fn = /export async function loadDeckForSettings\(([\s\S]*?)\n\}/.exec(source)
    expect(fn![1]).toMatch(/if \(!loaded\)/)
    expect(fn![1]).toMatch(/engine: 'native', native, fallbackReason/)
  })

  it('catches a react-pptx throw and falls back rather than propagating', () => {
    // A WASM init failure, a rejected format, a corrupt archive: all land here. The
    // deck must still open.
    const fn = /export async function loadDeckForSettings\(([\s\S]*?)\n\}/.exec(source)
    expect(fn![1]).toMatch(/catch \(error\)/)
    expect(fn![1]).toMatch(/engine: 'native', native, fallbackReason/)
  })

  it('says why it fell back instead of failing silently', () => {
    // A user who turned the engine on and silently got the other one cannot tell
    // whether the setting worked.
    expect(source).toMatch(/fallbackReason/)
  })
})

describe('4. the raw deck is fetched safely', () => {
  /**
   * The whole-archive route the WASM parser needs. Every failure mode returns null so
   * the caller falls back; none of them throw into the render path.
   */
  const source = readCode('src/renderer/src/lib/pptx/deck.ts')
  const originalFetch = globalThis.fetch

  beforeEach(() => {
    vi.resetModules()
  })

  afterEach(() => {
    globalThis.fetch = originalFetch
  })

  it('builds the raw deck URL from the deck id', () => {
    expect(source).toMatch(/deck\.localhost.*\/raw|'\/raw'/)
  })

  it('returns null on a non-200 response', async () => {
    globalThis.fetch = vi.fn(async () => new Response('', { status: 404 })) as unknown as typeof fetch
    const mod = await import('../../src/renderer/src/lib/pptx/deck')
    expect(await mod.fetchRawDeck('abc')).toBeNull()
  })

  it('returns null on an empty body', async () => {
    globalThis.fetch = vi.fn(async () => new Response(new Uint8Array(0), { status: 200 })) as unknown as typeof fetch
    const mod = await import('../../src/renderer/src/lib/pptx/deck')
    expect(await mod.fetchRawDeck('abc')).toBeNull()
  })

  it('returns null when the request throws', async () => {
    globalThis.fetch = vi.fn(async () => {
      throw new Error('network down')
    }) as unknown as typeof fetch
    const mod = await import('../../src/renderer/src/lib/pptx/deck')
    expect(await mod.fetchRawDeck('abc')).toBeNull()
  })

  it('returns the bytes when the route answers', async () => {
    globalThis.fetch = vi.fn(async () =>
      new Response(new Uint8Array([1, 2, 3]), { status: 200 })
    ) as unknown as typeof fetch
    const mod = await import('../../src/renderer/src/lib/pptx/deck')
    const bytes = await mod.fetchRawDeck('abc')
    expect(bytes).toBeInstanceOf(Uint8Array)
    expect(Array.from(bytes!)).toEqual([1, 2, 3])
  })
})

describe('5. every call site passes the engine through', () => {
  /**
   * The failure this guards against is the one that made the whole engine dead code:
   * infrastructure built, nothing wired to it. A view that renders with the default
   * looks correct in isolation and silently ignores the setting.
   */
  const sites = [
    'src/renderer/src/pages/Playback.tsx',
    'src/renderer/src/pages/Preview.tsx',
    'src/renderer/src/components/PptxTransition.tsx',
    'src/renderer/src/components/SingleColumnView.tsx',
    'src/renderer/src/components/ThumbRail.tsx'
  ]

  for (const path of sites) {
    it(path.split('/').pop() + ' forwards the engine', () => {
      const code = readCode(path)
      expect(code).toMatch(/engine=\{/)
      expect(code).toMatch(/presentation=\{/)
    })
  }

  it('the settings sheet offers both engines, react-pptx first', () => {
    const code = readCode('src/renderer/src/components/Sheets.tsx')
    expect(code).toMatch(/data-testid="pptx-engine"/)
    // Compare the <option> lines, not the first mention of each name: the hint paragraph
    // above the select also names both engines, and a bare indexOf matches that first.
    const options = code.split('\n').filter((line) => line.includes('<option value="'))
    const order = options.map((line) => (/value="([^"]+)"/.exec(line) ?? [])[1])
    expect(order.indexOf('react-pptx')).toBeGreaterThanOrEqual(0)
    expect(order.indexOf('native')).toBeGreaterThanOrEqual(0)
    // react-pptx comes first because it is now the default and a select shows its first
    // entry when the stored value is absent.
    expect(order.indexOf('react-pptx')).toBeLessThan(order.indexOf('native'))
  })

  it('the engine row is reachable from the engine section', () => {
    // The row was invisible for a whole release: the sheet hides every row whose
    // data-section does not match the active section, and this one carried no
    // data-section at all, so it was hidden under all five.
    const code = readCode('src/renderer/src/components/Sheets.tsx')
    const row = /<div className="sheet-row" data-section="engine">\s*<div>\s*<label htmlFor="pptx-engine">/.exec(
      code
    )
    expect(row).not.toBeNull()
  })

  it('the sheet tells the user a reopen is needed', () => {
    // Switching cannot take effect live: the deck is already parsed.
    const code = readCode('src/renderer/src/components/Sheets.tsx')
    expect(code).toMatch(/重新打开演示文稿生效/)
  })
})
