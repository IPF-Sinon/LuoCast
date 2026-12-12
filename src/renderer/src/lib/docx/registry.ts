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
 */

import { parseDocxForViewer, resolveDocumentLayout } from '@extend-ai/react-docx'
import type { DocModel, ParsedDocxDocument } from '@extend-ai/react-docx'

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
}

const parsedWork = new Map<string, Promise<ParsedDocxDocument | null>>()
const prepareWork = new Map<string, Promise<PreparedDocx | null>>()
const ready = new Map<string, PreparedDocx>()
const listeners = new Map<string, Set<() => void>>()

const EMPTY_PAGE = { width: 794, height: 1123 }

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
  api: DocxSource
): Promise<ParsedDocxDocument | null> {
  const cached = parsedWork.get(deckId)
  if (cached) return cached
  const work = (async () => {
    const bytes = await readDeckBytes(api, deckId)
    if (!bytes) return null
    try {
      // Yield once before the parse so the "正在解析文档结构…" the caller just wrote is
      // actually on screen. Without this the whole parse ran inside the same task that set
      // the message, and the window showed the previous frame until it finished — which is
      // exactly the "the window is fullscreen but nothing changes until the DOCX is parsed"
      // report.
      await yieldToPaint()
      return await parseDocxForViewer(bytes, {
        // The package's import worker is a separate script; a desktop webview served
        // from tauri:// may refuse it. Parsing once on the main thread keeps the
        // offline build deterministic, and the session cache means it happens once
        // per document rather than once per mounted page.
        // Parsing on the main thread froze the whole window on a several-thousand-entry
        // document: the layout is one long synchronous pass. A worker keeps the UI alive;
        // the fallback only matters where no worker exists (tests).
        useWorker: true
      })
    } catch {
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

/** The prepared document, if preparing has finished. */
export function preparedDocx(deckId: string): PreparedDocx | null {
  return ready.get(deckId) ?? null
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
  onStage?.('parse')
  const work = parseDocx(deckId, api)
    .then(async (parsed) => {
      if (!parsed) return null
      // Pagination is one long synchronous pass on the main thread. Let the frame paint
      // first, so the window shows what it is doing instead of a frozen blank page while
      // it runs — the same wait, but explained.
      onStage?.('layout')
      await yieldToPaint()
      return describe(deckId, parsed)
    })
    .then((prepared) => {
      if (prepared) {
        ready.set(deckId, prepared)
        notify(deckId)
      }
      return prepared
    })
    .catch(() => null)
  prepareWork.set(deckId, work)
  return work
}

/** Forget a document, so a reopened file is re-read rather than served stale. */
export function forgetDocx(deckId: string): void {
  parsedWork.delete(deckId)
  prepareWork.delete(deckId)
  ready.delete(deckId)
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
export function notePageCount(deckId: string, pageCount: number): void {
  const current = ready.get(deckId)
  if (!current) return
  const count = Math.max(1, Math.floor(pageCount))
  if (count === current.pages.length) return

  const fallback = current.pageSizes[0] ?? EMPTY_PAGE
  const pageSizes = Array.from({ length: count }, (_, index) => current.pageSizes[index] ?? fallback)
  ready.set(deckId, {
    ...current,
    pages: Array.from({ length: count }, (_, index) => ({ index })),
    pageSizes
  })
  notify(deckId)
}

/** Build the prepared view from a parsed document. */
function describe(deckId: string, parsed: ParsedDocxDocument): PreparedDocx {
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
    parsed,
    document: {
      hasComplexObjects: hasUndrawableContent(model),
      pageSize: { width: layout.width, height: layout.height }
    },
    pages: Array.from({ length: pageCount }, (_, index) => ({ index })),
    pageSizes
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
