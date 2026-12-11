/**
 * Recovers run-level <a:highlight> for the react-pptx engine.
 *
 * The library does not parse it: TextRun has no highlight field and nothing in the bundle
 * reads a:highlight. A deck that sets white text on a highlight therefore renders white on
 * white — page 44's 考向2 answer is invisible.
 *
 * The colour cannot be recovered from the DOM either, because the library never emitted
 * it. So it is read from the slide part itself and matched back onto the spans the library
 * did emit, through data-rpv-source-text.
 *
 * Scope, stated plainly: this reads the slide part, not the master, the layout or the
 * table-style chain. A highlight inherited from a master placeholder is not found. Decks
 * in the wild put a:highlight directly on the run, which is what this handles.
 */

import type { Theme } from './colour'
import { resolveColor } from './colour'
import { attr, child, descendants, parseXml, resolveAlternateContent } from './xml'

/** One highlighted run: the text it covers and the colour behind it. */
export interface HighlightRun {
  text: string
  color: string
}

/** Per-slide highlights, keyed by slide index. */
export type HighlightTable = Map<number, HighlightRun[]>

/**
 * Read every highlighted run of a slide part, in document order.
 *
 * Document order matters: it is what lets a repeated string be matched to the right span
 * rather than to the first one with the same text.
 *
 * Returns an empty array rather than undefined for a slide with no highlights, so callers
 * do not have to distinguish "not scanned" from "scanned, found none".
 */
export function parseHighlights(xml: string, theme: Theme): HighlightRun[] {
  const doc = parseXml(xml)
  if (!doc) return []
  // A shape wrapped in AlternateContent has two copies of its runs. Without picking one
  // branch the same highlight would be seen twice and matched to the wrong span.
  resolveAlternateContent(doc)
  const out: HighlightRun[] = []

  for (const r of descendants(doc.documentElement, 'r')) {
    const rPr = child(r, 'rPr')
    const highlightEl = rPr ? child(rPr, 'highlight') : null
    if (!highlightEl) continue

    // a:highlight wraps a colour choice, exactly like a:fill does.
    const colorEl =
      child(highlightEl, 'srgbClr') ??
      child(highlightEl, 'schemeClr') ??
      child(highlightEl, 'sysClr') ??
      child(highlightEl, 'prstClr')
    const color = resolveColor(colorEl, theme)
    if (!color) continue

    const text = child(r, 't')?.textContent ?? ''
    // An empty run carries no glyphs, so there is nothing for a background to sit behind.
    if (text === '') continue

    out.push({ text, color })
  }

  return out
}

/**
 * The URL of one slide part on the deck's own protocol.
 *
 * The native parser reads the same part through the same route; this reuses it rather
 * than adding a second way to reach the archive.
 */
export function slidePartUrl(pptxUrl: (deckId: string, part: string) => string, deckId: string, slideIndex: number): string {
  return pptxUrl(deckId, 'ppt/slides/slide' + (slideIndex + 1) + '.xml')
}

/**
 * Scan a deck's slides for highlights, lazily and once per slide.
 *
 * A 62-page deck is scanned a page at a time as the presenter reaches it: parsing every
 * slide part up front would delay the first paint for a feature most pages do not use.
 */
export class HighlightScanner {
  private cache = new Map<number, HighlightRun[]>()
  private pending = new Map<number, Promise<HighlightRun[]>>()

  constructor(
    private readonly deckId: string,
    private readonly theme: Theme,
    private readonly readText: (url: string) => Promise<string | null>,
    private readonly urlOf: (deckId: string, part: string) => string
  ) {}

  /** The highlights of one slide, or an empty list if the part cannot be read. */
  async highlightsFor(slideIndex: number): Promise<HighlightRun[]> {
    const cached = this.cache.get(slideIndex)
    if (cached) return cached
    const inFlight = this.pending.get(slideIndex)
    if (inFlight) return inFlight

    const task = (async (): Promise<HighlightRun[]> => {
      try {
        const url = slidePartUrl(this.urlOf, this.deckId, slideIndex)
        const xml = await this.readText(url)
        const found = xml ? parseHighlights(xml, this.theme) : []
        this.cache.set(slideIndex, found)
        return found
      } catch {
        // A slide part that cannot be read simply has no highlights. Failing the render
        // over a background colour would be worse than the missing colour.
        this.cache.set(slideIndex, [])
        return []
      } finally {
        this.pending.delete(slideIndex)
      }
    })()

    this.pending.set(slideIndex, task)
    return task
  }
}

/** A run of text with the highlight that belongs to it. */
export interface HighlightMatch {
  element: HTMLElement
  color: string
}

/**
 * Match highlights onto the spans react-pptx emitted.
 *
 * Both a paragraph line and each run span carry data-rpv-source-text, so the leaves are
 * taken: a span with no such descendant is one run, and one run is one a:r. That keeps the
 * unit of comparison the same on both sides.
 *
 * Matching is by text, consuming the highlight list in order. Text alone is ambiguous when
 * the same run appears twice on a slide and only one of them is highlighted — the first
 * occurrence wins. That is a real limitation, and it is the conservative one: the wrong
 * span gets a background it arguably should not have, rather than the intended span
 * silently staying invisible.
 */
export function matchHighlights(
  root: HTMLElement,
  highlights: readonly HighlightRun[]
): HighlightMatch[] {
  if (highlights.length === 0) return []

  const spans = Array.from(root.querySelectorAll<HTMLElement>('[data-rpv-source-text]')).filter(
    // A paragraph line contains spans; the span is the run.
    (el) => el.querySelector('[data-rpv-source-text]') === null
  )

  const out: HighlightMatch[] = []
  const used = new Set<number>()

  for (const span of spans) {
    const text = span.dataset.rpvSourceText ?? ''
    if (text === '') continue
    const index = highlights.findIndex((entry, i) => !used.has(i) && entry.text === text)
    if (index === -1) continue
    used.add(index)
    out.push({ element: span, color: highlights[index].color })
  }

  return out
}

/** The inline style a highlight adds, matching what PowerPoint draws behind the run. */
export function highlightStyle(color: string): Record<string, string> {
  return {
    backgroundColor: color,
    padding: '0 2px',
    borderRadius: '2px'
  }
}

/**
 * Paint highlights onto the rendered slide.
 *
 * A run that already carries a background is left alone: the library does apply some
 * search highlighting, and overwriting it would undo whatever put it there.
 */
export function applyHighlights(root: HTMLElement, highlights: readonly HighlightRun[]): void {
  for (const { element, color } of matchHighlights(root, highlights)) {
    if (element.style.backgroundColor) continue
    const style = highlightStyle(color)
    element.style.backgroundColor = style.backgroundColor
    element.style.padding = style.padding
    element.style.borderRadius = style.borderRadius
  }
}

/** Re-export so a caller that already imports from xml does not need a second import. */
export { attr }