/**
 * One shared thumbnail renderer per deck, with visible-first scheduling.
 *
 * Every thumbnail used to mount a full ReactPptxViewer of its own. Opening a deck therefore
 * built a viewer per visible rail row plus the one on the stage, and each of those ran its
 * own render pipeline before anything appeared — which is part of why a large deck took so
 * long to open. The library already provides a thumbnail renderer that shares the parsed
 * presentation and renders one page at a time, so this keeps one per deck and hands back
 * cached images.
 *
 * Three details matter for a large deck:
 *
 * - The cache key carries a revision derived from the presentation object, so reopening a
 *   deck under the same id can never hand back the previous parse's pixels. The renderer
 *   and every URL are discarded when the revision changes.
 * - Requests are queued here, not straight into the library's FIFO. The rail asks for the
 *   active page first and then its neighbours; scrolling away aborts queued work that has
 *   no waiters left, so stale rows cannot starve the page the reader is actually on. An
 *   in-flight render is bounded by the renderer's concurrency and completes into the cache
 *   instead of being thrown away mid-raster.
 * - Counters for hits, misses, renders and abandoned requests are kept per deck for
 *   performance diagnostics and regression tests. They are cheap and never change
 *   behaviour.
 *
 * The cache is bounded and evicts oldest-first: a 67-page deck at rail width is a few
 * megabytes, but nothing here should grow without limit for the life of a tab.
 */

import {
  createPptxThumbnailRenderer,
  type ParsedPresentation,
  type PptxThumbnailRenderer
} from '@extend-ai/react-pptx'

interface ThumbTask {
  key: string
  slideIndex: number
  widthPx: number
  /** Lower runs first; the active page is 0 and visible neighbours their distance. */
  priority: number
  seq: number
  state: 'queued' | 'running' | 'done'
  /** How many live callers still want this render. */
  waiters: number
  resolve: (url: string | null) => void
  promise: Promise<string | null>
}

export interface SlideThumbnailOptions {
  /** Lower runs first; the active page passes 0. */
  priority?: number
  /** Dropped while still queued when the caller unmounts or scrolls away. */
  signal?: AbortSignal
}

/** A snapshot of one deck's thumbnail work, for diagnostics and tests. */
export interface ThumbnailPerf {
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

interface DeckThumbs {
  presentation: ParsedPresentation
  revision: number
  renderer: PptxThumbnailRenderer
  cache: Map<string, string>
  order: string[]
  pending: Map<string, ThumbTask>
  queue: ThumbTask[]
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

const decks = new Map<string, DeckThumbs>()

/** How many rendered thumbnails to keep per deck. */
const CAPACITY = 48
/** Matches the renderer's own concurrency: two at a time, never a fight with the stage. */
const CONCURRENCY = 2

let nextRevision = 1
let nextTaskSeq = 1
const presentationRevisions = new WeakMap<object, number>()

/**
 * A stable revision for one presentation instance.
 *
 * The parsed presentation is an immutable snapshot; a re-parse produces a new object. A
 * WeakMap lets the old snapshot be collected while still giving every cache key a value
 * that changes exactly when the pixels could change. That is the revision the cache key
 * needs, without touching the shared TabItem shape.
 */
function revisionOf(presentation: object): number {
  const known = presentationRevisions.get(presentation)
  if (known !== undefined) return known
  const revision = nextRevision++
  presentationRevisions.set(presentation, revision)
  return revision
}

/**
 * The width to rasterise at, in device pixels.
 *
 * The rail asks for a CSS width. Rendering that at a pixel ratio of 1 gives an image with
 * half the detail the screen can show on a 2x display, which is what made every thumbnail
 * look soft. The ratio is baked into the requested width and the image is drawn back at the
 * CSS size, so the rail is sharp without the caller having to know about DPI.
 */
function renderWidth(cssWidth: number): number {
  const ratio = Math.min(3, Math.max(1, Math.round((globalThis.devicePixelRatio || 1) * 2) / 2))
  // Rounded to a 16px bucket so a resize does not re-render every page for a two-pixel
  // difference, and so the cache key stays stable.
  return Math.max(48, Math.round((cssWidth * ratio) / 16) * 16)
}

function nowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now()
}

function objectUrl(blob: Blob): string | null {
  try {
    return URL.createObjectURL(blob)
  } catch {
    return null
  }
}

function cacheKey(revision: number, slideIndex: number, width: number): string {
  return revision + ':' + slideIndex + ':' + width
}

function store(deck: DeckThumbs, key: string, url: string): void {
  const previous = deck.cache.get(key)
  if (previous && previous !== url) URL.revokeObjectURL(previous)
  deck.cache.set(key, url)
  const existing = deck.order.indexOf(key)
  if (existing >= 0) deck.order.splice(existing, 1)
  deck.order.push(key)
  while (deck.order.length > CAPACITY) {
    const oldest = deck.order.shift()
    if (oldest === undefined) break
    if (oldest === key) continue
    const stale = deck.cache.get(oldest)
    deck.cache.delete(oldest)
    if (stale) URL.revokeObjectURL(stale)
  }
}

function removeFromQueue(queue: ThumbTask[], task: ThumbTask): void {
  const index = queue.indexOf(task)
  if (index >= 0) queue.splice(index, 1)
}

function schedulePump(deck: DeckThumbs): void {
  if (deck.pumpScheduled || deck.disposed) return
  deck.pumpScheduled = true
  const run = (): void => {
    deck.pumpScheduled = false
    pump(deck)
  }
  // Batch the requests from one React commit before choosing what to render, so the
  // active page's priority is visible before the first request starts.
  if (typeof queueMicrotask === 'function') queueMicrotask(run)
  else Promise.resolve().then(run)
}

function pump(deck: DeckThumbs): void {
  if (deck.disposed) return
  while (deck.running < CONCURRENCY && deck.queue.length > 0) {
    deck.queue.sort((a, b) => a.priority - b.priority || a.seq - b.seq)
    const task = deck.queue.shift()
    if (!task || task.state !== 'queued') continue
    task.state = 'running'
    deck.running += 1
    void runTask(deck, task)
  }
}

async function runTask(deck: DeckThumbs, task: ThumbTask): Promise<void> {
  const startedAt = nowMs()
  let url: string | null = null
  try {
    const result = await deck.renderer.renderSlide(task.slideIndex, {
      output: 'blob',
      maxWidth: task.widthPx,
      pixelRatio: 1
    })
    if (!deck.disposed) {
      const next = objectUrl(result.data as Blob)
      if (next) {
        url = next
        store(deck, task.key, next)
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
    pump(deck)
  }
}

function attachWaiter(deck: DeckThumbs, task: ThumbTask, signal?: AbortSignal): void {
  task.waiters += 1
  if (!signal) return
  if (signal.aborted) {
    dropWaiter(deck, task)
    return
  }
  signal.addEventListener('abort', () => dropWaiter(deck, task), { once: true })
}

function dropWaiter(deck: DeckThumbs, task: ThumbTask): void {
  if (task.state === 'done') return
  task.waiters -= 1
  if (task.waiters > 0) return
  // No live caller wants this page any more. Only queued work is dropped; a request
  // already in the renderer finishes so its result can still be cached.
  if (task.state === 'queued') {
    task.state = 'done'
    deck.pending.delete(task.key)
    removeFromQueue(deck.queue, task)
    deck.perf.aborted += 1
    task.resolve(null)
    schedulePump(deck)
  }
}

function ensureDeck(deckId: string, presentation: ParsedPresentation): DeckThumbs | null {
  const revision = revisionOf(presentation)
  let deck = decks.get(deckId)
  if (deck && (deck.presentation !== presentation || deck.revision !== revision)) {
    disposeDeck(deck)
    decks.delete(deckId)
    deck = undefined
  }
  if (!deck) {
    const perf = { hits: 0, misses: 0, renders: 0, aborted: 0, lastRenderMs: 0 }
    let renderer: PptxThumbnailRenderer
    try {
      renderer = createPptxThumbnailRenderer(presentation, {
        // Two at a time: enough to fill a rail quickly without competing with the page the
        // presenter is actually looking at.
        concurrency: 2,
        onPerformanceMeasurement: (measurement) => {
          if (measurement.phase === 'slide-dom-svg-rendering') {
            perf.lastRenderMs = measurement.durationMs
          }
        }
      })
    } catch {
      return null
    }
    deck = {
      presentation,
      revision,
      renderer,
      cache: new Map(),
      order: [],
      pending: new Map(),
      queue: [],
      running: 0,
      disposed: false,
      pumpScheduled: false,
      perf
    }
    decks.set(deckId, deck)
  }
  return deck
}

function requestThumbnail(
  deck: DeckThumbs,
  key: string,
  slideIndex: number,
  widthPx: number,
  options: SlideThumbnailOptions
): Promise<string | null> {
  if (deck.disposed) return Promise.resolve(null)
  if (options.signal?.aborted) return Promise.resolve(null)

  const cached = deck.cache.get(key)
  if (cached) {
    deck.perf.hits += 1
    return Promise.resolve(cached)
  }
  const pending = deck.pending.get(key)
  if (pending) {
    attachWaiter(deck, pending, options.signal)
    return pending.promise
  }

  let resolveTask!: (url: string | null) => void
  const promise = new Promise<string | null>((resolve) => {
    resolveTask = resolve
  })
  const task: ThumbTask = {
    key,
    slideIndex,
    widthPx,
    priority: options.priority ?? 0,
    seq: nextTaskSeq++,
    state: 'queued',
    waiters: 0,
    resolve: resolveTask,
    promise
  }
  deck.pending.set(key, task)
  deck.perf.misses += 1
  attachWaiter(deck, task, options.signal)
  if (task.state === 'queued') {
    deck.queue.push(task)
    schedulePump(deck)
  }
  return promise
}

/**
 * The thumbnail for one slide, as an object URL, or null when it cannot be drawn.
 *
 * Resolves from the cache when the page has already been rendered at this width. Concurrent
 * requests for the same page share one render rather than starting two.
 */
export function slideThumbnail(
  deckId: string,
  presentation: ParsedPresentation,
  slideIndex: number,
  width: number,
  options: SlideThumbnailOptions = {}
): Promise<string | null> {
  const deck = ensureDeck(deckId, presentation)
  if (!deck) return Promise.resolve(null)
  // The revision is part of the key, not just the deck id: a reopened deck parses to a
  // new presentation under the same id and must not inherit the old pixels.
  const key = cacheKey(deck.revision, slideIndex, renderWidth(width))
  return requestThumbnail(deck, key, slideIndex, renderWidth(width), options)
}

function disposeDeck(deck: DeckThumbs): void {
  if (deck.disposed) return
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
    deck.renderer.destroy()
  } catch {
    // The renderer may already have been torn down by the host.
  }
  for (const url of deck.cache.values()) URL.revokeObjectURL(url)
  deck.cache.clear()
  deck.order.length = 0
}

/** Drop a deck's renderer and every image it made. */
export function forgetThumbnails(deckId: string): void {
  const deck = decks.get(deckId)
  if (!deck) return
  disposeDeck(deck)
  decks.delete(deckId)
}

/** Per-deck counters for cache and scheduling diagnostics. */
export function thumbnailPerf(deckId: string): ThumbnailPerf | null {
  const deck = decks.get(deckId)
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
