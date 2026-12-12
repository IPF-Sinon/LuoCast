// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { readCode } from '../helpers/source'

/**
 * The retired engine, and what replaced its failure path.
 *
 * react-pptx used to sit beside the native renderer behind a settings switch, with the
 * native engine as the fallback when it failed. Both are gone: one engine, and a failure
 * has to say something the user can act on rather than fall back or go blank.
 */
const root = resolve(__dirname, '../..')

describe('1. the retired engine is really gone', () => {
  const deleted = [
    'src/renderer/src/lib/pptx/parser.ts',
    'src/renderer/src/lib/pptx/fill.ts',
    'src/renderer/src/lib/pptx/text.ts',
    'src/renderer/src/lib/pptx/text-style.ts',
    'src/renderer/src/lib/pptx/theme.ts',
    'src/renderer/src/lib/pptx/placeholder.ts',
    'src/renderer/src/components/PptxElement.tsx'
  ]

  for (const path of deleted) {
    it('deleted ' + path.split('/').pop(), () => {
      expect(existsSync(resolve(root, path))).toBe(false)
    })
  }

  it('leaves nothing importing them', () => {
    const names = ['parser', 'fill', 'text', 'text-style', 'theme', 'placeholder']
    for (const file of ['deck.ts', 'rpv-overlay.ts', 'highlight-scan.ts', 'colour.ts', 'types.ts']) {
      const code = readCode('src/renderer/src/lib/pptx/' + file)
      for (const name of names) {
        expect(code).not.toContain("from './" + name + "'")
      }
      expect(code).not.toContain('components/PptxElement')
    }
  })

  it('keeps the modules the animation engine still needs', () => {
    const kept = ['animations', 'motion-path', 'transition', 'xml', 'rels', 'types', 'deck', 'rpv-overlay', 'highlight-scan', 'colour']
    for (const file of kept) {
      expect(existsSync(resolve(root, 'src/renderer/src/lib/pptx/' + file + '.ts'))).toBe(true)
    }
  })
})

describe('2. the engine setting is gone from both sides', () => {
  it('is gone from the shared types', () => {
    const code = readCode('src/shared/types.ts')
    expect(code).not.toContain('PptxEngine')
    expect(code).not.toContain('pptxEngine')
  })

  it('is gone from the settings sheet', () => {
    const code = readCode('src/renderer/src/components/Sheets.tsx')
    expect(code).not.toContain('pptxEngine')
    expect(code).not.toContain('pptx-engine')
  })

  it('is gone from the Rust settings', () => {
    for (const file of ['src-tauri/src/types.rs', 'src-tauri/src/settings.rs']) {
      const code = readCode(file)
      expect(code).not.toContain('PptxEngine')
      expect(code).not.toContain('pptx_engine')
      expect(code).not.toContain('pptxEngine')
    }
  })

  it('leaves every settings row reachable', () => {
    // The row that carried the engine select had to keep its data-section when the
    // select was removed; a bare sheet-row is invisible under every section.
    const code = readCode('src/renderer/src/components/Sheets.tsx')
    expect(code).not.toMatch(/className="sheet-row">/)
  })
})

describe('3. a parse failure says something the user can act on', () => {
  /**
   * This is the only failure exit now. Falling back is impossible and a blank stage
   * reads as a bug, so the message has to name a next step.
   */
  const code = readCode('src/renderer/src/lib/pptx/deck.ts')

  it('never falls back to a second engine', () => {
    expect(code).not.toContain('loadDeckForSettings')
    expect(code).not.toContain('loadNativeDeck')
  })

  it('turns an unreadable archive into a message', () => {
    expect(code).toMatch(/无法读取该演示文稿的文件数据/)
  })

  it('turns a parse failure into an actionable message', () => {
    // Naming PowerPoint's Save As is the step that actually fixes most broken decks.
    expect(code).toMatch(/无法解析/)
    expect(code).toMatch(/另存为/)
  })

  it('reports the underlying reason alongside the advice', () => {
    // A user who forwards the screenshot to support should not have to reproduce it.
    expect(code).toMatch(/技术细节/)
  })

  it('marks a parse failure separately from a read failure', () => {
    expect(code).toMatch(/parseFailed/)
  })

  it('shows the error instead of an empty stage', () => {
    const preview = readCode('src/renderer/src/pages/Preview.tsx')
    expect(preview).toMatch(/status: 'error'/)
    expect(preview).toMatch(/loaded\.error/)
  })
})

describe('4. the raw deck is fetched safely', () => {
  const originalFetch = globalThis.fetch

  beforeEach(() => {
    vi.resetModules()
  })

  afterEach(() => {
    globalThis.fetch = originalFetch
  })

  it('builds the raw deck URL through the host, not a hard-coded scheme', () => {
    // Resolved through the platform seam so a host that is not the Tauri shell (the browser
    // acceptance build) serves its own origin. A hard-coded deck.localhost URL can only work
    // under the shell that registers that protocol.
    const source = readCode('src/renderer/src/lib/pptx/deck.ts')
    // A dedicated route: the deck's PDF and its original archive are different resources,
    // and reusing the PDF URL handed a PDF to a ZIP parser.
    expect(source).toMatch(/rawDeckUrl[\s\S]{0,200}platform\(\)\.rawDeckUrl\(deckId\)/)
    expect(source).not.toMatch(/platform\(\)\.deckUrl\(deckId\)/)
    expect(source).not.toMatch(/deck\.localhost/)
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
    expect(Array.from(bytes!)).toEqual([1, 2, 3])
  })
})

describe('4b. a large archive reports how much has arrived', () => {
  const originalFetch = globalThis.fetch

  beforeEach(() => {
    vi.resetModules()
  })

  afterEach(() => {
    globalThis.fetch = originalFetch
  })

  /**
   * A host that answers Range requests the way protocol.rs does.
   *
   * The first request asks for bytes=0- and gets a 206 covering what it asked for; each
   * later request gets its own window. This is the shape the reader relies on, because a
   * WebView2 custom-protocol response does not reliably expose a ReadableStream.
   */
  function rangeHost(bytes: Uint8Array): { fetch: typeof fetch; requests: string[] } {
    const requests: string[] = []
    const impl = (async (_url: string, init?: RequestInit) => {
      const header = new Headers(init?.headers).get('range') ?? ''
      requests.push(header)
      const match = /^bytes=(\d+)-(\d*)$/.exec(header)
      if (!match) return new Response(bytes, { status: 200 })
      const start = Number(match[1])
      const end = match[2] === '' ? bytes.byteLength - 1 : Math.min(Number(match[2]), bytes.byteLength - 1)
      const slice = bytes.slice(start, end + 1)
      return new Response(slice, {
        status: 206,
        headers: {
          'content-range': 'bytes ' + start + '-' + end + '/' + bytes.byteLength,
          'content-length': String(slice.byteLength)
        }
      })
    }) as unknown as typeof fetch
    return { fetch: impl, requests }
  }

  it('reports a real fraction as the chunks arrive', async () => {
    const bytes = new Uint8Array(20 * 1024 * 1024)
    for (let i = 0; i < bytes.length; i += 1) bytes[i] = i % 251
    const host = rangeHost(bytes)
    globalThis.fetch = host.fetch
    const mod = await import('../../src/renderer/src/lib/pptx/deck')
    const seen: Array<{ received: number; total: number }> = []
    const result = await mod.readRawDeck('abc', (progress) => seen.push(progress))

    expect(result?.byteLength).toBe(bytes.byteLength)
    // The bytes are assembled in order, not just counted.
    expect(result?.[0]).toBe(bytes[0])
    expect(result?.[bytes.length - 1]).toBe(bytes[bytes.length - 1])
    expect(seen[0]).toEqual({ received: 8 * 1024 * 1024, total: bytes.byteLength })
    expect(seen.at(-1)).toEqual({ received: bytes.byteLength, total: bytes.byteLength })
    // Progress is monotonic, so a bar never jumps backwards.
    for (let i = 1; i < seen.length; i += 1) expect(seen[i].received).toBeGreaterThan(seen[i - 1].received)
    expect(seen.length).toBeGreaterThan(1)
  })

  it('reports one figure when the host ignores Range and answers 200', async () => {
    globalThis.fetch = vi.fn(async () =>
      new Response(new Uint8Array([7, 8]), { status: 200 })
    ) as unknown as typeof fetch
    const mod = await import('../../src/renderer/src/lib/pptx/deck')
    const seen: Array<{ received: number; total: number }> = []
    const bytes = await mod.readRawDeck('abc', (progress) => seen.push(progress))
    expect(Array.from(bytes!)).toEqual([7, 8])
    expect(seen).toEqual([{ received: 2, total: 2 }])
  })

  it('reads without any progress reporting when the caller passes none', async () => {
    globalThis.fetch = vi.fn(async () =>
      new Response(new Uint8Array([1, 2, 3]), { status: 200 })
    ) as unknown as typeof fetch
    const mod = await import('../../src/renderer/src/lib/pptx/deck')
    const bytes = await mod.readRawDeck('abc', null)
    expect(Array.from(bytes!)).toEqual([1, 2, 3])
  })

  it('refuses a short read rather than handing on a truncated archive', async () => {
    const bytes = new Uint8Array(20 * 1024 * 1024)
    let calls = 0
    globalThis.fetch = (async (_url: string, init?: RequestInit) => {
      calls += 1
      const header = new Headers(init?.headers).get('range') ?? ''
      if (calls === 1) {
        return new Response(bytes.slice(0, 8 * 1024 * 1024), {
          status: 206,
          headers: { 'content-range': 'bytes 0-8388607/' + bytes.byteLength }
        })
      }
      // Every later window fails, so the archive never completes.
      void header
      return new Response(null, { status: 500 })
    }) as unknown as typeof fetch
    const mod = await import('../../src/renderer/src/lib/pptx/deck')
    expect(await mod.readRawDeck('abc', () => undefined)).toBeNull()
  })
})

describe('5. every call site uses the one engine', () => {
  const sites = [
    'src/renderer/src/pages/Playback.tsx',
    'src/renderer/src/pages/Preview.tsx',
    'src/renderer/src/components/PptxTransition.tsx',
    'src/renderer/src/components/SingleColumnView.tsx',
    'src/renderer/src/components/ThumbRail.tsx',
    'src/renderer/src/components/InlineReader.tsx'
  ]

  for (const path of sites) {
    it(path.split('/').pop() + ' passes the parsed deck through', () => {
      const code = readCode(path)
      expect(code).toMatch(/presentation=\{/)
      // The engine prop existed only to choose between two renderers. data-engine is a
      // different thing: a diagnostic attribute the playback page puts on its root.
      expect(code).not.toMatch(/[^-]engine=\{/)
    })
  }

  it('PptxSlideView has no engine branch left', () => {
    const code = readCode('src/renderer/src/components/PptxSlideView.tsx')
    expect(code).not.toContain('engine ===')
    expect(code).not.toMatch(/engine\?:/)
    expect(code).not.toContain('PptxElement')
  })
})