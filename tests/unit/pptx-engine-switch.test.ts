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

  it('builds the raw deck URL from the deck id', () => {
    expect(readCode('src/renderer/src/lib/pptx/deck.ts')).toMatch(/deck\.localhost.*\/raw/)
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

  /** A response whose body streams the given chunks, like deck:// does for a big file. */
  function streamingResponse(chunks: Uint8Array[], total: number): Response {
    let index = 0
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (index >= chunks.length) {
          controller.close()
          return
        }
        controller.enqueue(chunks[index])
        index += 1
      }
    })
    return new Response(stream, { status: 200, headers: { 'content-length': String(total) } })
  }

  it('reports each chunk as it arrives, with the declared total', async () => {
    // A 277 MB deck takes long enough that a still bar reads as a hang; the reader has
    // to be able to show a real fraction.
    globalThis.fetch = vi.fn(async () =>
      streamingResponse([new Uint8Array([1, 2]), new Uint8Array([3]), new Uint8Array([4, 5])], 5)
    ) as unknown as typeof fetch
    const mod = await import('../../src/renderer/src/lib/pptx/deck')
    const seen: Array<{ received: number; total: number }> = []
    const bytes = await mod.readRawDeck('abc', (progress) => seen.push(progress))
    expect(Array.from(bytes!)).toEqual([1, 2, 3, 4, 5])
    expect(seen).toEqual([
      { received: 2, total: 5 },
      { received: 3, total: 5 },
      { received: 5, total: 5 }
    ])
  })

  it('still returns the bytes when the host exposes no stream', async () => {
    globalThis.fetch = vi.fn(async () =>
      new Response(new Uint8Array([7, 8]), { status: 200 })
    ) as unknown as typeof fetch
    const mod = await import('../../src/renderer/src/lib/pptx/deck')
    const bytes = await mod.readRawDeck('abc', () => undefined)
    expect(Array.from(bytes!)).toEqual([7, 8])
  })

  it('reports zero for an unknown total rather than inventing one', async () => {
    globalThis.fetch = vi.fn(async () =>
      new Response(new Uint8Array([9, 9, 9]), { status: 200 })
    ) as unknown as typeof fetch
    const mod = await import('../../src/renderer/src/lib/pptx/deck')
    const seen: Array<{ received: number; total: number }> = []
    await mod.readRawDeck('abc', (progress) => seen.push(progress))
    // The byte count is real; the total is not known, so it stays 0 and the caller shows
    // an indeterminate bar instead of a fabricated fraction.
    expect(seen.length).toBeGreaterThan(0)
    expect(seen.at(-1)).toEqual({ received: 3, total: 0 })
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