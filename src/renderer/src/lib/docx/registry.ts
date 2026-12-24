/**
 * The per-deck DOCX session.
 *
 * A Word document is parsed once, by the official `@extend-ai/react-docx` engine,
 * and every view - the stage page, the thumbnail rail, the reading column - shares
 * that one parsed document. Pagination is the engine's own: its measured layout
 * decides the real page count and the page boxes, which is the number the pager and
 * the reading column must show.
 *
 * The old renderer parsed the OOXML itself and paginated by measuring a hidden DOM
 * copy. That copy guessed at Word's line breaking and reported a two-column A4
 * vocabulary book as 315 pages instead of 109. The engine replaces both steps.
 *
 * What this module deliberately does not do is paginate during preparation. The
 * react-docx 0.15.5 viewer paginates in one pass when it mounts and exposes no
 * incremental pagination API; counting here as well meant paginating every document
 * twice. The viewer's count is adopted through notePageCount once it settles. The
 * rail's thumbnails then share one thumbnail renderer per deck, created only after
 * that first settle, instead of mounting a viewer (and therefore an editor) per
 * page. That is the difference between one parse and pagination per document and
 * N+1 of them for a long document.
 */

import {
  createDocxThumbnailRenderer,
  parseDocxForViewer,
  resolveDocumentLayout
} from '@extend-ai/react-docx'
import type {
  DocModel,
  DocxThumbnailRenderer,
  ParsedDocxDocument
} from '@extend-ai/react-docx'
import { makeDocxPreview } from './partial'

/** The one thing this module needs from the shell. */
export interface DocxSource {
  /** URL of one part inside the opened archive. Kept for callers that only have parts. */
  pptxUrl(deckId: string, partPath: string): string
  /** URL of the document's original archive, when the host exposes one. */
  rawDeckUrl?(deckId: string): string
  /**
   * URL of the converted deck. The engine reads the whole .docx rather than asking
   * for its parts, and the shell exposes the original bytes beside that URL.
   */
  deckUrl?(deckId: string): string
}

/** One page of a prepared document, in document order. */
export interface DocxPageSlice {
  index: number
}

/** A document prepared by the DOCX engine. */
export interface PreparedDocx {
  deckId: string
  /**
   * Increments whenever this deck is parsed afresh.
   *
   * Page-count corrections keep the same revision: the parse did not change, only the
   * number the viewer settled on. Thumbnail caches key on this value so a reopened
   * document never inherits the previous parse's images.
   */
  revision: number
  /** The parsed document the engine's hooks and viewer consume. */
  parsed: ParsedDocxDocument
  /**
   * The small part of the old model the rest of the app still reads.
   *
   * Preview only asks whether the file holds content the webview cannot draw; the
   * page geometry now comes from `pageSizes`.
   */
  document: {
    hasComplexObjects: boolean
    pageSize: { width: number; height: number }
  }
  pages: DocxPageSlice[]
  /** Paper box per page, in CSS pixels, in document order. */
  pageSizes: Array<{ width: number; height: number }>
  /** True while this is the early first-blocks preview, not the complete document. */
  preview?: boolean
  /**
   * True once the live viewer has reported a page count at least once.
   *
   * Before that, the single page is a placeholder and its count is not real. The
   * rail waits for this flag before starting thumbnail pagination so that the page
   * the reader is waiting for is not competing with a second full layout pass.
   */
  settled: boolean
}

/** Timings for one document preparation, in milliseconds. */
export interface DocxPerf {
  deckId: string
  /** Time inside parseDocxForViewer (after the bytes have arrived). */
  parseMs: number
  /** Time inside describe: layout resolution and the undrawable-content check. */
  layoutMs: number
  /** Total time from prepareDocx starting until the prepared object exists. */
  totalMs: number
  /** Where the parser ran, or 'none' when there were no bytes / it failed. */
  source: ParsedDocxDocument['source'] | 'none'
  bytes: number
  pages: number
}

/** A snapshot of one deck's DOCX thumbnail work, for diagnostics and tests. */
export interface DocxThumbnailPerf {
  deckId: string
  revision: number
  hits: number
  misses: number
  renders: number
  aborted: number
  cached: number
  pending: number
  lastRenderMs: number
}

export interface DocxThumbnailOptions {
  /** Lower runs first; the active page passes 0. */
  priority?: number
  /** Dropped while still queued when the caller unmounts or scrolls away. */
  signal?: AbortSignal
}

const parsedWork = new Map<string, Promise<ParsedDocxDocument | null>>()
const prepareWork = new Map<string, Promise<PreparedDocx | null>>()
const ready = new Map<string, PreparedDocx>()
/** The complete document, held back until the first-pages preview has been shown. */
const pendingFull = new Map<string, PreparedDocx>()
/** Set when the reader has asked to leave the preview (end reached or button). */
const fullRequested = new Set<string>()
const listeners = new Map<string, Set<() => void>>()
const parseStats = new Map<
  string,
  { parseMs: number; source: ParsedDocxDocument['source'] | 'none'; bytes: number }
>()
const perfSamples = new Map<string, DocxPerf>()

let nextRevision = 1

const EMPTY_PAGE = { width: 794, height: 1123 }

function nowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now()
}

/**
 * The shell serves a native deck's original bytes beside its converted PDF.
 *
 * `PlatformApi` predates this engine and only names the PDF URL, so the raw route
 * is derived from it rather than adding another method to the shared seam. A test
 * or a different shell can supply `deckUrl` directly.
 */
function rawDeckUrl(api: DocxSource, deckId: string): string {
  // The host's own route first: the PDF URL is a different resource and substituting its
  // name would fetch a PDF here too. The PDF-derived form stays for a stub host that only
  // implements deckUrl.
  if (api.rawDeckUrl) return api.rawDeckUrl(deckId)
  const pdf = api.deckUrl?.(deckId)
  if (pdf) return pdf.replace(/\/deck\.pdf(?:[?#].*)?$/, '/raw')
  return 'http://deck.localhost/' + deckId + '/raw'
}

async function readDeckBytes(api: DocxSource, deckId: string): Promise<Uint8Array | null> {
  try {
    const response = await fetch(rawDeckUrl(api, deckId))
    if (!response.ok) return null
    return new Uint8Array(await response.arrayBuffer())
  } catch {
    return null
  }
}

/**
 * Parse the document, without measuring anything into pages.
 *
 * Resolves null when the host has no original bytes for the deck, which is how a
 * legacy binary .doc looks from here: the native path declines it and the caller
 * falls back to the engine.
 */
export function parseDocx(
  deckId: string,
  api: DocxSource,
  prefetched?: Uint8Array | null
): Promise<ParsedDocxDocument | null> {
  const cached = parsedWork.get(deckId)
  if (cached) return cached
  const work = (async () => {
    const startedAt = nowMs()
    const bytes = prefetched === undefined ? await readDeckBytes(api, deckId) : prefetched
    if (!bytes) {
      parseStats.set(deckId, { parseMs: nowMs() - startedAt, source: 'none', bytes: 0 })
      return null
    }
    try {
      // Yield once before the parse so the "正在解析文档结构…" the caller just wrote is
      // actually on screen. Without this the whole parse ran inside the same task that set
      // the message, and the window showed the previous frame until it finished — which is
      // exactly the "the window is fullscreen but nothing changes until the DOCX is parsed"
      // report.
      await yieldToPaint()
      const parseStartedAt = nowMs()
      const parsed = await parseDocxForViewer(bytes, {
        // The package's import worker is a separate script; a desktop webview served
        // from tauri:// may refuse it. Parsing once on the main thread keeps the
        // offline build deterministic, and the session cache means it happens once
        // per document rather than once per mounted page.
        // Parsing on the main thread froze the whole window on a several-thousand-entry
        // document: the layout is one long synchronous pass. A worker keeps the UI alive;
        // the fallback only matters where no worker exists (tests).
        useWorker: true
      })
      // Record the library's own timings too: `source` says whether the worker really
      // ran or the parse fell back to the main thread, which is the difference between
      // a responsive open and a frozen one on a long document.
      parseStats.set(deckId, {
        parseMs: nowMs() - parseStartedAt,
        source: parsed.source,
        bytes: bytes.byteLength
      })
      return parsed
    } catch {
      parseStats.set(deckId, {
        parseMs: nowMs() - startedAt,
        source: 'none',
        bytes: bytes.byteLength
      })
      return null
    }
  })()
  parsedWork.set(deckId, work)
  return work
}

/**
 * Let the browser paint once before a long synchronous task.
 *
 * Two frames: the first is scheduled after the current one commits, so the loading state
 * written just before this call is actually on screen when the blocking pass starts.
 */
function yieldToPaint(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof requestAnimationFrame !== 'function') {
      setTimeout(resolve, 0)
      return
    }
    requestAnimationFrame(() => setTimeout(resolve, 0))
  })
}

/**
 * Wait for an idle moment before starting a synchronous layout pass.
 *
 * Falls back to a macrotask where the browser has no requestIdleCallback (jsdom).
 */
function whenIdle(): Promise<void> {
  return new Promise((resolve) => {
    const idle = (
      globalThis as {
        requestIdleCallback?: (callback: () => void, options?: { timeout?: number }) => number
      }
    ).requestIdleCallback
    if (typeof idle === 'function') {
      idle(() => resolve(), { timeout: 500 })
      return
    }
    setTimeout(resolve, 0)
  })
}

/** The prepared document, if preparing has finished. */
export function preparedDocx(deckId: string): PreparedDocx | null {
  return ready.get(deckId) ?? null
}

/** The complete document waiting for the preview to finish being read, if any. */
export function pendingFullDocx(deckId: string): PreparedDocx | null {
  return pendingFull.get(deckId) ?? null
}

/** Whether the reader has already asked for the complete document. */
export function isFullDocxRequested(deckId: string): boolean {
  return fullRequested.has(deckId)
}

/**
 * Leave the first-pages preview and adopt the complete document.
 *
 * Called when the reader reaches the end of the preview or presses the load button.
 * If the complete parse is still running the request is remembered and the document
 * is adopted as soon as it arrives.
 */
export function requestFullDocx(deckId: string): void {
  if (!ready.get(deckId)?.preview) return
  fullRequested.add(deckId)
  const pending = pendingFull.get(deckId)
  if (pending) {
    pendingFull.delete(deckId)
    fullRequested.delete(deckId)
    ready.set(deckId, pending)
  }
  notify(deckId)
}

/**
 * Prepare the document once per deck, reusing whatever has already been done.
 *
 * Page count comes from the engine's own pagination pass (the same one the
 * thumbnail renderer uses), not from a count guessed out of explicit page breaks.
 */
export function prepareDocx(
  deckId: string,
  api: DocxSource,
  /**
   * Told which phase is starting, so the caller can put something on screen.
   *
   * Neither phase can report a fraction — the parser is one WASM call and the layout pass
   * is one synchronous sweep — but "which of the two is happening" is still the difference
   * between a window that looks frozen and one that explains itself.
   */
  onStage?: (stage: 'parse' | 'layout') => void
): Promise<PreparedDocx | null> {
  const cached = prepareWork.get(deckId)
  if (cached) return cached
  const startedAt = nowMs()
  onStage?.('parse')
  const work = (async (): Promise<PreparedDocx | null> => {
    const bytes = await readDeckBytes(api, deckId)
    if (!bytes) {
      parseStats.set(deckId, { parseMs: nowMs() - startedAt, source: 'none', bytes: 0 })
      perfSamples.set(deckId, {
        deckId,
        parseMs: 0,
        layoutMs: 0,
        totalMs: nowMs() - startedAt,
        source: 'none',
        bytes: 0,
        pages: 0
      })
      return null
    }
    // Parse a prefix package first. The upstream parser has no page-range API, so a
    // smaller valid OOXML package is the only way to get the first pages on screen
    // without waiting for the complete document's parse and pagination.
    let hasPreview = false
    try {
      const partialBytes = makeDocxPreview(bytes)
      if (partialBytes) {
        const partial = await parseDocxForViewer(partialBytes, { useWorker: true })
        if (partial) {
          ready.set(deckId, describe(deckId, partial, true))
          hasPreview = true
          notify(deckId)
          await yieldToPaint()
        }
      }
    } catch {
      // A failed preview must not stop the complete document from loading.
    }
    const fullParse = parseDocx(deckId, api, bytes)
    try {
      const parsed = await fullParse
      if (!parsed) {
        perfSamples.set(deckId, {
          deckId,
          parseMs: parseStats.get(deckId)?.parseMs ?? 0,
          layoutMs: 0,
          totalMs: nowMs() - startedAt,
          source: parseStats.get(deckId)?.source ?? 'none',
          bytes: bytes.byteLength,
          pages: 0
        })
        return null
      }
      onStage?.('layout')
      await yieldToPaint()
      const layoutStartedAt = nowMs()
      const prepared = describe(deckId, parsed)
      const layoutMs = nowMs() - layoutStartedAt
      const stats = parseStats.get(deckId)
      perfSamples.set(deckId, {
        deckId,
        parseMs: stats?.parseMs ?? 0,
        layoutMs,
        totalMs: nowMs() - startedAt,
        source: stats?.source ?? parsed.source,
        bytes: stats?.bytes ?? 0,
        pages: prepared.pages.length
      })
      // Keep the preview on screen while it is being read. Swapping in the complete
      // document immediately remounts the viewer with every page, and on a long
      // vocabulary book that pagination pass is exactly the freeze the preview is
      // meant to avoid. The full document is held here until the reader reaches the
      // end of the preview or presses the load button.
      if (hasPreview && !fullRequested.has(deckId)) {
        pendingFull.set(deckId, prepared)
        notify(deckId)
        return ready.get(deckId) ?? prepared
      }
      pendingFull.delete(deckId)
      fullRequested.delete(deckId)
      ready.set(deckId, prepared)
      notify(deckId)
      return prepared
    } catch {
      return null
    }
  })()
  prepareWork.set(deckId, work)
  return work
}

/** Forget a document, so a reopened file is re-read rather than served stale. */
export function forgetDocx(deckId: string): void {
  parsedWork.delete(deckId)
  prepareWork.delete(deckId)
  ready.delete(deckId)
  pendingFull.delete(deckId)
  fullRequested.delete(deckId)
  parseStats.delete(deckId)
  perfSamples.delete(deckId)
  disposeDocxThumbs(deckId)
  notify(deckId)
}

/**
 * Subscribe to metric corrections for one deck.
 *
 * The engine's first pagination is an estimate until fonts and page DOM settle;
 * the viewer reports the settled page count through `onPageCountChange` and this
 * is how every other mounted view learns about it.
 */
export function subscribeDocx(deckId: string, listener: () => void): () => void {
  let set = listeners.get(deckId)
  if (!set) {
    set = new Set()
    listeners.set(deckId, set)
  }
  set.add(listener)
  return () => {
    set?.delete(listener)
    if (set && set.size === 0) listeners.delete(deckId)
  }
}

/**
 * Record the page count the live viewer settled on.
 *
 * The engine refines its estimate after the page DOM is measured. The pager must
 * use that number, not the estimate: a document that reports 315 pages before the
 * final layout has settled would leave the reader unable to reach its end.
 */
export function notePageCount(deckId: string, pageCount: number, revision?: number): void {
  const current = ready.get(deckId)
  if (!current) return
  // A preview viewer can finish paginating after the complete document has replaced it;
  // its stale count must not overwrite the real document's page count.
  if (revision !== undefined && current.revision !== revision) return
  const count = Math.max(1, Math.floor(pageCount))
  const firstSettle = !current.settled
  // The same count is not a change, so it must not trigger a render storm. The one
  // exception is the first report: it marks the placeholder as settled, which tells
  // the thumbnail rail it may start (and rerenders subscribers with the new object).
  if (!firstSettle && count === current.pages.length) return

  const fallback = current.pageSizes[0] ?? EMPTY_PAGE
  const pageSizes = Array.from({ length: count }, (_, index) => current.pageSizes[index] ?? fallback)
  ready.set(deckId, {
    ...current,
    settled: true,
    pages: Array.from({ length: count }, (_, index) => ({ index })),
    pageSizes
  })
  const sample = perfSamples.get(deckId)
  if (sample) perfSamples.set(deckId, { ...sample, pages: count })
  notify(deckId)
}

/** The latest preparation timings for a deck, or null before it is prepared. */
export function docxPerf(deckId: string): DocxPerf | null {
  const sample = perfSamples.get(deckId)
  return sample ? { ...sample } : null
}

/** Build the prepared view from a parsed document. */
function describe(deckId: string, parsed: ParsedDocxDocument, preview = false): PreparedDocx {
  const model: DocModel = parsed.model
  const layout = safeLayout(model)
  // One page to start with, not a full pagination pass.
  //
  // Counting the pages here meant paginating the document twice: once for this count, and
  // again when the reader mounted, because the engine paginates inside its own render.
  // On a 7499-paragraph document each pass is seconds of synchronous work, so opening one
  // took twice as long as it had to. The reader reports the real count back through
  // adoptPageCount once its own pagination lands.
  const pageCount = 1
  const pageSizes = Array.from({ length: pageCount }, () => ({
    width: layout.width,
    height: layout.height
  }))

  return {
    deckId,
    revision: nextRevision++,
    parsed,
    document: {
      hasComplexObjects: hasUndrawableContent(model),
      pageSize: { width: layout.width, height: layout.height }
    },
    pages: Array.from({ length: pageCount }, (_, index) => ({ index })),
    pageSizes,
    preview,
    settled: false
  }
}

function safeLayout(model: DocModel): { width: number; height: number } {
  try {
    const layout = resolveDocumentLayout(model)
    const width = layout.pageWidthPx > 0 ? layout.pageWidthPx : EMPTY_PAGE.width
    const height = layout.pageHeightPx > 0 ? layout.pageHeightPx : EMPTY_PAGE.height
    return { width, height }
  } catch {
    return { ...EMPTY_PAGE }
  }
}

/**
 * Whether the engine reported content it cannot draw.
 *
 * Ordinary pictures and tables are supported, so this looks for the formats the
 * old renderer singled out - vector metafiles and TIFF - in the engine's own
 * warning list rather than flagging any document with an image.
 */
function hasUndrawableContent(model: DocModel): boolean {
  const warnings = model.metadata?.warnings ?? []
  return warnings.some((warning) =>
    /(emf|wmf|tiff|metafile)/i.test(warning)
  )
}

/* ------------------------------------------------------------ thumbnails */

interface DocxThumbTask {
  key: string
  pageIndex: number
  widthPx: number
  /** Lower runs first; the active page is 0 and visible neighbours their distance. */
  priority: number
  seq: number
  state: 'queued' | 'running' | 'done'
  waiters: number
  resolve: (url: string | null) => void
  promise: Promise<string | null>
}

interface DocxThumbDeck {
  revision: number
  renderer: DocxThumbnailRenderer
  cache: Map<string, string>
  order: string[]
  pending: Map<string, DocxThumbTask>
  queue: DocxThumbTask[]
  running: number
  disposed: boolean
  pumpScheduled: boolean
  perf: {
    hits: number
    misses: number
    renders: number
    aborted: number
    lastRenderMs: number
  }
}

const DOCX_THUMB_CAPACITY = 24
/**
 * The DOCX renderer paints into one shared offscreen root, so two page renders
 * cannot overlap. One at a time is the renderer's own contract, not a tuning knob.
 */
const DOCX_THUMB_CONCURRENCY = 1

const docxThumbs = new Map<string, DocxThumbDeck>()
const docxThumbWaits = new Map<string, Promise<void>>()
let nextDocxThumbSeq = 1

/**
 * Share one idle wait between the requests of a commit.
 *
 * Each rail row calls docxThumbnail in the same effect flush. If every caller scheduled
 * its own idle callback, the first resume could start the renderer before its siblings
 * were queued and the active page would lose its priority. One promise makes every
 * continuation resume together, so the priority sort sees them all.
 */
function waitForDocxIdle(deckId: string): Promise<void> {
  let wait = docxThumbWaits.get(deckId)
  if (!wait) {
    wait = whenIdle().then(() => {
      docxThumbWaits.delete(deckId)
    })
    docxThumbWaits.set(deckId, wait)
  }
  return wait
}

function docxThumbWidth(cssWidth: number): number {
  const ratio = Math.min(3, Math.max(1, Math.round((globalThis.devicePixelRatio || 1) * 2) / 2))
  return Math.max(48, Math.round((cssWidth * ratio) / 16) * 16)
}

function docxObjectUrl(blob: Blob): string | null {
  try {
    return URL.createObjectURL(blob)
  } catch {
    return null
  }
}

function storeDocx(deck: DocxThumbDeck, key: string, url: string): void {
  const previous = deck.cache.get(key)
  if (previous && previous !== url) URL.revokeObjectURL(previous)
  deck.cache.set(key, url)
  const existing = deck.order.indexOf(key)
  if (existing >= 0) deck.order.splice(existing, 1)
  deck.order.push(key)
  while (deck.order.length > DOCX_THUMB_CAPACITY) {
    const oldest = deck.order.shift()
    if (oldest === undefined) break
    if (oldest === key) continue
    const stale = deck.cache.get(oldest)
    deck.cache.delete(oldest)
    if (stale) URL.revokeObjectURL(stale)
  }
}

function removeDocxFromQueue(queue: DocxThumbTask[], task: DocxThumbTask): void {
  const index = queue.indexOf(task)
  if (index >= 0) queue.splice(index, 1)
}

function scheduleDocxPump(deck: DocxThumbDeck): void {
  if (deck.pumpScheduled || deck.disposed) return
  deck.pumpScheduled = true
  const run = (): void => {
    deck.pumpScheduled = false
    pumpDocxThumbs(deck)
  }
  // Batch the requests from one React commit so the active page's priority is visible
  // before the first (and only) render starts.
  if (typeof queueMicrotask === 'function') queueMicrotask(run)
  else Promise.resolve().then(run)
}

function pumpDocxThumbs(deck: DocxThumbDeck): void {
  if (deck.disposed) return
  while (deck.running < DOCX_THUMB_CONCURRENCY && deck.queue.length > 0) {
    deck.queue.sort((a, b) => a.priority - b.priority || a.seq - b.seq)
    const task = deck.queue.shift()
    if (!task || task.state !== 'queued') continue
    task.state = 'running'
    deck.running += 1
    void runDocxThumbTask(deck, task)
  }
}

async function runDocxThumbTask(deck: DocxThumbDeck, task: DocxThumbTask): Promise<void> {
  const startedAt = nowMs()
  let url: string | null = null
  try {
    const result = await deck.renderer.renderPage(task.pageIndex, {
      maxWidth: task.widthPx,
      pixelRatio: 1,
      output: 'blob',
      // We schedule above; telling the renderer "immediate" avoids double-idling.
      scheduling: 'immediate'
    })
    if (!deck.disposed && result.blob) {
      const next = docxObjectUrl(result.blob)
      if (next) {
        url = next
        storeDocx(deck, task.key, next)
        deck.perf.renders += 1
        deck.perf.lastRenderMs = nowMs() - startedAt
      }
    }
  } catch {
    // A page that cannot be rasterised simply has no thumbnail; the rail shows its
    // number instead of an empty box.
    url = null
  } finally {
    task.state = 'done'
    deck.pending.delete(task.key)
    deck.running -= 1
    task.resolve(url)
    pumpDocxThumbs(deck)
  }
}

function attachDocxWaiter(deck: DocxThumbDeck, task: DocxThumbTask, signal?: AbortSignal): void {
  task.waiters += 1
  if (!signal) return
  if (signal.aborted) {
    dropDocxWaiter(deck, task)
    return
  }
  signal.addEventListener('abort', () => dropDocxWaiter(deck, task), { once: true })
}

function dropDocxWaiter(deck: DocxThumbDeck, task: DocxThumbTask): void {
  if (task.state === 'done') return
  task.waiters -= 1
  if (task.waiters > 0) return
  // Only queued work is dropped; the renderer has no cancellation hook for a request
  // already in flight, and at concurrency one that is a single bounded page render.
  if (task.state === 'queued') {
    task.state = 'done'
    deck.pending.delete(task.key)
    removeDocxFromQueue(deck.queue, task)
    deck.perf.aborted += 1
    task.resolve(null)
    scheduleDocxPump(deck)
  }
}

async function requestDocxThumbnail(
  deckId: string,
  prepared: PreparedDocx,
  pageIndex: number,
  width: number,
  options: DocxThumbnailOptions
): Promise<string | null> {
  if (options.signal?.aborted) return null
  // The viewer owns the first pagination. Starting the rail's shared renderer before
  // the viewer has settled would run a second full pagination pass while the page the
  // reader is waiting for is still being laid out. The rail re-requests once
  // notePageCount publishes the settled PreparedDocx.
  if (!prepared.settled) return null

  let deck = docxThumbs.get(deckId)
  if (deck && deck.revision !== prepared.revision) {
    disposeDocxThumbs(deckId)
    deck = undefined
  }
  if (!deck) {
    // Let the stage paint before constructing the renderer: its constructor segments
    // the whole document synchronously, which is the one pass worth deferring.
    await waitForDocxIdle(deckId)
    if (options.signal?.aborted) return null
    deck = docxThumbs.get(deckId)
    if (deck && deck.revision !== prepared.revision) {
      disposeDocxThumbs(deckId)
      deck = undefined
    }
    if (!deck) {
      const current = ready.get(deckId)
      if (!current || current.revision !== prepared.revision) return null
      try {
        deck = {
          revision: prepared.revision,
          renderer: createDocxThumbnailRenderer(prepared.parsed, { pixelRatio: 1 }),
          cache: new Map(),
          order: [],
          pending: new Map(),
          queue: [],
          running: 0,
          disposed: false,
          pumpScheduled: false,
          perf: { hits: 0, misses: 0, renders: 0, aborted: 0, lastRenderMs: 0 }
        }
      } catch {
        return null
      }
      docxThumbs.set(deckId, deck)
    }
  }

  if (deck.disposed) return null
  const widthPx = docxThumbWidth(width)
  // Revision first: a reopened document with the same deck id gets new pixels even if
  // the page index and rail width are identical.
  const key = prepared.revision + ':' + pageIndex + ':' + widthPx
  const cached = deck.cache.get(key)
  if (cached) {
    deck.perf.hits += 1
    return cached
  }
  const pending = deck.pending.get(key)
  if (pending) {
    attachDocxWaiter(deck, pending, options.signal)
    return pending.promise
  }

  let resolveTask!: (url: string | null) => void
  const promise = new Promise<string | null>((resolve) => {
    resolveTask = resolve
  })
  const task: DocxThumbTask = {
    key,
    pageIndex,
    widthPx,
    priority: options.priority ?? 0,
    seq: nextDocxThumbSeq++,
    state: 'queued',
    waiters: 0,
    resolve: resolveTask,
    promise
  }
  deck.pending.set(key, task)
  deck.perf.misses += 1
  attachDocxWaiter(deck, task, options.signal)
  if (task.state === 'queued') {
    deck.queue.push(task)
    scheduleDocxPump(deck)
  }
  return promise
}

/**
 * One page of a Word document as a bitmap object URL.
 *
 * The renderer is shared by every rail item for the deck and segmented once. This is
 * what keeps a 109-page vocabulary book from creating 109 editors (each of which
 * deep-cloned the model and paginated the whole document) just to draw its rail.
 */
export function docxThumbnail(
  deckId: string,
  prepared: PreparedDocx,
  pageIndex: number,
  width: number,
  options: DocxThumbnailOptions = {}
): Promise<string | null> {
  return requestDocxThumbnail(deckId, prepared, pageIndex, width, options)
}

function disposeDocxThumbs(deckId: string): void {
  const deck = docxThumbs.get(deckId)
  if (!deck) return
  deck.disposed = true
  for (const task of deck.queue) {
    if (task.state === 'queued') {
      task.state = 'done'
      task.resolve(null)
    }
  }
  deck.queue.length = 0
  for (const task of deck.pending.values()) {
    if (task.state === 'queued') {
      task.state = 'done'
      task.resolve(null)
    }
  }
  deck.pending.clear()
  try {
    deck.renderer.dispose()
  } catch {
    // A renderer may already have torn down its host.
  }
  for (const url of deck.cache.values()) URL.revokeObjectURL(url)
  deck.cache.clear()
  deck.order.length = 0
  docxThumbs.delete(deckId)
}

/** Per-deck counters for DOCX thumbnail cache and scheduling diagnostics. */
export function docxThumbnailPerf(deckId: string): DocxThumbnailPerf | null {
  const deck = docxThumbs.get(deckId)
  if (!deck) return null
  return {
    deckId,
    revision: deck.revision,
    hits: deck.perf.hits,
    misses: deck.perf.misses,
    renders: deck.perf.renders,
    aborted: deck.perf.aborted,
    cached: deck.cache.size,
    pending: deck.pending.size,
    lastRenderMs: deck.perf.lastRenderMs
  }
}

function notify(deckId: string): void {
  const set = listeners.get(deckId)
  if (!set) return
  for (const listener of [...set]) {
    try {
      listener()
    } catch {
      // A listener that throws must not keep the other mounted views stale.
    }
  }
}
