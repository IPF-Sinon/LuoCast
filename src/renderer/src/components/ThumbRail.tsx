import { useEffect, useRef, useState } from 'react'
import type { PdfDocumentProxyLike } from '../lib/pdf'
import { renderPageToCanvas, type RenderQueue } from '../lib/render'
import type { TabItem } from '../lib/tabs'
import type { SlideModel } from '../lib/pptx/types'

import type { ReactPptxSlideTiming } from '../lib/pptx/deck'
import type { HighlightScanner } from '../lib/pptx/highlight-scan'
import type { ParsedPresentation } from '@extend-ai/react-pptx'
import { slideThumbnail } from '../lib/pptx/thumbnails'
import { docxThumbnail } from '../lib/docx/registry'
import { useDocx } from '../lib/docx/use-docx'

interface ThumbProps {
  doc: PdfDocumentProxyLike
  deckId: string
  pageNumber: number
  active: boolean
  queue: RenderQueue
  onSelect: (pageIndex: number) => void
  /** Width of the rail's inner box, in CSS pixels. */
  width: number
}

/**
 * Width of one thumbnail before the rail has been measured.
 *
 * The real width comes from the rail's own inner box: the column is a clamp() in the
 * stylesheet now, so a fixed 200px thumbnail would be wider than the rail on a narrow
 * window and leave a strip of nothing on a wide one. This is only the first frame.
 */
const DEFAULT_ITEM_WIDTH = 200

function PdfThumb({ doc, deckId, pageNumber, active, queue, onSelect, width }: ThumbProps) {
  const holderRef = useRef<HTMLDivElement | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const renderedRef = useRef(false)

  useEffect(() => {
    const holder = holderRef.current
    if (!holder) return
    let cancelled = false

    const draw = async (): Promise<void> => {
      if (renderedRef.current) return
      const base = await doc.getPage(pageNumber)
      const viewport = base.getViewport({ scale: 1 })
      const height = Math.round((width * viewport.height) / viewport.width)
      const bitmap = await queue.run(() =>
        renderPageToCanvas({
          doc,
          pageNumber,
          boxWidth: width,
          boxHeight: height,
          dpr: Math.min(2, window.devicePixelRatio || 1)
        })
      )
      if (cancelled) return
      const canvas = canvasRef.current
      if (!canvas) return
      canvas.width = bitmap.width
      canvas.height = bitmap.height
      canvas.style.width = '100%'
      canvas.style.height = 'auto'
      const ctx = canvas.getContext('2d')
      ctx?.drawImage(bitmap.canvas, 0, 0)
      renderedRef.current = true
    }

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) if (entry.isIntersecting) void draw()
      },
      { root: null, rootMargin: '240px', threshold: 0.01 }
    )
    observer.observe(holder)

    return () => {
      cancelled = true
      observer.disconnect()
    }
  }, [doc, pageNumber, queue, width])

  // A new document must repaint from scratch, otherwise the thumbnails keep the
  // previous deck's pixels.
  useEffect(() => {
    renderedRef.current = false
    const canvas = canvasRef.current
    if (!canvas) return
    canvas.getContext('2d')?.clearRect(0, 0, canvas.width, canvas.height)
  }, [deckId, doc])

  return (
    <button
      type="button"
      className="rail-item"
      data-active={active}
      data-testid={'thumb-' + pageNumber}
      onClick={() => onSelect(pageNumber - 1)}
      aria-label={'第 ' + pageNumber + ' 页'}
      aria-current={active ? 'true' : undefined}
    >
      <span className="rail-index">{pageNumber}</span>
      <div ref={holderRef}>
        <canvas ref={canvasRef} />
      </div>
    </button>
  )
}

interface NativeThumbProps {
  deckId: string
  pageIndex: number
  pageNumber: number
  active: boolean
  /** Lower renders first; the active page is 0. */
  priority: number
  onSelect: (pageIndex: number) => void
  presentation?: ParsedPresentation
  timing?: ReactPptxSlideTiming[]
  highlights?: HighlightScanner
  size?: { width: number; height: number }
  /** Width of the rail's inner box, in CSS pixels. */
  width: number
}

/**
 * Thumbnail for a native slide.
 *
 * The image is rasterised at device resolution by the deck's shared thumbnail renderer
 * and drawn back at the rail's CSS width, so it stays sharp without a viewer per row.
 */
function NativeThumb({
  deckId,
  pageIndex,
  pageNumber,
  active,
  priority,
  onSelect,
  presentation,
  size,
  width
}: NativeThumbProps) {
  const slide: SlideModel = {
    index: pageIndex,
    size: size ?? { width: 1280, height: 720 },
    elements: [],
    // Animation steps do not affect a thumbnail: it shows the page as authored, which is
    // what the rail is for.
    steps: [],
    triggers: {},
    hasComplexObjects: false
  }
  // Rendered through the deck's shared thumbnail renderer rather than by mounting another
  // full viewer: a rail of viewers each ran their own pipeline, which is a large part of
  // why opening a big deck took so long.
  const [url, setUrl] = useState<string | null>(null)
  // A new deck or a re-parse invalidates the image: clear before asking for the new one.
  useEffect(() => {
    setUrl(null)
  }, [deckId, presentation])
  useEffect(() => {
    if (!presentation) return
    let cancelled = false
    const controller = new AbortController()
    void slideThumbnail(deckId, presentation, pageIndex, width, {
      priority,
      signal: controller.signal
    }).then((next) => {
      if (!cancelled) setUrl(next)
    })
    return () => {
      cancelled = true
      // Leaving the rail window drops a request that has not started yet. A render
      // already in flight finishes into the cache; the scheduler bounds it at two.
      controller.abort()
    }
  }, [deckId, presentation, pageIndex, width, priority])

  return (
    <button
      type="button"
      className="rail-item"
      data-active={active}
      data-testid={'thumb-' + pageNumber}
      onClick={() => onSelect(pageNumber - 1)}
      aria-label={'第 ' + pageNumber + ' 页'}
      aria-current={active ? 'true' : undefined}
    >
      <span className="rail-index">{pageNumber}</span>
      <div
        className="rail-native"
        style={{
          // The slide's OWN size, so a deck that mixes 16:9 and 4:3 pages gets a row as
          // tall as each page really is instead of every page squeezed into the first
          // page's shape.
          width,
          height: (width * slide.size.height) / slide.size.width
        }}
        data-deck={deckId}
      >
        {url ? (
          <img className="rail-thumb-image" src={url} alt="" draggable={false} />
        ) : null}
      </div>
    </button>
  )
}

interface DocxThumbProps {
  deckId: string
  pageIndex: number
  pageNumber: number
  active: boolean
  /** Lower renders first; the active page is 0. */
  priority: number
  onSelect: (pageIndex: number) => void
  /** Width of the rail's inner box, in CSS pixels. */
  width: number
}

/**
 * Thumbnail for one page of a Word document.
 *
 * The bitmap comes from the deck's one shared DOCX thumbnail renderer and is shown at
 * the page's own aspect ratio. Mounting a DocxView here would create an editor per
 * page, each of which clones the model and paginates the whole document.
 */
function DocxThumb({ deckId, pageIndex, pageNumber, active, priority, onSelect, width }: DocxThumbProps) {
  const prepared = useDocx(deckId, true)
  const paper = prepared?.pageSizes[pageIndex]
  // The scale comes from the page's own width: a document authored on A4 and one
  // authored on Letter must both fill the same thumbnail width.
  const scale = paper && paper.width > 0 ? width / paper.width : 1
  // Each page's own shape: a Letter page and an A4 one must not be forced into the same
  // strip, and this is the page's real height once its width fills the rail.
  const height = paper ? paper.height * scale : 112
  const [url, setUrl] = useState<string | null>(null)
  useEffect(() => {
    // The viewer owns the first pagination. Its settled PreparedDocx is the signal that
    // the current page is on screen and a shared thumbnail renderer may start.
    if (!prepared || !prepared.settled) {
      setUrl(null)
      return
    }
    let cancelled = false
    const controller = new AbortController()
    void docxThumbnail(deckId, prepared, pageIndex, width, {
      priority,
      signal: controller.signal
    }).then((next) => {
      if (!cancelled) setUrl(next)
    })
    return () => {
      cancelled = true
      controller.abort()
    }
  }, [deckId, prepared, pageIndex, width, priority])

  return (
    <button
      type="button"
      className="rail-item"
      data-active={active}
      data-testid={'thumb-' + pageNumber}
      onClick={() => onSelect(pageIndex)}
      aria-label={'第 ' + pageNumber + ' 页'}
      aria-current={active ? 'true' : undefined}
    >
      <span className="rail-index">{pageNumber}</span>
      <div className="rail-native" style={{ width, height }}>
        {url ? <img className="rail-thumb-image" src={url} alt="" draggable={false} /> : null}
      </div>
    </button>
  )
}

interface ThumbRailProps {
  tab: TabItem | null
  queue: RenderQueue
  onSelect: (pageIndex: number) => void
}

/** Space between two thumbnails, and the rail's own top padding, in CSS pixels. */
const RAIL_ITEM_MARGIN = 12
const RAIL_TOP_PADDING = 10
/** Horizontal padding on each side of the rail; the thumbnail fills what is left. */
const RAIL_SIDE_PADDING = 8

/**
 * How many thumbnails are mounted at once.
 *
 * Every thumbnail is a full renderer instance, and each one prepares the deck's fonts for
 * itself, so mounting all N of them made a 100-slide deck do a hundred font passes and made
 * returning to a tab cost seconds. Only what is on screen, plus a small overscan, is
 * mounted; the rest are empty boxes that keep the scrollbar honest.
 */
const OVERSCAN = 2

export function ThumbRail({ tab, queue, onSelect }: ThumbRailProps) {
  const isNative = tab?.engineMode === 'native-pptx'
  const parsed = tab?.pptxParsed ?? null
  /**
   * The rail element, held in state rather than a ref.
   *
   * The column's width is a clamp() in the stylesheet, so a thumbnail's width is whatever
   * the rail was actually given. That has to be measured, and a ref would still be empty
   * on the first effect — the measurement then never ran for the layout that mattered.
   */
  const [rail, setRail] = useState<HTMLElement | null>(null)
  const [railWidth, setRailWidth] = useState(0)
  const [scroll, setScroll] = useState({ top: 0, height: 900 })

  // Every hook lives above the early returns: a hook that is skipped on one render changes
  // the hook order, which React treats as a crash (the blank window this once caused).
  useEffect(() => {
    if (!rail) return
    const measure = (): void => setRailWidth(rail.clientWidth)
    measure()
    // jsdom has no ResizeObserver, and the unit tests render this component there.
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(rail)
    return () => observer.disconnect()
  }, [rail])

  // The inner width, after the rail's own horizontal padding. Until the first measurement
  // the default stands in, so the rail is never drawn at zero width.
  const thumbWidth = Math.max(
    80,
    railWidth > 0 ? railWidth - RAIL_SIDE_PADDING * 2 : DEFAULT_ITEM_WIDTH
  )

  // One row's height: the thumbnail plus its margin. The first page's aspect ratio stands in
  // for the deck, which is right for a deck whose pages share a size; each mounted thumbnail
  // is then drawn at its own page's size, so a mixed deck reads correctly page by page.
  const firstSize = tab?.pageSizes?.[0] ?? { width: 1280, height: 720 }
  const ratio = firstSize.width > 0 ? firstSize.height / firstSize.width : 9 / 16
  const itemHeight = Math.round(thumbWidth * ratio) + RAIL_ITEM_MARGIN

  /**
   * One row's height for the page at that index.
   *
   * From that page's own size, not the first page's: a deck that mixes 16:9 with 4:3 (or a
   * Word document with a landscape annexe) has rows of different heights, and a spacer
   * that disagrees with the thumbnail it stands in for makes the column jump as they swap.
   */
  const rowHeight = (index: number): number => {
    const size = tab?.pageSizes?.[index] ?? firstSize
    const pageRatio = size.width > 0 ? size.height / size.width : 9 / 16
    return Math.round(thumbWidth * pageRatio) + RAIL_ITEM_MARGIN
  }

  // Follow the reader: opening a tab, or turning a page, brings that thumbnail into view.
  // Declared BEFORE any early return: a hook after a return changes the hook order between
  // renders, which React reports as a crash — the blank window this caused.
  useEffect(() => {
    if (!rail) return
    setScroll({ top: rail.scrollTop, height: rail.clientHeight })
    const page = tab?.currentPage ?? 0
    const top = RAIL_TOP_PADDING + page * itemHeight - RAIL_ITEM_MARGIN
    const bottom = top + itemHeight
    if (top < rail.scrollTop || bottom > rail.scrollTop + rail.clientHeight) {
      rail.scrollTop = Math.max(0, top - rail.clientHeight / 2 + itemHeight / 2)
    }
  }, [rail, tab?.tabId, tab?.currentPage, itemHeight])

  if (!tab || tab.status !== 'ready') {
    return (
      <aside className="rail" data-testid="thumb-rail" ref={setRail}>
        <p className="rail-empty">未打开演示文稿</p>
      </aside>
    )
  }

  const viewTop = Math.max(0, scroll.top - RAIL_TOP_PADDING)
  const firstVisible = Math.max(0, Math.floor(viewTop / itemHeight) - OVERSCAN)
  const lastVisible = Math.min(
    tab.pageCount - 1,
    Math.ceil((viewTop + scroll.height) / itemHeight) + OVERSCAN
  )
  const inWindow = (index: number): boolean => index >= firstVisible && index <= lastVisible
  // Visible-first scheduling: the page being read is requested before its neighbours,
  // and a page far down the rail never starts before a page already on screen.
  const priorityFor = (index: number): number =>
    index === tab.currentPage ? 0 : Math.abs(index - tab.currentPage) + 1

  if (isNative && parsed) {
    return (
      <aside
        className="rail"
        data-testid="thumb-rail"
        ref={setRail}
        onScroll={(event) => {
          const element = event.currentTarget
          setScroll({ top: element.scrollTop, height: element.clientHeight })
        }}
      >
        {Array.from({ length: tab.pageCount }, (_, i) => inWindow(i) ? (
          <NativeThumb
            key={tab.tabId + '-' + i}
            deckId={tab.deckId}
            pageIndex={i}
            pageNumber={i + 1}
            active={i === tab.currentPage}
            priority={priorityFor(i)}
            onSelect={onSelect}
            presentation={parsed}
            timing={tab.pptxTiming ?? undefined}
            highlights={tab.pptxHighlights ?? undefined}
            size={tab.pageSizes[i] ?? firstSize}
            width={thumbWidth}
          />
        ) : (
          // A spacer of exactly one row keeps the scrollbar and every later position
          // where they would be if the thumbnail were mounted.
          <div key={tab.tabId + '-' + i} style={{ height: rowHeight(i) }} aria-hidden="true" />
        ))}
      </aside>
    )
  }

  // A Word document has no slides, so its rail shows document pages.
  if (isNative) {
    return (
      <aside
        className="rail"
        data-testid="thumb-rail"
        ref={setRail}
        onScroll={(event) => {
          const element = event.currentTarget
          setScroll({ top: element.scrollTop, height: element.clientHeight })
        }}
      >
        {/* Windowed like the slide rail. Each thumbnail is a bitmap from the deck's one
            shared DOCX thumbnail renderer, not a DocxView: a viewer per page created an
            editor per page, and every editor deep-cloned the model and paginated the
            whole document before painting. A 109-page vocabulary book therefore built
            109 editors when the page count arrived.
            Only the visible window is mounted, the active page is requested first, and
            a page outside the window is an empty box of the right height. */}
        {Array.from({ length: tab.pageCount }, (_, i) =>
          inWindow(i) ? (
            <DocxThumb
              key={tab.tabId + '-' + i}
              deckId={tab.deckId}
              pageIndex={i}
              pageNumber={i + 1}
              active={i === tab.currentPage}
              priority={priorityFor(i)}
              onSelect={onSelect}
              width={thumbWidth}
            />
          ) : (
            <div key={tab.tabId + '-' + i} style={{ height: rowHeight(i) }} aria-hidden="true" />
          )
        )}
      </aside>
    )
  }

  if (!tab.pdfDoc) {
    return (
      <aside className="rail" data-testid="thumb-rail" ref={setRail}>
        <p className="rail-empty">未打开演示文稿</p>
      </aside>
    )
  }

  return (
    <aside className="rail" data-testid="thumb-rail" ref={setRail}>
      {Array.from({ length: tab.pageCount }, (_, i) => (
        <PdfThumb
          key={tab.tabId + '-' + i}
          doc={tab.pdfDoc!}
          deckId={tab.deckId}
          pageNumber={i + 1}
          active={i === tab.currentPage}
          queue={queue}
          onSelect={onSelect}
          width={thumbWidth}
        />
      ))}
    </aside>
  )
}
