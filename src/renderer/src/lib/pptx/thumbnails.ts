/**
 * One shared thumbnail renderer per deck.
 *
 * Every thumbnail used to mount a full ReactPptxViewer of its own. Opening a deck therefore
 * built a viewer per visible rail row plus the one on the stage, and each of those ran its
 * own render pipeline before anything appeared — which is part of why a large deck took so
 * long to open. The library already provides a thumbnail renderer that shares the parsed
 * presentation and renders one page at a time, so this keeps one per deck and hands back
 * cached images.
 *
 * The cache is bounded and evicts oldest-first: a 67-page deck at rail width is a few
 * megabytes, but nothing here should grow without limit for the life of a tab.
 */

import { createPptxThumbnailRenderer, type ParsedPresentation } from '@extend-ai/react-pptx'

interface DeckThumbs {
  renderer: ReturnType<typeof createPptxThumbnailRenderer>
  cache: Map<number, string>
  pending: Map<number, Promise<string | null>>
  order: number[]
}

const decks = new Map<string, DeckThumbs>()

/** How many rendered thumbnails to keep per deck. */
const CAPACITY = 48

function bucket(width: number): number {
  // Rendered images are keyed by a rounded width so a resize does not render every page
  // again for a two-pixel difference.
  return Math.max(48, Math.round(width / 16) * 16)
}

function store(deck: DeckThumbs, key: number, url: string): void {
  deck.cache.set(key, url)
  deck.order.push(key)
  while (deck.order.length > CAPACITY) {
    const oldest = deck.order.shift()
    if (oldest === undefined) break
    const stale = deck.cache.get(oldest)
    deck.cache.delete(oldest)
    if (stale) URL.revokeObjectURL(stale)
  }
}

/**
 * The thumbnail for one slide, as an object URL, or null when it cannot be drawn.
 *
 * Resolves from the cache when the page has already been rendered at this width. Concurrent
 * requests for the same page share one render rather than starting two.
 */
export async function slideThumbnail(
  deckId: string,
  presentation: ParsedPresentation,
  slideIndex: number,
  width: number
): Promise<string | null> {
  let deck = decks.get(deckId)
  if (!deck) {
    deck = {
      renderer: createPptxThumbnailRenderer(presentation, {
        // Two at a time: enough to fill a rail quickly without competing with the page the
        // presenter is actually looking at.
        concurrency: 2
      }),
      cache: new Map(),
      pending: new Map(),
      order: []
    }
    decks.set(deckId, deck)
  }

  const key = slideIndex * 4096 + bucket(width)
  const cached = deck.cache.get(key)
  if (cached) return cached
  const inFlight = deck.pending.get(key)
  if (inFlight) return inFlight

  const task = (async (): Promise<string | null> => {
    try {
      const result = await deck.renderer.renderSlide(slideIndex, {
        output: 'blob',
        maxWidth: bucket(width),
        pixelRatio: 1
      })
      const url = URL.createObjectURL(result.data as Blob)
      store(deck, key, url)
      return url
    } catch {
      // A page that cannot be rasterised simply has no thumbnail; the rail shows its
      // number instead of an empty box.
      return null
    } finally {
      deck.pending.delete(key)
    }
  })()

  deck.pending.set(key, task)
  return task
}

/** Drop a deck's renderer and every image it made. */
export function forgetThumbnails(deckId: string): void {
  const deck = decks.get(deckId)
  if (!deck) return
  for (const url of deck.cache.values()) URL.revokeObjectURL(url)
  deck.renderer.destroy()
  decks.delete(deckId)
}
