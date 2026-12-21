/**
 * Loading a deck for the react-pptx renderer.
 *
 * The native parser that used to live here is gone. What remains is the path the app
 * actually ships: read the archive once, hand it to the library's WASM parser, and keep
 * Luoying's own animation engine alongside by feeding it the raw OOXML the library
 * preserves.
 *
 * timingFromSourceXml is the seam, and it has nothing to do with the retired engine: the
 * library hands back slide.timing.sourceXml and slide.transition.sourceXml verbatim, and
 * parseAnimations / parseTriggers / parseTransition already understand that shape.
 * Wrapping it in a <p:sld> root is what lets those functions be reused rather than
 * rewritten.
 */

import type { AnimationStep, Size, SlideTransition, TriggerTrack } from './types'
import type { ParsedPresentation } from '@extend-ai/react-pptx'
import { parseAnimations, parseTriggers } from './animations'
import { parseTransition } from './transition'
import { HighlightScanner } from './highlight-scan'
import { loadTheme } from './colour'
import {
  applyTableFillReport,
  tableFillReport,
  tableFillReportFromDocument,
  tightenRowSpacing,
  type TableCellLike
} from './table-layout'
import { descendants, parseXml, resolveAlternateContent } from './xml'
import { platform } from '../../platform/api'

interface DeckSource {
  pptxUrl(deckId: string, partPath: string): string
}

/** One slide's animation metadata, recovered from the library's raw OOXML. */
export interface ReactPptxSlideTiming {
  steps: AnimationStep[]
  triggers: Record<string, TriggerTrack>
  transition?: SlideTransition
}

/** A deck loaded through react-pptx, with Luoying's animation metadata alongside. */
export interface LoadedReactPptxDeck {
  engine: 'react-pptx'
  /** Pass straight to ReactPptxViewer as source. */
  presentation: ParsedPresentation
  slideCount: number
  size: Size
  /** Per-slide timing, parsed from the library's own sourceXml. */
  timing: ReactPptxSlideTiming[]
  // The raw archive is deliberately not retained. Nothing reads it after loading, and a
  // real courseware deck can be 277 MB, so keeping a copy for the life of the tab would
  // hold that memory for no benefit.
  warnings: string[]
}

/**
 * Where a deck gets its bytes.
 *
 * parsePresentation wants a whole archive, and the host only serves individual parts:
 * pptx:// is a per-part reader and no command returns the file. Rather than invent one,
 * this takes the bytes from the caller — which in the app is the deck://…/raw route, and
 * in a test is a fixture. Returning null keeps the caller in control of that decision
 * instead of failing somewhere inside the library.
 */
export type ReactPptxSource = () => Promise<Uint8Array | ArrayBuffer | Blob | null>

/** EMU per CSS pixel: 914400 EMU per inch, 96 pixels per inch. */
const EMU_PER_PX = 914400 / 96

/**
 * The parser's own default input cap, in bytes.
 *
 * Kept as a floor rather than replaced: a small deck should still be rejected if the
 * read somehow returns far more than the file it came from.
 */
const DEFAULT_MAX_INPUT_BYTES = 100 * 1024 * 1024

/**
 * The input ceiling to give the parser for a deck of this size.
 *
 * The parser's own default is a flat 100 MB. That number is a guard against a runaway
 * download, not a property of the format: a real 277 MB classroom deck (embedded video
 * and three embedded font families) parses in about thirty seconds once the guard is
 * lifted, because the archive is read and the media is never decoded for playback.
 *
 * The floor stays at the parser's default so a small file that somehow reads back as
 * hundreds of megabytes is still refused, and the headroom is the file's own size so a
 * legitimate deck is never rejected for being what it is.
 */
export function parserInputLimit(byteLength: number): number {
  const size = Number.isFinite(byteLength) && byteLength > 0 ? byteLength : 0
  return Math.max(DEFAULT_MAX_INPUT_BYTES, size * 2)
}

/** Timings for one load pass, in milliseconds. */
export interface DeckLoadPhases {
  /** Time spent waiting for the raw archive bytes. */
  readMs: number
  /** Whole parsePresentation call, including the library's own input copy. */
  parseMs: number
  /** The library's measurement of its WASM parsing phase alone. */
  wasmParseMs: number
  /** Extracting per-slide animation and transition XML. */
  timingMs: number
  /** Reading table parts out of the archive and correcting unstyled tables. */
  tableRepairMs: number
}

/** The last measured load for a deck, for performance diagnostics and tests. */
export interface DeckPerfSample extends DeckLoadPhases {
  deckId: string
  totalMs: number
  bytes: number
  slides: number
}

const deckPerfSamples = new Map<string, DeckPerfSample>()

/** The latest load timings for a deck, or null before a load is measured. */
export function deckPerf(deckId: string): DeckPerfSample | null {
  const sample = deckPerfSamples.get(deckId)
  return sample ? { ...sample } : null
}

function nowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now()
}

function sourceByteLength(raw: Uint8Array | ArrayBuffer | Blob): number {
  if (raw instanceof Uint8Array) return raw.byteLength
  if (raw instanceof ArrayBuffer) return raw.byteLength
  return raw.size
}

/**
 * View the caller's bytes without making a second copy.
 *
 * The old path wrapped every non-Uint8Array input in a Blob and read it back into a
 * fresh Uint8Array. For an ArrayBuffer that copied a 277 MB deck before the parser's
 * own input copy; a view over the same buffer is free. A Blob has to be read once,
 * which is unavoidable, but not twice.
 */
async function asBytes(raw: Uint8Array | ArrayBuffer | Blob): Promise<Uint8Array> {
  if (raw instanceof Uint8Array) return raw
  if (raw instanceof ArrayBuffer) return new Uint8Array(raw)
  return new Uint8Array(await raw.arrayBuffer())
}

/** The theme parts a deck may carry, in the order worth trying. */
function themePaths(): string[] {
  const out: string[] = []
  for (let i = 1; i <= 4; i++) out.push('ppt/theme/theme' + i + '.xml')
  return out
}

/**
 * Parse the animation metadata for one slide out of the library's raw OOXML.
 *
 * react-pptx hands back the original <p:transition> and <p:timing> as strings, which is
 * the useful part: Luoying's engine already understands them, so nothing has to be
 * rewritten and the animation cannot drift from what the deck actually says.
 *
 * The elements are wrapped in a <p:sld> root because parseTransition, parseAnimations and
 * parseTriggers all expect a slide root and search it for descendants — the shape parser.ts
 * used to hand them. Wrapping is cheaper than changing three functions that are shared.
 *
 * A slide with no timing sourceXml has no animations, which is a normal slide rather than
 * an error.
 */
export function timingFromSourceXml(
  transitionXml: string | undefined,
  timingXml: string | undefined,
  slideSize: Size
): ReactPptxSlideTiming {
  const wrap = (inner: string): string =>
    '<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" ' +
    'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">' +
    inner +
    '</p:sld>'

  let transition: SlideTransition | undefined
  if (transitionXml) {
    const doc = parseXml(wrap(transitionXml))
    if (doc) transition = parseTransition(doc.documentElement)
  }

  let steps: AnimationStep[] = []
  let triggers: Record<string, TriggerTrack> = {}
  if (timingXml) {
    const doc = parseXml(wrap(timingXml))
    if (doc) {
      steps = parseAnimations(doc.documentElement, slideSize)
      triggers = parseTriggers(doc.documentElement, slideSize)
    }
  }

  return { steps, triggers, transition }
}

/**
 * The deck bytes for react-pptx, as served by the host.
 *
 * Resolved through the platform seam, like every other host URL, so a host that is not the
 * Tauri shell (the browser acceptance build) serves its own origin rather than a scheme
 * that only exists there.
 */
export function rawDeckUrl(deckId: string): string {
  return platform().rawDeckUrl(deckId)
}

/**
 * Fetch a deck's whole archive for the WASM parser.
 *
 * Returns null on any failure — a missing route, a non-200, an empty body. The caller
 * turns that into a message the user can act on; there is no second engine to fall back
 * to any more.
 */
export async function fetchRawDeck(deckId: string): Promise<Uint8Array | null> {
  return readRawDeck(deckId, null)
}

/**
 * How far the archive has arrived, in bytes.
 *
 * Reported from the response stream rather than as a percentage: the total is known from
 * Content-Length for a local file, so the reader can show a real fraction instead of a
 * bar that guesses. `total` is 0 when the length is not declared.
 */
export interface TransferProgress {
  received: number
  total: number
}

/**
 * How much of the archive one Range request asks for.
 *
 * A compromise: small enough that the bar moves while a large deck is read, large enough
 * that 277 MB is a few dozen requests rather than thousands of them.
 */
const CHUNK_BYTES = 8 * 1024 * 1024

/**
 * Read the archive, reporting how much of it has arrived.
 *
 * A 277 MB courseware deck takes long enough to read that a still bar reads as a hang.
 * Reading the body as a stream is what makes a real progress figure possible; the old
 * arrayBuffer() call could only report before and after.
 *
 * The stream is optional on purpose: a response without a body (or a host that does not
 * expose one) falls back to reading it whole, which is what every smaller deck does
 * anyway.
 */
export async function readRawDeck(
  deckId: string,
  onProgress: ((progress: TransferProgress) => void) | null
): Promise<Uint8Array | null> {
  try {
    // A single GET with no progress is what the app used to do, and for a 277 MB deck it
    // left the bar still for the whole read. Streaming the body would report real bytes,
    // but a WebView2 custom-protocol response does not always expose ReadableStream, and
    // when it does not the reader silently degrades to one read at the end.
    //
    // Range requests avoid both problems: the host already answers them (pdf.js needs
    // them), each chunk is a separate bounded read with a known total, and the fraction
    // is arithmetic rather than a guess.
    if (!onProgress) return await readWhole(deckId)

    // A bounded first window, not "bytes=0-": an open-ended range means "everything from
    // here", which the host answers with the whole file in one response and no progress.
    const first = await fetch(rawDeckUrl(deckId), {
      headers: { Range: 'bytes=0-' + (CHUNK_BYTES - 1) }
    })
    if (!first.ok) return null

    // A host that ignores Range answers 200 with the whole body, which is still correct:
    // it just cannot report progress part way through.
    if (first.status !== 206) {
      const buffer = await first.arrayBuffer()
      if (buffer.byteLength === 0) return null
      onProgress({ received: buffer.byteLength, total: buffer.byteLength })
      return new Uint8Array(buffer)
    }

    const total = totalFromContentRange(first.headers.get('content-range')) ?? 0
    if (total <= 0) {
      const buffer = await first.arrayBuffer()
      if (buffer.byteLength === 0) return null
      onProgress({ received: buffer.byteLength, total: buffer.byteLength })
      return new Uint8Array(buffer)
    }

    const out = new Uint8Array(total)
    let received = 0
    const firstBytes = new Uint8Array(await first.arrayBuffer())
    out.set(firstBytes.subarray(0, total), 0)
    received = Math.min(firstBytes.byteLength, total)
    onProgress({ received, total })

    // Read the rest in windows. The size is a compromise: small enough that the bar moves
    // often, large enough that a 277 MB deck is a few dozen requests rather than thousands.
    while (received < total) {
      const end = Math.min(total - 1, received + CHUNK_BYTES - 1)
      const response = await fetch(rawDeckUrl(deckId), {
        headers: { Range: 'bytes=' + received + '-' + end }
      })
      if (response.status !== 206) break
      const chunk = new Uint8Array(await response.arrayBuffer())
      if (chunk.byteLength === 0) break
      out.set(chunk.subarray(0, total - received), received)
      received += Math.min(chunk.byteLength, total - received)
      onProgress({ received, total })
    }
    // A short read is not a parseable archive, so it is reported as a failure rather than
    // handed on with zeros at the end.
    if (received < total) return null
    return out
  } catch {
    return null
  }
}

/** Read the archive in one request, for callers that report no progress. */
async function readWhole(deckId: string): Promise<Uint8Array | null> {
  try {
    const response = await fetch(rawDeckUrl(deckId))
    if (!response.ok) return null
    const buffer = await response.arrayBuffer()
    if (buffer.byteLength === 0) return null
    return new Uint8Array(buffer)
  } catch {
    return null
  }
}

/** The total size from a Content-Range header, or null when it is absent or unusable. */
function totalFromContentRange(value: string | null): number | null {
  if (!value) return null
  const slash = value.lastIndexOf('/')
  if (slash < 0) return null
  const total = Number(value.slice(slash + 1))
  return Number.isFinite(total) && total > 0 ? total : null
}

/**
 * Load a deck through react-pptx.
 *
 * Throws when the archive cannot be read or parsed. Prefer loadReactPptxDeck, which turns
 * every failure into a message; this stays for callers that already handle exceptions and
 * for tests that assert on the parsed shape.
 */
export async function loadWithReactPptx(
  source: ReactPptxSource,
  slideSize?: Size,
  onPhases?: (phases: DeckLoadPhases) => void
): Promise<LoadedReactPptxDeck | null> {
  const startedAt = nowMs()
  const raw = await source()
  const readMs = nowMs() - startedAt
  if (!raw) return null

  // Imported lazily: the package carries a WASM parser and a large font bundle, and a
  // session that never opens a deck should not pay for either.
  const { parsePresentation } = await import('@extend-ai/react-pptx')

  const bytes0 = await asBytes(raw)
  const bytes = bytes0

  // The parser's flat 100 MB default refused a real 277 MB classroom deck and reported it
  // as unparseable, which reads as a broken file. parserInputLimit explains the sizing;
  // here it is enough that the guard can no longer fire on a legitimate deck.
  let wasmParseMs = 0
  const parseStartedAt = nowMs()
  const presentation = await parsePresentation(bytes0, {
    maxInputBytes: parserInputLimit(bytes0.byteLength),
    onPerformanceMeasurement: (measurement) => {
      if (measurement.phase === 'wasm-parsing') wasmParseMs = measurement.durationMs
    }
  })
  const parseMs = nowMs() - parseStartedAt
  const slides = presentation.document.slides
  // The library reports the slide size in EMU; everything else in this app is in CSS
  // pixels at 96 DPI, so it is converted here rather than at each use.
  const size =
    slideSize && slideSize.width > 0 && slideSize.height > 0
      ? slideSize
      : {
          width: presentation.document.size.widthEmu / EMU_PER_PX,
          height: presentation.document.size.heightEmu / EMU_PER_PX
        }

  const timingStartedAt = nowMs()
  const timing = slides.map((slide) =>
    timingFromSourceXml(slide.transition?.sourceXml, slide.timing?.sourceXml, size)
  )
  const timingMs = nowMs() - timingStartedAt

  // The library synthesises a themed band palette for a table that carries no style id,
  // and paints it. A deck that states only borders then renders as a solid block. The
  // slide parts are read back out of the archive to tell those two cases apart.
  const repairStartedAt = nowMs()
  await repairTables(presentation.document.slides as unknown as ParsedSlideLike[], bytes)
  const tableRepairMs = nowMs() - repairStartedAt

  onPhases?.({ readMs, parseMs, wasmParseMs, timingMs, tableRepairMs })

  return {
    engine: 'react-pptx',
    presentation,
    slideCount: slides.length,
    size,
    timing,
    warnings: presentation.warnings.map((w) => w.message)
  }
}

/* ------------------------------------------------------------ table repair */

/**
 * Re-read the slide parts and undo the fill the library invented for unstyled tables.
 *
 * The library's model has no record of whether a cell's fill came from the deck or from
 * the parser's own band palette — by the time a node reaches the renderer the two are
 * indistinguishable. The OOXML still knows, so the slide part is read and each table
 * checked against its source.
 *
 * Two things keep this cheap. Nothing is unzipped at all unless some slide actually has a
 * table, which is most decks never; and when one does, only the table-carrying slide
 * parts are inflated, in a single archive walk, rather than the whole archive. A 62-page
 * deck with a single table costs one entry instead of eight megabytes of inflate work.
 *
 * Every step is best-effort. A deck whose part cannot be read has already parsed, so the
 * only consequence of giving up is the pre-existing appearance; throwing would turn a
 * cosmetic defect into a failed open.
 */
async function repairTables(slides: ParsedSlideLike[], bytes: Uint8Array): Promise<void> {
  // The tables that need checking, grouped by the part they came from.
  const byPart = new Map<string, ParsedNodeLike[]>()
  for (const slide of slides) {
    const nodes = slide.nodes ?? []
    if (!nodes.some(hasTable)) continue
    const partPath = slide.sourcePart
    if (!partPath) continue
    const list = byPart.get(partPath) ?? []
    list.push(...nodes)
    byPart.set(partPath, list)
  }
  if (byPart.size === 0) return

  // Inflate every table-carrying part in one archive walk. This used to call unzipSync
  // once per part, and each call re-read the central directory and allocated its entry
  // table; on a large archive with tables on several slides that was repeated work.
  const parts = await readParts(bytes, [...byPart.keys()])
  for (const [partPath, nodes] of byPart) {
    const xml = parts.get(partPath)
    if (!xml) continue

    // The document is parsed once per part and indexed by table id.
    //
    // tableFillReport used to re-parse the whole slide XML for every table on it. A slide
    // with four tables therefore inflated and parsed its part four times, which is real
    // time on a part with embedded media. One parse, then look each table up.
    const tables = tablesById(xml)

    walkTables(nodes, (node) => {
      const id = node.id
      if (!id) return
      const report = tables.get(id) ?? null
      if (!report || report.unfilled.length === 0) return
      applyTableFillReport(node, report)
      // Line spacing is only touched for a table this pass already recognised as
      // unstyled: a styled table's row heights account for its style's own spacing.
      tightenRowSpacing(node, node.rowHeights, node.columnWidths)
    })
  }
}

/**
 * Every table's fill report in one part, keyed by the table's cNvPr id.
 *
 * Reads the part once. A slide can carry several tables, and the old per-table path
 * inflated and parsed the same XML for each of them.
 */
function tablesById(xml: string): Map<string, ReturnType<typeof tableFillReport> & {}> {
  const out = new Map<string, ReturnType<typeof tableFillReport> & {}>()
  const doc = parseXml(xml)
  if (!doc) return out
  // One branch per shape before anything is indexed, so a table that exists in both a
  // Choice and its Fallback is seen once.
  resolveAlternateContent(doc)
  for (const table of descendants(doc.documentElement, 'tbl')) {
    // A table's id lives on the non-visual properties of the graphic frame that holds it,
    // so the report is built from the whole part and cached by that id.
    const id = tableIdOf(table)
    if (!id || out.has(id)) continue
    // From the document parsed above, not from the XML text: a slide with four tables used
    // to parse itself four times.
    const report = tableFillReportFromDocument(doc, id)
    if (report) out.set(id, report)
  }
  return out
}

/**
 * The cNvPr id that identifies the graphic frame holding a table.
 *
 * The id is not an ancestor of the table: a graphicFrame carries a nvGraphicFramePr, and
 * the cNvPr lives inside that, as a sibling branch of the table rather than above it. Climbing
 * from the table upwards therefore found nothing on any deck — measured against the seven
 * courseware archives, 0 of 31 tables were identified, so every table repair silently did
 * nothing. The frame is found first, then the id inside it.
 */
function tableIdOf(table: Element): string | null {
  let node: Element | null = table
  while (node && node.localName !== 'graphicFrame') node = node.parentElement
  if (!node) return null
  const props = node.getElementsByTagNameNS('*', 'nvGraphicFramePr')[0] ?? node
  const id = props.getElementsByTagNameNS('*', 'cNvPr')[0]?.getAttribute('id')
  return id ?? null
}

/**
 * Extract a set of parts from the archive as text in one pass.
 *
 * fflate's unzipSync reads the central directory and inflates only the entries the filter
 * accepts. Calling it per slide part walked that directory once per table-carrying slide
 * and allocated a fresh result object each time; one call for all wanted parts does that
 * work once. Missing or unreadable parts are simply absent from the result, which the
 * caller treats as "leave the deck as parsed".
 */
async function readParts(
  bytes: Uint8Array,
  partPaths: readonly string[]
): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  if (partPaths.length === 0) return out
  try {
    // Loaded on demand: only a deck that actually carries a table reaches this, and a
    // session that opens none should not pay for an inflate library.
    const { unzipSync } = await import('fflate')
    const wanted = new Map<string, string>()
    for (const partPath of partPaths) {
      wanted.set(partPath.replace(/\\/g, '/'), partPath)
    }
    const files = unzipSync(bytes, {
      filter: (file: { name: string }) => wanted.has(file.name.replace(/\\/g, '/'))
    })
    const decoder = new TextDecoder()
    for (const [name, data] of Object.entries(files)) {
      const original = wanted.get(name.replace(/\\/g, '/'))
      if (original && data) out.set(original, decoder.decode(data))
    }
  } catch {
    // Leave the result empty; the deck stays as parsed.
  }
  return out
}

/** The fields of a parsed slide this module reads. */
interface ParsedSlideLike {
  sourcePart?: string
  nodes?: ParsedNodeLike[]
}

/** The fields of a parsed node this module reads. */
interface ParsedNodeLike {
  type?: string
  id?: string
  rows?: TableCellLike[][]
  rowHeights?: number[]
  columnWidths?: number[]
  children?: ParsedNodeLike[]
}

/** True when the node is a table. */
function hasTable(node: ParsedNodeLike): boolean {
  if (node.type === 'table') return true
  return (node.children ?? []).some(hasTable)
}

/** Visit every table in a node tree, including the ones inside groups. */
function walkTables(nodes: ParsedNodeLike[], visit: (node: ParsedNodeLike) => void): void {
  for (const node of nodes) {
    if (node.type === 'table') visit(node)
    if (node.children) walkTables(node.children, visit)
  }
}


/** What loadReactPptxDeck produced, including the reason when it produced nothing. */
export interface DeckLoadResult {
  /** Null when the deck could not be parsed at all. */
  deck: LoadedReactPptxDeck | null
  /**
   * Why loading failed, in words the user can act on.
   *
   * Set only when deck is null. The UI shows this instead of a blank stage, which is the
   * only failure exit now that the native engine is gone.
   */
  error?: string
  /** True when the bytes arrived but the parser rejected them. */
  parseFailed?: boolean
  /** Lazily reads run-level highlights, which the library does not parse. */
  highlights?: HighlightScanner
}

/**
 * Load a deck, converting every failure into a message the user can act on.
 *
 * This is the only load path now. The native engine used to be the fallback when
 * react-pptx failed; with it gone, a failure has to say what happened and what to do,
 * because the alternative is a blank stage with nothing on it.
 */
export async function loadReactPptxDeck(
  deckId: string,
  slideSize: Size,
  api: DeckSource,
  source: ReactPptxSource = () => fetchRawDeck(deckId)
): Promise<DeckLoadResult> {
  const startedAt = nowMs()
  let raw: Uint8Array | ArrayBuffer | Blob | null
  try {
    raw = await source()
  } catch {
    raw = null
  }
  const readMs = nowMs() - startedAt
  if (!raw) {
    return {
      deck: null,
      error:
        '无法读取该演示文稿的文件数据。\n\n请确认文件没有被移动或删除，然后重新打开。' +
        '如果文件在其他程序中打开着，先关闭它再试。'
    }
  }

  let loaded: LoadedReactPptxDeck | null = null
  let detail = ''
  let phases: DeckLoadPhases | null = null
  try {
    loaded = await loadWithReactPptx(async () => raw, slideSize, (next) => {
      phases = next
    })
  } catch (error) {
    detail = error instanceof Error ? error.message : String(error)
  }

  if (!loaded) {
    // A size refusal is not a broken file, and telling the user to re-save it would send
    // them to fix something that is not wrong.
    const oversize = /exceeds the \d+ MB input limit|resource limit exceeded/i.test(detail)
    return {
      deck: null,
      parseFailed: true,
      error: oversize
        ? '该演示文稿体积过大，超出了当前解析器的上限。\n\n' +
          '可以先用 PowerPoint 打开，压缩内嵌的视频或图片后再试。' +
          (detail ? '\n\n技术细节：' + detail : '')
        : '该演示文稿无法解析，可能是文件已损坏、设置了密码，或使用了本版本暂不支持的格式。\n\n' +
          '请用 PowerPoint 打开它，选择「文件 → 另存为」，存成一份新的 .pptx 后再试。' +
          (detail ? '\n\n技术细节：' + detail : '')
    }
  }

  // One sample per load. Parse, timing extraction and table repair were separate
  // synchronous phases; keeping them apart is what tells a slow parse from a slow table
  // pass on a real deck. Collection stays in memory and costs a few numbers.
  const measured = phases as DeckLoadPhases | null
  deckPerfSamples.set(deckId, {
    deckId,
    readMs,
    parseMs: measured?.parseMs ?? 0,
    wasmParseMs: measured?.wasmParseMs ?? 0,
    timingMs: measured?.timingMs ?? 0,
    tableRepairMs: measured?.tableRepairMs ?? 0,
    totalMs: nowMs() - startedAt,
    bytes: sourceByteLength(raw),
    slides: loaded.slideCount
  })

  // Highlights are read from the slide parts, which the library does not do: it drops
  // a:highlight entirely, so white text on a highlight would render white on white.
  const highlights = new HighlightScanner(
    deckId,
    await loadTheme({
      readText: async (partPath) => {
        try {
          const response = await fetch(api.pptxUrl(deckId, partPath))
          return response.ok ? await response.text() : null
        } catch {
          return null
        }
      },
      themePaths: themePaths()
    }),
    async (url) => {
      try {
        const response = await fetch(url)
        return response.ok ? await response.text() : null
      } catch {
        return null
      }
    },
    (id, part) => api.pptxUrl(id, part)
  )

  return { deck: loaded, highlights }
}
