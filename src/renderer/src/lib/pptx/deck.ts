/**
 * Native deck loader.
 *
 * Turns the slide list the main process indexed into renderable slides. Parsing is
 * lazy: the first slide is parsed immediately so the preview has something to show,
 * and the rest are parsed on demand as the presenter reaches them.
 */

import type {
  AnimationStep,
  NativeDeck,
  Size,
  SlideModel,
  SlideTransition,
  TriggerTrack
} from './types'
import type { ParsedPresentation } from '@extend-ai/react-pptx'
import { loadTheme, parseSlide, type SlideLoadContext } from './parser'
import { parseLevelStyles, parseTxStyles, type LevelStyles, type MasterTextStyles } from './text-style'
import { first } from './xml'
import { parseRelationships, resolvePartTarget } from './rels'
import { parseAnimations, parseTriggers } from './animations'
import { parseTransition } from './transition'
import { HighlightScanner } from './highlight-scan'
import { parseXml } from './xml'

interface DeckSource {
  pptxUrl(deckId: string, partPath: string): string
}

export interface LoadedNativeDeck extends NativeDeck {
  /** Cached slides, keyed by zero-based index. */
  slides: Array<SlideModel | null>
  theme: Awaited<ReturnType<typeof loadTheme>>
  /** Parse one slide, reusing the cache. */
  loadSlide(index: number): Promise<SlideModel | null>
}

/**
 * Read the deck's master text styles.
 *
 * The master is named by the first layout's relationships, which is the only path
 * from a deck to it without walking the whole archive. A deck that has no master,
 * or a master with no p:txStyles, resolves to undefined and every slide then falls
 * back to its own properties.
 */
async function loadMasterTextStyles(
  readText: (part: string) => Promise<string | null>
): Promise<MasterTextStyles | undefined> {
  for (let index = 1; index <= 4; index++) {
    const layoutPath = 'ppt/slideLayouts/slideLayout' + index + '.xml'
    const relsXml = await readText('ppt/slideLayouts/_rels/slideLayout' + index + '.xml.rels')
    if (!relsXml) continue
    const masterTarget = Array.from(parseRelationships(relsXml).values()).find((rel) =>
      rel.type.endsWith('/slideMaster')
    )
    if (!masterTarget) continue
    const masterPath = resolvePartTarget(layoutPath, masterTarget.target)
    const xml = await readText(masterPath)
    if (!xml) continue
    const doc = parseXml(xml)
    if (doc) return parseTxStyles(doc.documentElement)
  }
  return undefined
}

/**
 * Read the deck's p:defaultTextStyle from presentation.xml.
 *
 * This is the deck-wide default: PowerPoint writes the body size and the Latin and East
 * Asian typefaces here once, and every shape without a more specific source uses them.
 * A deck that has no defaultTextStyle, or no presentation part, resolves to undefined and
 * the built-in fallback applies as before.
 */
async function loadDefaultTextStyle(
  readText: (part: string) => Promise<string | null>
): Promise<LevelStyles | undefined> {
  const xml = await readText('ppt/presentation.xml')
  if (!xml) return undefined
  const doc = parseXml(xml)
  if (!doc) return undefined
  return parseLevelStyles(first(doc.documentElement, 'defaultTextStyle'))
}

/** Theme parts live under ppt/theme; the index does not carry them for slides. */
async function resolveThemePath(readText: (p: string) => Promise<string | null>): Promise<string[]> {
  const candidates: string[] = []
  // The presentation relationships name the real theme, but theme1 is the norm.
  for (let i = 1; i <= 4; i++) candidates.push('ppt/theme/theme' + i + '.xml')
  const found: string[] = []
  for (const path of candidates) {
    if (await readText(path)) found.push(path)
  }
  return found.length > 0 ? found : ['ppt/theme/theme1.xml']
}

/**
 * Load a deck: read the theme, then parse slide 1.
 *
 * `slidePaths` come from the main-process index, so the renderer never has to walk
 * the archive itself.
 */
export async function loadNativeDeck(
  deckId: string,
  slidePaths: string[],
  slideSize: { width: number; height: number },
  api: DeckSource
): Promise<LoadedNativeDeck> {
  const readText = async (partPath: string): Promise<string | null> => {
    try {
      const response = await fetch(api.pptxUrl(deckId, partPath))
      if (!response.ok) return null
      return await response.text()
    } catch {
      return null
    }
  }

  const themePaths = await resolveThemePath(readText)
  const theme = await loadTheme({ readText, themePaths })

  const slides: Array<SlideModel | null> = new Array(slidePaths.length).fill(null)
  let hasComplex = false

  const ctx: SlideLoadContext = {
    deckId,
    theme,
    readText,
    // Passed through so images use the same host-served URL as the parts.
    pptxUrl: (id, part) => api.pptxUrl(id, part),
    slideSize,
    // Resolved once for the deck rather than once per slide: every slide inherits
    // from the same master, and re-reading it for a 62 page deck is 62 fetches of
    // the same part for the same answer.
    masterTextStyles: await loadMasterTextStyles(readText),
    defaultTextStyle: await loadDefaultTextStyle(readText)
  }

  const loadSlide = async (index: number): Promise<SlideModel | null> => {
    if (index < 0 || index >= slidePaths.length) return null
    const cached = slides[index]
    if (cached) return cached
    const model = await parseSlide(ctx, slidePaths[index], index)
    slides[index] = model
    if (model?.hasComplexObjects) hasComplex = true
    return model
  }

  // Parse the first slide now; everything else waits until it is needed.
  await loadSlide(0)

  return {
    deckId,
    size: slideSize,
    slideCount: slidePaths.length,
    slidePaths,
    hasComplexObjects: hasComplex || slides.some((s) => s?.hasComplexObjects === true),
    slides,
    theme,
    loadSlide
  }
}
/** What loadDeckForSettings produced, and which engine actually served it. */
export interface DeckForSettings {
  /** The engine that ended up rendering. Not necessarily the one requested. */
  engine: PptxEngine
  /** Present for both engines: the native model is what the overlay drives. */
  native: LoadedNativeDeck
  /** Present only when the react-pptx engine succeeded. */
  parsed?: ParsedPresentation
  /** Per-slide timing from the library's raw OOXML, when react-pptx is in use. */
  timing?: ReactPptxSlideTiming[]
  /**
   * Why the react-pptx attempt was abandoned, when it was.
   *
   * Surfaced rather than swallowed: a user who turned the engine on and silently got the
   * native one has no way to tell whether the setting worked.
   */
  fallbackReason?: string
  /**
   * Lazily reads run-level highlights for the react-pptx engine.
   *
   * Created here because this is the only place that holds the deck id, the theme and a
   * way to read parts together. The library drops a:highlight, so without this a deck
   * that sets white text on a highlight renders it invisible.
   */
  highlights?: HighlightScanner
}

/** The deck bytes for react-pptx, as served by the host. */
export function rawDeckUrl(deckId: string): string {
  return 'http://deck.localhost/' + deckId + '/raw'
}

/**
 * Fetch a deck's whole archive for the WASM parser.
 *
 * Returns null on any failure — a missing route, a non-200, an empty body. The caller
 * falls back to the native engine rather than showing an error page, because a rendering
 * preference must never cost the user their document.
 */
export async function fetchRawDeck(deckId: string): Promise<Uint8Array | null> {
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

/**
 * Load a deck with whichever engine the settings ask for.
 *
 * The native load always happens: it is what every caller already renders, and it is the
 * fallback if react-pptx cannot parse the archive. Only the extra parse is conditional,
 * so choosing react-pptx costs one more parse rather than a different code path that
 * might fail in ways the native one does not.
 *
 * Default is native. react-pptx has known gaps — run highlights are dropped and the
 * flipped-text handling is our own patch on top — so it stays opt-in until a real deck
 * has been compared page by page.
 */
export async function loadDeckForSettings(
  engine: PptxEngine | undefined,
  deckId: string,
  slidePaths: string[],
  slideSize: Size,
  api: DeckSource,
  source: ReactPptxSource = () => fetchRawDeck(deckId)
): Promise<DeckForSettings> {
  const native = await loadNativeDeck(deckId, slidePaths, slideSize, api)
  const highlights = new HighlightScanner(
    deckId,
    native.theme,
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

  const wanted: PptxEngine = engine === 'react-pptx' ? 'react-pptx' : 'native'
  if (wanted === 'native') return { engine: 'native', native, highlights }

  try {
    const loaded = await loadWithReactPptx(source, slideSize)
    if (!loaded) {
      return { engine: 'native', native, fallbackReason: '无法读取演示文稿原始数据' }
    }
    return {
      engine: 'react-pptx',
      native,
      parsed: loaded.presentation,
      timing: loaded.timing,
      highlights
    }
  } catch (error) {
    // Any failure inside the library — a WASM init problem, a format it rejects, a
    // corrupt archive — lands here. The deck still opens, just with the other engine.
    return {
      engine: 'native',
      native,
      fallbackReason: error instanceof Error ? error.message : String(error)
    }
  }
}

/**
 * ------------------------------------------------------------------ react-pptx
 *
 * A second loading path, kept beside loadNativeDeck rather than replacing it.
 *
 * The native engine is the result of a dozen rounds of fixing specific pages; the
 * library has known gaps of its own (no run highlight, mirrored text inside a flip, its
 * own font fallbacks). Being able to put both on the same slide and compare is the whole
 * reason this exists, so neither may be removed until a real deck has been checked page
 * by page.
 */

/** Which renderer draws a deck. */
export type PptxEngine = 'native' | 'react-pptx'

/** EMU per CSS pixel: 914400 EMU per inch, 96 pixels per inch. */
const EMU_PER_PX = 914400 / 96

/**
 * Where a react-pptx deck gets its bytes.
 *
 * parsePresentation wants a whole archive, and the host only serves individual parts:
 * pptx:// is a per-part reader, there is no asset protocol, and no command returns the
 * file. Rather than invent one, this takes the bytes from the caller — which in the app
 * is the deck file the user opened, and in a test is a fixture. Returning null keeps the
 * caller in control of that decision instead of failing somewhere inside the library.
 */
export type ReactPptxSource = () => Promise<Uint8Array | ArrayBuffer | Blob | null>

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
  /**
   * The raw bytes, once read.
   *
   * Kept so a second render (a thumbnail, a comparison view) does not re-fetch, and so
   * the caller can see whether the source produced anything at all.
   */
  bytes?: Uint8Array
  warnings: string[]
}

/**
 * Parse the animation metadata for one slide out of the library's raw OOXML.
 *
 * react-pptx hands back the original <p:transition> and <p:timing> as strings, which is
 * the useful part: Luoying's engine already understands them, so nothing has to be
 * rewritten and the two renderers cannot drift apart in what they think a step is.
 *
 * A slide with no timing sourceXml has no animations, which is a normal slide rather
 * than an error.
 */
export function timingFromSourceXml(
  transitionXml: string | undefined,
  timingXml: string | undefined,
  slideSize: Size
): ReactPptxSlideTiming {
  let transition: SlideTransition | undefined
  if (transitionXml) {
    // parseTransition expects a slide root and looks for <p:transition> inside it — the
    // same shape parser.ts hands it. The library gives us the transition element alone,
    // so it is wrapped to match rather than changing a function two callers share.
    const doc = parseXml(
      '<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" ' +
        'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">' +
        transitionXml +
        '</p:sld>'
    )
    if (doc) transition = parseTransition(doc.documentElement)
  }

  let steps: AnimationStep[] = []
  let triggers: Record<string, TriggerTrack> = {}
  if (timingXml) {
    // Wrapped for the same reason: parseAnimations and parseTriggers search a slide root
    // for its <p:timing> descendants.
    const doc = parseXml(
      '<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" ' +
        'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">' +
        timingXml +
        '</p:sld>'
    )
    if (doc) {
      steps = parseAnimations(doc.documentElement, slideSize)
      triggers = parseTriggers(doc.documentElement, slideSize)
    }
  }

  return { steps, triggers, transition }
}

/**
 * Load a deck through react-pptx.
 *
 * Separate from loadNativeDeck on purpose: this parses the archive once in the library's
 * Rust/WASM parser, while the native path parses each part lazily in the renderer. They
 * are not interchangeable, and keeping both is what makes a comparison possible.
 */
export async function loadWithReactPptx(
  source: ReactPptxSource,
  slideSize?: Size
): Promise<LoadedReactPptxDeck | null> {
  const raw = await source()
  if (!raw) return null

  // Imported lazily: the package carries a WASM parser and a large font bundle, and a
  // session that never opens the react-pptx engine should not pay for either.
  const { parsePresentation } = await import('@extend-ai/react-pptx')

  const presentation = await parsePresentation(raw as Uint8Array)
  const slides = presentation.document.slides
  // The library reports the slide size in EMU; everything else in this app is in CSS
  // pixels at 96 DPI, so it is converted here rather than at each use.
  const size = slideSize ?? {
    width: presentation.document.size.widthEmu / EMU_PER_PX,
    height: presentation.document.size.heightEmu / EMU_PER_PX
  }

  const timing = slides.map((slide) =>
    timingFromSourceXml(slide.transition?.sourceXml, slide.timing?.sourceXml, size)
  )

  const bytes =
    raw instanceof Uint8Array ? raw : new Uint8Array(await new Blob([raw]).arrayBuffer())

  return {
    engine: 'react-pptx',
    presentation,
    slideCount: slides.length,
    size,
    timing,
    bytes,
    warnings: presentation.warnings.map((w) => (typeof w === 'string' ? w : w.message))
  }
}