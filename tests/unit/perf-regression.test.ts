// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readSource } from '../helpers/source'

/**
 * Performance regressions that are about work not done, not pixels.
 *
 * The DOCX rail used to mount a DocxView per visible page, and each viewer built its own
 * editor that deep-cloned the model and paginated the whole document. Large PPTX decks
 * were copied again before parsing, table parts were unzipped one slide at a time, and
 * the thumbnail cache ignored a re-parsed presentation under the same deck id. These
 * tests pin the scheduling and cache rules with a fake upstream engine so they do not
 * depend on real rasterisation or WASM timing.
 */

const pptxMock = vi.hoisted(() => {
  interface PendingRender {
    index: number
    resolve: (value: Blob) => void
    reject: (error: unknown) => void
  }
  const state = {
    parseCalls: [] as Array<{ bytes: Uint8Array; options: Record<string, unknown> }>,
    renderers: [] as Array<{ destroyed: boolean; destroy: () => void }>,
    options: [] as Array<Record<string, unknown>>,
    requested: [] as number[],
    pending: [] as PendingRender[],
    destroyed: [] as Array<{ destroyed: boolean }>,
    presentation: null as unknown
  }

  function fakePresentation(slides = 1): Record<string, unknown> {
    return {
      kind: 'parsed-presentation',
      document: {
        format: 'pptx',
        slides: Array.from({ length: slides }, (_, index) => ({
          index,
          nodes: [],
          sourcePart: 'ppt/slides/slide' + (index + 1) + '.xml'
        })),
        size: { widthEmu: 12192000, height: 6858000 }
      },
      warnings: []
    }
  }

  function createPptxThumbnailRenderer(presentation: unknown, options: Record<string, unknown>) {
    const renderer = {
      presentation,
      ready: Promise.resolve(),
      destroyed: false,
      destroy() {
        this.destroyed = true
        state.destroyed.push(this)
      },
      renderSlide(index: number, _options: Record<string, unknown>) {
        state.requested.push(index)
        return new Promise<{ data: Blob; output: 'blob'; slideIndex: number }>((resolve, reject) => {
          state.pending.push({
            index,
            resolve: (blob) =>
              resolve({ data: blob, output: 'blob', slideIndex: index }),
            reject
          })
        })
      }
    }
    state.renderers.push(renderer)
    state.options.push(options)
    return renderer
  }

  function parsePresentation(bytes: Uint8Array, options: Record<string, unknown>) {
    state.parseCalls.push({ bytes, options })
    return Promise.resolve(state.presentation ?? fakePresentation())
  }

  return { state, fakePresentation, createPptxThumbnailRenderer, parsePresentation }
})

const docxMock = vi.hoisted(() => {
  interface PendingRender {
    pageIndex: number
    resolve: () => void
    reject: (error: unknown) => void
  }
  const state = {
    parseCalls: [] as Array<{ bytes: Uint8Array; options: Record<string, unknown> }>,
    renderers: [] as Array<{ disposed: boolean; dispose: () => void }>,
    options: [] as Array<Record<string, unknown>>,
    requested: [] as Array<{ pageIndex: number; options: Record<string, unknown> }>,
    pending: [] as PendingRender[],
    disposed: [] as Array<{ disposed: boolean }>,
    parsed: null as unknown
  }

  function fakeParsed(): Record<string, unknown> {
    return {
      model: {
        nodes: [{ type: 'paragraph', id: 'p1' }],
        metadata: { warnings: [], headerSections: [], footerSections: [] }
      },
      package: {},
      source: 'worker',
      timings: { fileReadMs: 1, parseMs: 2, modelConstructionMs: 1, fontLoadingMs: 0, totalMs: 4 },
      embeddedFontsLoaded: true,
      loadEmbeddedFonts: async () => undefined,
      dispose: () => undefined
    }
  }

  function createDocxThumbnailRenderer(document: unknown, options: Record<string, unknown>) {
    const renderer = {
      document,
      pageCount: 4,
      disposed: false,
      dispose() {
        this.disposed = true
        state.disposed.push(this)
      },
      renderPage(pageIndex: number, renderOptions: Record<string, unknown>) {
        state.requested.push({ pageIndex, options: renderOptions })
        return new Promise<Record<string, unknown>>((resolve, reject) => {
          state.pending.push({
            pageIndex,
            resolve: () =>
              resolve({
                pageIndex,
                pageCount: 4,
                width: 100,
                height: 100,
                pixelWidth: 100,
                pixelHeight: 100,
                output: 'blob',
                blob: new Blob(['page-' + pageIndex], { type: 'image/png' }),
                timings: { paginationMs: 0, pageMountMs: 0, rasterizationMs: 0, encodingMs: 0, totalMs: 0 }
              }),
            reject
          })
        })
      }
    }
    state.renderers.push(renderer)
    state.options.push(options)
    return renderer
  }

  function resolveDocumentLayout() {
    return { pageWidthPx: 794, pageHeightPx: 1123, marginsPx: { top: 72, right: 72, bottom: 72, left: 72 } }
  }

  function parseDocxForViewer(bytes: Uint8Array, options: Record<string, unknown>) {
    state.parseCalls.push({ bytes, options })
    return Promise.resolve(state.parsed ?? fakeParsed())
  }

  return { state, fakeParsed, createDocxThumbnailRenderer, resolveDocumentLayout, parseDocxForViewer }
})

vi.mock('@extend-ai/react-pptx', () => ({
  createPptxThumbnailRenderer: pptxMock.createPptxThumbnailRenderer,
  parsePresentation: pptxMock.parsePresentation
}))

vi.mock('@extend-ai/react-docx', () => ({
  createDocxThumbnailRenderer: docxMock.createDocxThumbnailRenderer,
  parseDocxForViewer: docxMock.parseDocxForViewer,
  resolveDocumentLayout: docxMock.resolveDocumentLayout
}))

import {
  deckPerf,
  loadReactPptxDeck,
  loadWithReactPptx
} from '../../src/renderer/src/lib/pptx/deck'
import {
  forgetThumbnails,
  slideThumbnail,
  thumbnailPerf
} from '../../src/renderer/src/lib/pptx/thumbnails'
import {
  docxPerf,
  docxThumbnail,
  docxThumbnailPerf,
  forgetDocx,
  notePageCount,
  prepareDocx,
  preparedDocx,
  subscribeDocx
} from '../../src/renderer/src/lib/docx/registry'

const api = {
  pptxUrl: (deckId: string, part: string) => 'http://pptx.localhost/' + deckId + '/' + part,
  deckUrl: (deckId: string) => 'http://deck.localhost/' + deckId + '/deck.pdf'
}

const DOCX_SOURCE = {
  pptxUrl: api.pptxUrl,
  deckUrl: api.deckUrl
}

const flush = async (): Promise<void> => {
  await new Promise((resolve) => setTimeout(resolve, 0))
}

let urlCounter = 0

beforeEach(() => {
  urlCounter = 0
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    value: vi.fn(() => 'blob:test-' + ++urlCounter)
  })
  Object.defineProperty(URL, 'revokeObjectURL', {
    configurable: true,
    value: vi.fn()
  })

  pptxMock.state.parseCalls.length = 0
  pptxMock.state.renderers.length = 0
  pptxMock.state.options.length = 0
  pptxMock.state.requested.length = 0
  pptxMock.state.pending.length = 0
  pptxMock.state.destroyed.length = 0
  pptxMock.state.presentation = null

  docxMock.state.parseCalls.length = 0
  docxMock.state.renderers.length = 0
  docxMock.state.options.length = 0
  docxMock.state.requested.length = 0
  docxMock.state.pending.length = 0
  docxMock.state.disposed.length = 0
  docxMock.state.parsed = null

  globalThis.fetch = vi.fn(async () => ({
    ok: true,
    text: async () => '',
    arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer
  })) as unknown as typeof fetch
})

afterEach(() => {
  forgetThumbnails('deck-thumbs')
  forgetThumbnails('deck-priority')
  forgetThumbnails('deck-abort')
  forgetDocx('deck-docx')
  forgetDocx('deck-settle')
  forgetDocx('deck-docx-early')
  forgetDocx('deck-docx-priority')
  vi.restoreAllMocks()
})

async function releasePptx(index: number): Promise<void> {
  const at = pptxMock.state.pending.findIndex((entry) => entry.index === index)
  if (at < 0) throw new Error('no pending PPTX render for slide ' + index)
  const [entry] = pptxMock.state.pending.splice(at, 1)
  entry.resolve(new Blob(['slide-' + index], { type: 'image/png' }))
  await flush()
}

async function releaseDocx(pageIndex: number): Promise<void> {
  const at = docxMock.state.pending.findIndex((entry) => entry.pageIndex === pageIndex)
  if (at < 0) throw new Error('no pending DOCX render for page ' + pageIndex)
  const [entry] = docxMock.state.pending.splice(at, 1)
  entry.resolve()
  await flush()
}

describe('PPTX load copies and timings', () => {
  it('passes the caller bytes through without re-wrapping them in a Blob', async () => {
    pptxMock.state.presentation = pptxMock.fakePresentation(1)
    const bytes = new Uint8Array([1, 2, 3, 4])
    const fromBytes = await loadWithReactPptx(async () => bytes)
    expect(fromBytes?.slideCount).toBe(1)
    expect(pptxMock.state.parseCalls[0].bytes).toBe(bytes)

    const buffer = new ArrayBuffer(8)
    await loadWithReactPptx(async () => buffer)
    // A view over the same ArrayBuffer, not a fresh copy of its contents.
    expect(pptxMock.state.parseCalls[1].bytes.buffer).toBe(buffer)
  })

  it('records the load phases and archive size for one deck', async () => {
    const bytes = new Uint8Array(4096)
    const result = await loadReactPptxDeck(
      'deck-perf',
      { width: 1280, height: 720 },
      { pptxUrl: api.pptxUrl },
      async () => bytes
    )
    expect(result.deck?.slideCount).toBe(1)
    const sample = deckPerf('deck-perf')
    expect(sample).not.toBeNull()
    expect(sample?.bytes).toBe(4096)
    expect(sample?.slides).toBe(1)
    expect(sample?.parseMs).toBeGreaterThanOrEqual(0)
    expect(sample?.totalMs).toBeGreaterThanOrEqual(0)
  })
})

describe('PPTX thumbnail cache and scheduling', () => {
  it('keys the cache by presentation revision and disposes the old renderer', async () => {
    const firstPresentation = pptxMock.fakePresentation(2)
    const first = slideThumbnail('deck-thumbs', firstPresentation as never, 0, 200)
    await flush()
    expect(pptxMock.state.requested).toEqual([0])
    await releasePptx(0)
    const firstUrl = await first
    expect(firstUrl).toMatch(/^blob:/)
    expect(thumbnailPerf('deck-thumbs')?.renders).toBe(1)

    // Same parsed object: a cache hit and no new render.
    const hit = await slideThumbnail('deck-thumbs', firstPresentation as never, 0, 200)
    expect(hit).toBe(firstUrl)
    expect(pptxMock.state.requested).toHaveLength(1)
    expect(thumbnailPerf('deck-thumbs')?.hits).toBe(1)

    // Re-parsing produces a new presentation object under the same deck id. The old
    // renderer and its object URLs must not be reused for the new pixels.
    const secondPresentation = pptxMock.fakePresentation(2)
    const second = slideThumbnail('deck-thumbs', secondPresentation as never, 0, 200)
    await flush()
    expect(pptxMock.state.renderers).toHaveLength(2)
    expect(pptxMock.state.destroyed).toContain(pptxMock.state.renderers[0])
    expect(pptxMock.state.requested).toEqual([0, 0])
    await releasePptx(0)
    const secondUrl = await second
    expect(secondUrl).toMatch(/^blob:/)
    expect(secondUrl).not.toBe(firstUrl)
  })

  it('renders the active page before queued neighbours from the same commit', async () => {
    const presentation = pptxMock.fakePresentation(6)
    const calls = [
      { index: 0, priority: 10 },
      { index: 1, priority: 10 },
      { index: 2, priority: 5 },
      { index: 3, priority: 0 }
    ].map(({ index, priority }) =>
      slideThumbnail('deck-priority', presentation as never, index, 200, { priority })
    )
    await flush()
    // Concurrency two: the two highest priorities start together.
    expect(pptxMock.state.requested).toEqual([3, 2])
    await releasePptx(3)
    await releasePptx(2)
    await flush()
    expect(pptxMock.state.requested).toEqual([3, 2, 0, 1])
    await releasePptx(0)
    await releasePptx(1)
    await Promise.all(calls)
  })

  it('drops a queued thumbnail whose caller scrolled away', async () => {
    const presentation = pptxMock.fakePresentation(4)
    const controller = new AbortController()
    const first = slideThumbnail('deck-abort', presentation as never, 0, 200, { priority: 0 })
    const second = slideThumbnail('deck-abort', presentation as never, 1, 200, { priority: 1 })
    const third = slideThumbnail('deck-abort', presentation as never, 2, 200, {
      priority: 2,
      signal: controller.signal
    })
    await flush()
    expect(pptxMock.state.requested).toEqual([0, 1])

    controller.abort()
    expect(await third).toBeNull()
    expect(thumbnailPerf('deck-abort')?.aborted).toBe(1)

    await releasePptx(0)
    await releasePptx(1)
    expect(await first).not.toBeNull()
    expect(await second).not.toBeNull()
  })
})

describe('DOCX preparation and shared thumbnails', () => {
  it('parses once, reports stages/timings, and does not paginate before the viewer', async () => {
    const stages: string[] = []
    const prepared = await prepareDocx('deck-docx', DOCX_SOURCE, (stage) => stages.push(stage))
    expect(prepared).not.toBeNull()
    expect(stages).toEqual(['parse', 'layout'])
    expect(prepared?.pages).toHaveLength(1)
    expect(prepared?.settled).toBe(false)
    expect(docxMock.state.parseCalls).toHaveLength(1)
    const sample = docxPerf('deck-docx')
    expect(sample?.source).toBe('worker')
    expect(sample?.bytes).toBe(3)
    expect(sample?.pages).toBe(1)
    expect(sample?.layoutMs).toBeGreaterThanOrEqual(0)
  })

  it('marks the placeholder settled once without a notify storm on repeat counts', async () => {
    const prepared = await prepareDocx('deck-settle', DOCX_SOURCE)
    expect(prepared?.settled).toBe(false)
    let notified = 0
    const off = subscribeDocx('deck-settle', () => {
      notified += 1
    })
    notePageCount('deck-settle', 1)
    expect(preparedDocx('deck-settle')?.settled).toBe(true)
    expect(notified).toBe(1)
    // Same count again is not a change.
    notePageCount('deck-settle', 1)
    expect(notified).toBe(1)
    const settled = preparedDocx('deck-settle')!
    expect(settled.pages).toHaveLength(1)
    off()
  })

  it('refuses to start thumbnail pagination before the viewer settled', async () => {
    const prepared = await prepareDocx('deck-docx-early', DOCX_SOURCE)
    expect(prepared?.settled).toBe(false)
    expect(await docxThumbnail('deck-docx-early', prepared!, 0, 200)).toBeNull()
    expect(docxMock.state.renderers).toHaveLength(0)
  })

  it('shares one thumbnail renderer and caches pages by revision and width', async () => {
    await prepareDocx('deck-docx', DOCX_SOURCE)
    notePageCount('deck-docx', 4)
    const settled = preparedDocx('deck-docx')!
    expect(settled.settled).toBe(true)

    const first = docxThumbnail('deck-docx', settled, 0, 200, { priority: 0 })
    await flush()
    expect(docxMock.state.renderers).toHaveLength(1)
    expect(docxMock.state.requested.map((entry) => entry.pageIndex)).toEqual([0])
    await releaseDocx(0)
    const url = await first
    expect(url).toMatch(/^blob:/)
    expect(docxThumbnailPerf('deck-docx')?.renders).toBe(1)

    const cached = await docxThumbnail('deck-docx', settled, 0, 200)
    expect(cached).toBe(url)
    expect(docxMock.state.requested).toHaveLength(1)
    expect(docxThumbnailPerf('deck-docx')?.hits).toBe(1)

    forgetDocx('deck-docx')
    expect(docxMock.state.disposed).toContain(docxMock.state.renderers[0])
    expect(docxThumbnailPerf('deck-docx')).toBeNull()
  })

  it('renders the active DOCX page before queued visible pages', async () => {
    await prepareDocx('deck-docx-priority', DOCX_SOURCE)
    notePageCount('deck-docx-priority', 4)
    const settled = preparedDocx('deck-docx-priority')!

    const calls = [
      { pageIndex: 3, priority: 3 },
      { pageIndex: 0, priority: 0 },
      { pageIndex: 2, priority: 2 },
      { pageIndex: 1, priority: 1 }
    ].map(({ pageIndex, priority }) =>
      docxThumbnail('deck-docx-priority', settled, pageIndex, 200, { priority })
    )
    await flush()
    expect(docxMock.state.requested.map((entry) => entry.pageIndex)).toEqual([0])
    await releaseDocx(0)
    await flush()
    expect(docxMock.state.requested.map((entry) => entry.pageIndex)).toEqual([0, 1])
    await releaseDocx(1)
    await flush()
    expect(docxMock.state.requested.map((entry) => entry.pageIndex)).toEqual([0, 1, 2])
    await releaseDocx(2)
    await flush()
    expect(docxMock.state.requested.map((entry) => entry.pageIndex)).toEqual([0, 1, 2, 3])
    await releaseDocx(3)
    await Promise.all(calls)
  })

  it('uses the shared DOCX renderer in the rail instead of a viewer per page', () => {
    const source = readSource('src/renderer/src/components/ThumbRail.tsx')
    expect(source).not.toContain("from './DocxView'")
    expect(source).toContain('docxThumbnail')
    expect(source).toContain('priority={priorityFor(i)}')
    expect(source).toContain('controller.abort()')
  })
})
