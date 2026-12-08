import { useEffect, useRef, useState } from 'react'
import type { PdfDocumentProxyLike } from '../lib/pdf'
import { renderPageToCanvas, type RenderQueue } from '../lib/render'
import type { TabItem } from '../lib/tabs'
import type { SlideModel } from '../lib/pptx/types'
import { PptxSlideView } from './PptxSlideView'
import type { ReactPptxSlideTiming } from '../lib/pptx/deck'
import type { HighlightScanner } from '../lib/pptx/highlight-scan'
import type { ParsedPresentation } from '@extend-ai/react-pptx'
import { DocxView } from './DocxView'
import { useDocx } from '../lib/docx/use-docx'

interface ThumbProps {
  doc: PdfDocumentProxyLike
  deckId: string
  pageNumber: number
  active: boolean
  queue: RenderQueue
  onSelect: (pageIndex: number) => void
}

const THUMB_WIDTH = 200

function PdfThumb({ doc, deckId, pageNumber, active, queue, onSelect }: ThumbProps) {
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
      const height = Math.round((THUMB_WIDTH * viewport.height) / viewport.width)
      const bitmap = await queue.run(() =>
        renderPageToCanvas({
          doc,
          pageNumber,
          boxWidth: THUMB_WIDTH,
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
  }, [doc, pageNumber, queue])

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
  onSelect: (pageIndex: number) => void
  presentation?: ParsedPresentation
  timing?: ReactPptxSlideTiming[]
  highlights?: HighlightScanner
  size?: { width: number; height: number }
}

/**
 * Thumbnail for a native slide.
 *
 * The slide is rendered at its own logical size and scaled by CSS, which is far
 * cheaper than rasterising it: the DOM tree is small and the browser handles the
 * scaling on the compositor.
 */
function NativeThumb({
  deckId,
  pageIndex,
  pageNumber,
  active,
  onSelect,
  presentation,
  timing,
  highlights,
  size
}: NativeThumbProps) {
  const slide: SlideModel = {
    index: pageIndex,
    size: size ?? { width: 1280, height: 720 },
    elements: [],
    steps: timing?.[pageIndex]?.steps ?? [],
    triggers: timing?.[pageIndex]?.triggers ?? {},
    hasComplexObjects: false
  }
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
          width: THUMB_WIDTH,
          height: (THUMB_WIDTH * slide.size.height) / slide.size.width
        }}
        data-deck={deckId}
      >
        <PptxSlideView
          slide={slide}
          step={0}
          showAll
          presentation={presentation}
          timing={timing}
          highlights={highlights}
        />
      </div>
    </button>
  )
}

interface DocxThumbProps {
  deckId: string
  pageIndex: number
  pageNumber: number
  active: boolean
  onSelect: (pageIndex: number) => void
}

/**
 * Thumbnail for one page of a Word document.
 *
 * The page is drawn at its own logical size and scaled by CSS, the same way a
 * native slide thumbnail is: the DOM tree is small and the browser scales it on the
 * compositor, which is far cheaper than rasterising every page of a long document.
 */
function DocxThumb({ deckId, pageIndex, pageNumber, active, onSelect }: DocxThumbProps) {
  const prepared = useDocx(deckId, true)
  const paper = prepared?.pageSizes[pageIndex]
  // The scale comes from the page's own width: a document authored on A4 and one
  // authored on Letter must both fill the same thumbnail width.
  const scale = paper && paper.width > 0 ? THUMB_WIDTH / paper.width : 1
  const height = paper ? paper.height * scale : 112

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
      <div className="rail-native" style={{ width: THUMB_WIDTH, height }}>
        <DocxView deckId={deckId} pageIndex={pageIndex} fixedScale={scale} />
      </div>
    </button>
  )
}

interface ThumbRailProps {
  tab: TabItem | null
  queue: RenderQueue
  onSelect: (pageIndex: number) => void
}

/** Width of one thumbnail, in CSS pixels. Shared with the items below. */
const RAIL_ITEM_MARGIN = 12
const RAIL_PADDING = 38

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
  const railRef = useRef<HTMLElement | null>(null)
  const [scroll, setScroll] = useState({ top: 0, height: 900 })

  // One row's height: the thumbnail plus its margin. The first page's aspect ratio stands in
  // for the deck, which is right for a deck whose pages share a size.
  const firstSize = tab?.pageSizes?.[0] ?? { width: 1280, height: 720 }
  const ratio = firstSize.width > 0 ? firstSize.height / firstSize.width : 9 / 16
  const itemHeight = Math.round(THUMB_WIDTH * ratio) + RAIL_ITEM_MARGIN

  // Follow the reader: opening a tab, or turning a page, brings that thumbnail into view.
  // Declared BEFORE any early return: a hook after a return changes the hook order between
  // renders, which React reports as a crash — the blank window this caused.
  useEffect(() => {
    const element = railRef.current
    if (!element) return
    setScroll({ top: element.scrollTop, height: element.clientHeight })
    const page = tab?.currentPage ?? 0
    const top = RAIL_PADDING + page * itemHeight - RAIL_ITEM_MARGIN
    const bottom = top + itemHeight
    if (top < element.scrollTop || bottom > element.scrollTop + element.clientHeight) {
      element.scrollTop = Math.max(0, top - element.clientHeight / 2 + itemHeight / 2)
    }
  }, [tab?.tabId, tab?.currentPage, itemHeight])

  if (!tab || tab.status !== 'ready') {
    return (
      <aside className="rail" data-testid="thumb-rail">
        <p className="rail-empty">未打开演示文稿</p>
      </aside>
    )
  }

  const viewTop = Math.max(0, scroll.top - RAIL_PADDING)
  const firstVisible = Math.max(0, Math.floor(viewTop / itemHeight) - OVERSCAN)
  const lastVisible = Math.min(
    tab.pageCount - 1,
    Math.ceil((viewTop + scroll.height) / itemHeight) + OVERSCAN
  )
  const inWindow = (index: number): boolean => index >= firstVisible && index <= lastVisible

  if (isNative && parsed) {
    return (
      <aside
        className="rail"
        data-testid="thumb-rail"
        ref={railRef}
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
            onSelect={onSelect}
            presentation={parsed}
            timing={tab.pptxTiming ?? undefined}
            highlights={tab.pptxHighlights ?? undefined}
            size={tab.pageSizes[i]}
          />
        ) : (
          // A spacer of exactly one row keeps the scrollbar and every later position
          // where they would be if the thumbnail were mounted.
          <div key={tab.tabId + '-' + i} style={{ height: itemHeight }} aria-hidden="true" />
        ))}
      </aside>
    )
  }

  // A Word document has no slides, so its rail shows document pages.
  if (isNative) {
    return (
      <aside className="rail" data-testid="thumb-rail">
        {Array.from({ length: tab.pageCount }, (_, i) => (
          <DocxThumb
            key={tab.tabId + '-' + i}
            deckId={tab.deckId}
            pageIndex={i}
            pageNumber={i + 1}
            active={i === tab.currentPage}
            onSelect={onSelect}
          />
        ))}
      </aside>
    )
  }

  if (!tab.pdfDoc) {
    return (
      <aside className="rail" data-testid="thumb-rail">
        <p className="rail-empty">未打开演示文稿</p>
      </aside>
    )
  }

  return (
    <aside className="rail" data-testid="thumb-rail">
      {Array.from({ length: tab.pageCount }, (_, i) => (
        <PdfThumb
          key={tab.tabId + '-' + i}
          doc={tab.pdfDoc!}
          deckId={tab.deckId}
          pageNumber={i + 1}
          active={i === tab.currentPage}
          queue={queue}
          onSelect={onSelect}
        />
      ))}
    </aside>
  )
}