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
import { parseXml } from './xml'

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
  /** The raw bytes, once read, so a second render does not re-fetch. */
  bytes?: Uint8Array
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

/** The deck bytes for react-pptx, as served by the host. */
export function rawDeckUrl(deckId: string): string {
  return 'http://deck.localhost/' + deckId + '/raw'
}

/**
 * Fetch a deck's whole archive for the WASM parser.
 *
 * Returns null on any failure — a missing route, a non-200, an empty body. The caller
 * turns that into a message the user can act on; there is no second engine to fall back
 * to any more.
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
 * Load a deck through react-pptx.
 *
 * Throws when the archive cannot be read or parsed. Prefer loadReactPptxDeck, which turns
 * every failure into a message; this stays for callers that already handle exceptions and
 * for tests that assert on the parsed shape.
 */
export async function loadWithReactPptx(
  source: ReactPptxSource,
  slideSize?: Size
): Promise<LoadedReactPptxDeck | null> {
  const raw = await source()
  if (!raw) return null

  // Imported lazily: the package carries a WASM parser and a large font bundle, and a
  // session that never opens a deck should not pay for either.
  const { parsePresentation } = await import('@extend-ai/react-pptx')

  const presentation = await parsePresentation(raw as Uint8Array)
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
    warnings: presentation.warnings.map((w) => w.message)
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
  let raw: Uint8Array | ArrayBuffer | Blob | null
  try {
    raw = await source()
  } catch {
    raw = null
  }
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
  try {
    loaded = await loadWithReactPptx(async () => raw, slideSize)
  } catch (error) {
    detail = error instanceof Error ? error.message : String(error)
  }

  if (!loaded) {
    return {
      deck: null,
      parseFailed: true,
      error:
        '该演示文稿无法解析，可能是文件已损坏、设置了密码，或使用了本版本暂不支持的格式。\n\n' +
        '请用 PowerPoint 打开它，选择「文件 → 另存为」，存成一份新的 .pptx 后再试。' +
        (detail ? '\n\n技术细节：' + detail : '')
    }
  }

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
