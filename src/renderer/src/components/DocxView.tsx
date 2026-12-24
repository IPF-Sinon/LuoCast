/**
 * The native Word document view.
 *
 * Two shapes share one engine:
 *
 * - page: one page of the document, fitted to its box. The preview stage, the
 *   playback stage and the thumbnail rail draw this shape.
 * - reader: the whole document as a continuous, virtualised column, which is what
 *   the reading workspace wants.
 *
 * Rendering is the official `@extend-ai/react-docx` viewer in read-only mode. The
 * pages are HTML, not bitmaps: text stays sharp at any zoom and can be selected,
 * and an offscreen page is a placeholder rather than a mounted subtree.
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  DocxEditorViewer,
  useDocxEditor,
  useDocxPagination
} from '@extend-ai/react-docx'
import { useAppStore } from '../store'
import { notePageCount, requestFullDocx, type PreparedDocx } from '../lib/docx/registry'
import { useDocx, useDocxFullState } from '../lib/docx/use-docx'
import '../styles/docx.css'

interface PageBox {
  width: number
  height: number
}

/** Compare the paper boxes the rest of the app stores against the engine's. */
function samePageSizes(
  left: Array<{ width: number; height: number }>,
  right: Array<{ width: number; height: number }>
): boolean {
  if (left.length !== right.length) return false
  for (let index = 0; index < left.length; index += 1) {
    const a = left[index]
    const b = right[index]
    if (!a || !b) return false
    if (Math.abs(a.width - b.width) > 0.5 || Math.abs(a.height - b.height) > 0.5) return false
  }
  return true
}

/**
 * Push the engine's page count and paper boxes into the tab.
 *
 * The pager, the reading column and the badge all read `tab.pageCount`; the old
 * renderer wrote it before the view mounted, but the engine's first count is an
 * estimate and its settled count arrives from the live viewer. This keeps the two
 * from disagreeing after the first paint.
 */
function useDocxTabMetrics(deckId: string, prepared: PreparedDocx | null): void {
  useEffect(() => {
    if (!prepared) return
    const count = prepared.pages.length
    const complex = prepared.document.hasComplexObjects
    const state = useAppStore.getState()
    const targets = state.tabs.filter((tab) => tab.deckId === deckId)
    if (targets.length === 0) return
    const stale = targets.some(
      (tab) =>
        tab.pageCount !== count ||
        tab.hasComplexObjects !== complex ||
        !samePageSizes(tab.pageSizes, prepared.pageSizes)
    )
    if (!stale) return
    useAppStore.setState((current) => ({
      tabs: current.tabs.map((tab) =>
        tab.deckId === deckId
          ? {
              ...tab,
              pageCount: count,
              pageSizes: prepared.pageSizes,
              hasComplexObjects: complex,
              currentPage: Math.min(tab.currentPage, Math.max(0, count - 1))
            }
          : tab
      )
    }))
  }, [deckId, prepared])
}

interface SinglePageProps {
  deckId: string
  prepared: PreparedDocx
  pageIndex: number
  box: PageBox
  /** Scale applied to the authored page. 1 draws it at 96 DPI. */
  scale: number
  onDoubleClick?: () => void
}

/**
 * One engine page.
 *
 * `pageIndexes` is a hard mount set: the engine keeps every other page as a
 * metadata-only placeholder, so a thumbnail rail with a hundred buttons still
 * holds exactly one live page per mounted thumbnail. The spacer the engine emits
 * for the pages above the requested one is hidden by docx.css, which puts page N
 * at the top-left of this box.
 */
function DocxSinglePage({
  deckId,
  prepared,
  pageIndex,
  box,
  scale,
  onDoubleClick
}: SinglePageProps) {
  const editor = useDocxEditor({ document: prepared.parsed })
  useDocxTabMetrics(deckId, prepared)
  const fullState = useDocxFullState(deckId, prepared.preview === true)

  // Single-page and playback surfaces have no reader control to ask for the rest of
  // the document, so they adopt it as soon as the complete parse is ready.
  useEffect(() => {
    if (prepared.preview && fullState.pending) requestFullDocx(deckId)
  }, [deckId, prepared.preview, fullState.pending])

  const handlePageCount = useCallback(
    (count: number) => {
      notePageCount(deckId, count, prepared.revision)
    },
    [deckId]
  )

  return (
    <div
      className="docx-page"
      data-testid="docx-page"
      data-page-index={pageIndex}
      style={{ width: box.width * scale, height: box.height * scale }}
    >
      <div className="docx-scale" onDoubleClick={onDoubleClick} role="presentation">
        <DocxEditorViewer
          editor={editor}
          className="docx-page-canvas"
          mode="read-only"
          pageIndexes={[pageIndex]}
          pageVirtualization={{ enabled: false }}
          deferInitialPaginationPaint={false}
          pageBackgroundColor="#ffffff"
          pageGapBackgroundColor="transparent"
          zoom={scale * 100}
          style={{ width: box.width, gap: 0 }}
          onPageCountChange={handlePageCount}
        />
      </div>
    </div>
  )
}

export interface DocxViewProps {
  deckId: string
  /** Which page to draw. Zero based. */
  pageIndex: number
  /** Fit the page into the available box, which is what the stage does. */
  fit?: boolean
  /** Explicit scale, for a caller that already knows its own width. */
  fixedScale?: number
  onDoubleClick?: () => void
}

/**
 * One page of a Word document, fitted into the space it is given.
 *
 * The engine lays the page out at its authored size and the box scales it, so every
 * glyph keeps its proportion no matter how large the window is. The document is
 * parsed and paginated once per deck and shared, so paging through a long file
 * costs a re-render rather than a re-parse.
 */
export function DocxView({ deckId, pageIndex, fit = false, fixedScale, onDoubleClick }: DocxViewProps) {
  const holderRef = useRef<HTMLDivElement | null>(null)
  const [measured, setMeasured] = useState(1)
  const prepared = useDocx(deckId, true)

  useLayoutEffect(() => {
    if (fixedScale !== undefined) {
      setMeasured(fixedScale)
      return
    }
    if (!fit) {
      setMeasured(1)
      return
    }
    const holder = holderRef.current
    if (!holder || !prepared) return
    const measure = (): void => {
      const rect = holder.getBoundingClientRect()
      if (rect.width < 8 || rect.height < 8) return
      const page = prepared.pageSizes[pageIndex] ?? prepared.pageSizes[0]
      if (!page || page.width <= 0 || page.height <= 0) return
      setMeasured(Math.min(rect.width / page.width, rect.height / page.height))
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(holder)
    return () => observer.disconnect()
  }, [fit, fixedScale, prepared, pageIndex])

  if (!prepared) {
    return (
      <div className="docx-stage" ref={holderRef} data-testid="docx-stage" data-ready="false">
        <p className="docx-loading">正在解析并分页…（篇幅长时首次打开需要几秒）</p>
      </div>
    )
  }

  const total = prepared.pages.length
  const index = Math.max(0, Math.min(pageIndex, total - 1))
  const box = prepared.pageSizes[index] ?? prepared.pageSizes[0] ?? { width: 794, height: 1123 }
  const scale = fixedScale ?? (fit ? measured : 1)

  return (
    <div className="docx-stage" ref={holderRef} data-testid="docx-stage" data-ready="true">
      <DocxSinglePage
        deckId={deckId}
        prepared={prepared}
        pageIndex={index}
        box={box}
        scale={scale}
        onDoubleClick={onDoubleClick}
      />
    </div>
  )
}

export interface DocxColumnProps {
  deckId: string
  pageIndex: number
  /** Box the column draws into; the page is scaled to its width. */
  box: { width: number; height: number }
}

/**
 * One page of a Word document inside the reading column.
 *
 * The column already sizes each page's slot, so the page is scaled to the slot's
 * width rather than measured again; that is what keeps the slot height the column
 * reserved and the page it draws in agreement.
 */
export function DocxColumnPage({ deckId, pageIndex, box }: DocxColumnProps) {
  const prepared = useDocx(deckId, true)
  if (!prepared) return null

  const total = prepared.pages.length
  const index = Math.max(0, Math.min(pageIndex, total - 1))
  const paper = prepared.pageSizes[index] ?? prepared.pageSizes[0]
  if (!paper || paper.width <= 0) return null

  const scale = box.width > 0 ? box.width / paper.width : 1
  return (
    <div className="docx-column-page" data-testid="docx-column-page">
      <DocxSinglePage
        deckId={deckId}
        prepared={prepared}
        pageIndex={index}
        box={paper}
        scale={scale}
      />
    </div>
  )
}

export interface DocxReaderProps {
  deckId: string
  /** Zero-based page the reader should land on. */
  initialPage: number
  onVisiblePage: (pageIndex: number) => void
  /**
   * What a plain wheel does.
   *
   * The reading column's own menu offers 滚轮缩放 / 滚轮滚动, and Word pages go through
   * this reader rather than the column, so the choice has to arrive here too — before, the
   * menu changed its own label and the document kept scrolling either way.
   */
  wheelMode?: 'scroll' | 'zoom'
  /** A pen/eraser is selected, so trackpad pinch/ctrl-wheel must not zoom the document. */
  zoomLocked?: boolean
}

/**
 * The whole document in the reading workspace.
 *
 * One viewer instance per document, not one per page: the engine's own page
 * virtualisation then keeps only the nearby pages mounted, and its scroll position
 * is the reading position the host stores. The old column mounted a renderer per
 * page and measured every page before it could show anything.
 */
export function DocxReader({
  deckId,
  initialPage,
  onVisiblePage,
  wheelMode = 'scroll',
  zoomLocked = false
}: DocxReaderProps) {
  const prepared = useDocx(deckId, true)
  if (!prepared) {
    return (
      <div className="docx-reader" data-testid="docx-reader" data-ready="false">
        <p className="docx-loading">正在解析并分页…（篇幅长时首次打开需要几秒）</p>
        {/* An indeterminate bar, because there is nothing to measure: the parse is one
            WASM call and the layout pass is one synchronous sweep. A moving bar says
            "working" without inventing a percentage. */}
        <div className="docx-settling-bar" role="progressbar" aria-label="正在解析文档">
          <span className="docx-settling-fill" />
        </div>
      </div>
    )
  }
  return (
    <DocxReaderSurface
      key={prepared.revision}
      deckId={deckId}
      prepared={prepared}
      initialPage={initialPage}
      onVisiblePage={onVisiblePage}
      wheelMode={wheelMode}
      zoomLocked={zoomLocked}
    />
  )
}

interface ReaderSurfaceProps {
  deckId: string
  prepared: PreparedDocx
  initialPage: number
  onVisiblePage: (pageIndex: number) => void
  /** What a plain wheel does in the column; Ctrl+wheel always zooms. */
  wheelMode: 'scroll' | 'zoom'
  zoomLocked: boolean
}

function DocxReaderSurface({
  deckId,
  prepared,
  initialPage,
  onVisiblePage,
  wheelMode,
  zoomLocked
}: ReaderSurfaceProps) {
  const editor = useDocxEditor({ document: prepared.parsed })
  const { pagination } = useDocxPagination(editor)
  const [scrollElement, setScrollElement] = useState<HTMLDivElement | null>(null)
  const jumped = useRef(false)
  const lastReported = useRef(initialPage)
  const visibleRef = useRef(onVisiblePage)
  useDocxTabMetrics(deckId, prepared)
  const fullState = useDocxFullState(deckId, prepared.preview === true)
  const [loadingFull, setLoadingFull] = useState(false)
  const previewCount = prepared.pages.length

  useEffect(() => {
    visibleRef.current = onVisiblePage
  }, [onVisiblePage])

  // Reaching the end of the preview is the natural request for the rest of the
  // document. Wait for the viewer's real count first: the initial placeholder is one
  // page, and acting on that would immediately replace the preview.
  useEffect(() => {
    if (!prepared.preview || !prepared.settled || previewCount <= 1) return
    if (initialPage < previewCount - 1) return
    setLoadingFull(true)
    requestFullDocx(deckId)
  }, [deckId, prepared.preview, prepared.settled, previewCount, initialPage])

  const loadFull = (): void => {
    if (!prepared.preview) return
    setLoadingFull(true)
    // Let the "loading" state paint before the complete viewer remounts and paginates.
    window.setTimeout(() => requestFullDocx(deckId), 60)
  }

  const scrollToPage = useCallback(
    (pageIndex: number): void => {
      if (!scrollElement) return
      const mounted = scrollElement.querySelector(
        '[data-docx-page-wrapper][data-index="' + pageIndex + '"]'
      ) as HTMLElement | null
      if (mounted) {
        const containerTop = scrollElement.getBoundingClientRect().top
        scrollElement.scrollTop =
          mounted.getBoundingClientRect().top - containerTop + scrollElement.scrollTop
        return
      }
      const page = prepared.pageSizes[pageIndex] ?? prepared.pageSizes[0]
      if (!page || page.width <= 0) return
      const scale = scrollElement.clientWidth > 0 ? scrollElement.clientWidth / page.width : 1
      // 28px is the engine's default gap between pages; the estimate only has to land
      // close enough for the virtualiser to mount the right window.
      scrollElement.scrollTop = Math.max(0, pageIndex * (page.height * scale + 28))
    },
    [scrollElement, prepared]
  )

  // The engine starts at page 1. A reopened tab asks for the page the reader left
  // on, which is a zero-based index, so the scroller is placed once rather than
  // hidden behind a 1-based conversion at the call site.
  useLayoutEffect(() => {
    if (!scrollElement || jumped.current || prepared.pageSizes.length === 0) return
    scrollToPage(initialPage)
    lastReported.current = initialPage
    jumped.current = true
  }, [scrollElement, initialPage, prepared, scrollToPage])

  useEffect(() => {
    if (!jumped.current) return
    // The controller reports pages one-based; the app stores them zero-based.
    const page = Math.max(0, pagination.currentPage - 1)
    if (page === lastReported.current) return
    lastReported.current = page
    visibleRef.current(page)
  }, [pagination.currentPage])

  // A pager button changes the host's page without scrolling the reader. Only an
  // external change is followed: a page the reader scrolled to is already reported
  // above, and scrolling there again would fight the gesture.
  useEffect(() => {
    if (!jumped.current || initialPage === lastReported.current) return
    lastReported.current = initialPage
    scrollToPage(initialPage)
  }, [initialPage, scrollToPage])

  const virtualization = useMemo(
    () => ({ enabled: true, overscan: 2, scrollElement }),
    [scrollElement]
  )

  /**
   * Wheel zoom for this reader.
   *
   * The viewer is given an explicit zoom once the reader has zoomed at least once; until
   * then it keeps fit-width, which is what makes a page readable when the window is small.
   * Ctrl+wheel works as a trackpad pinch in both modes, so a pinch is never lost.
   */
  const [zoomPercent, setZoomPercent] = useState<number | null>(null)
  const [zoomMenuOpen, setZoomMenuOpen] = useState(false)
  const [zoomDraft, setZoomDraft] = useState('100')
  const zoomDraftRef = useRef('100')
  zoomDraftRef.current = zoomDraft
  const zoomBoxRef = useRef<HTMLDivElement | null>(null)
  /**
   * The zoom being accumulated, in full precision.
   *
   * The committed value is a whole percent, because that is what the viewer takes. Rounding
   * every event to a whole percent threw away the sub-percent movement of a gentle scroll or
   * a trackpad, so a turn either did nothing or jumped two percents at once — the reader
   * steps that feel unsmooth. The exact value is kept here and only the display is rounded.
   */
  const zoomExact = useRef<number | null>(null)
  const zoomFrame = useRef(0)
  /**
   * The last value handed to the viewer, so the wheel can start from it without being a
   * dependency of the listener: rebuilding the listener on every committed percent would
   * drop a frame of the gesture each time.
   */
  const zoomCommitted = useRef<number | null>(null)
  zoomCommitted.current = zoomPercent
  const pageWidth = prepared.pageSizes[0]?.width ?? 0
  const fitWidthPercent =
    pageWidth > 0 && scrollElement && scrollElement.clientWidth > 0
      ? (scrollElement.clientWidth / pageWidth) * 100
      : 100
  const shownPercent = zoomPercent ?? Math.round(fitWidthPercent)

  const commitDocxZoom = (nextPercent: number | null, close: boolean): void => {
    if (nextPercent === null) {
      zoomExact.current = null
      setZoomPercent(null)
      setZoomDraft(String(Math.round(fitWidthPercent)))
    } else {
      const rounded = Math.min(400, Math.max(25, Math.round(nextPercent)))
      zoomExact.current = rounded
      setZoomPercent(rounded)
      setZoomDraft(String(rounded))
    }
    if (close) setZoomMenuOpen(false)
  }

  useEffect(() => {
    if (!zoomMenuOpen) return
    setZoomDraft(String(shownPercent))
    const onDown = (event: PointerEvent): void => {
      if (zoomBoxRef.current && !zoomBoxRef.current.contains(event.target as Node)) {
        const value = Number.parseInt(zoomDraftRef.current, 10)
        commitDocxZoom(Number.isFinite(value) ? value : null, true)
      }
    }
    window.addEventListener('pointerdown', onDown, true)
    return () => window.removeEventListener('pointerdown', onDown, true)
    // Only bind while the popover is open; draft changes during typing must not rebind.
  }, [zoomMenuOpen])

  useEffect(() => {
    const scroller = scrollElement
    if (!scroller) return
    // Touch pinch bypasses the wheel handler; while a pen/eraser is selected it must not
    // zoom the Word page either.
    const onTouchMove = (event: TouchEvent): void => {
      if (zoomLocked && event.touches.length === 2) event.preventDefault()
    }
    if (zoomLocked) scroller.addEventListener('touchmove', onTouchMove, { passive: false })
    const commit = (): void => {
      zoomFrame.current = 0
      const exact = zoomExact.current
      if (exact === null) return
      const rounded = Math.min(400, Math.max(25, Math.round(exact)))
      setZoomPercent((current) => (current === rounded ? current : rounded))
    }
    const onWheel = (event: WheelEvent): void => {
      if (!event.ctrlKey && wheelMode !== 'zoom') return
      // Trackpad pinch is ctrl+wheel; do not let it zoom a document while a pen or eraser
      // is selected.
      if (zoomLocked) {
        event.preventDefault()
        return
      }
      event.preventDefault()
      // A wheel tick is 100 pixels in pixel mode and 3 lines in line mode; without this the
      // same physical notch moved a page by wildly different amounts between devices.
      const delta = event.deltaMode === 1 ? event.deltaY * 16 : event.deltaY
      // Start from the actual fit-width scale, not a hard-coded 100%, or the first wheel
      // tick jumped a narrow fitted document to a much larger zoom.
      const base = zoomExact.current ?? zoomCommitted.current ?? fitWidthPercent
      zoomExact.current = Math.min(400, Math.max(25, base * Math.exp(-delta * 0.0012)))
      // One update per frame rather than one per event: a trackpad reports dozens of tiny
      // deltas per gesture, and re-rendering the viewer for each of them is what made a
      // zoom drag instead of follow the hand.
      if (zoomFrame.current === 0) zoomFrame.current = requestAnimationFrame(commit)
    }
    scroller.addEventListener('wheel', onWheel, { passive: false })
    return () => {
      scroller.removeEventListener('wheel', onWheel)
      if (zoomLocked) scroller.removeEventListener('touchmove', onTouchMove)
      if (zoomFrame.current !== 0) cancelAnimationFrame(zoomFrame.current)
      zoomFrame.current = 0
    }
  }, [scrollElement, wheelMode, zoomLocked, prepared.pageSizes, fitWidthPercent])

  return (
    <div
      className="docx-reader"
      data-testid="docx-reader"
      data-ready="true"
      data-preview={prepared.preview ? 'true' : undefined}
      data-wheel-mode={wheelMode}
      ref={setScrollElement}
    >
      {prepared.preview ? (
        <div className="docx-preview-note" role="status" data-testid="docx-preview-note">
          <span>
            {fullState.requested || loadingFull
              ? '正在加载完整文档…'
              : fullState.pending
                ? '已先显示前 ' + previewCount + ' 页，完整文档已就绪'
                : previewCount > 1
                  ? '已先显示前 ' + previewCount + ' 页预览，正在解析完整文档…'
                  : '已先显示文档开头，正在解析完整文档…'}
          </span>
          {fullState.pending && !fullState.requested && !loadingFull ? (
            <button
              type="button"
              className="docx-preview-action"
              data-testid="docx-preview-load-full"
              onClick={loadFull}
            >
              加载完整文档
            </button>
          ) : null}
        </div>
      ) : null}
      <DocxEditorViewer
        editor={editor}
        className="docx-reader-viewer"
        mode="read-only"
        defaultZoom="fit-width"
        {...(zoomPercent === null ? {} : { zoom: zoomPercent })}
        pageVirtualization={virtualization}
        pageBackgroundColor="#ffffff"
        pageGapBackgroundColor="#e8edf3"
        // Show the approximate layout immediately and let pagination settle underneath.
        //
        // The default hides the whole document behind a "Loading…" pill until the first
        // pagination finishes, which on a vocabulary book is ten seconds of empty window.
        // Painting first means the reader sees the document straight away and the page
        // breaks correct themselves a moment later — and the page being read is on screen
        // during the wait rather than after it.
        deferInitialPaginationPaint={false}
        loadingState={
          <div className="docx-settling" role="status">
            正在排版分页…（可先阅读，页码稍后校正）
          </div>
        }
        onPageCountChange={(count) => notePageCount(deckId, count, prepared.revision)}
      />
      <div className="sc-zoom-box" ref={zoomBoxRef}>
        {zoomMenuOpen ? (
          <div className="sc-zoom-popover" data-testid="docx-zoom-popover">
            <button
              type="button"
              data-testid="docx-zoom-out"
              aria-label="减小缩放"
              onClick={() => commitDocxZoom(shownPercent - 10, false)}
            >
              −
            </button>
            <input
              className="sc-zoom-input"
              data-testid="docx-zoom-input"
              aria-label="缩放百分比"
              value={zoomDraft}
              onChange={(event) => setZoomDraft(event.target.value.replace(/[^0-9]/g, ''))}
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  setZoomDraft(String(shownPercent))
                  setZoomMenuOpen(false)
                  return
                }
                if (event.key !== 'Enter') return
                const value = Number.parseInt(zoomDraft, 10)
                commitDocxZoom(Number.isFinite(value) ? value : null, true)
              }}
            />
            <span>%</span>
            <button
              type="button"
              data-testid="docx-zoom-in"
              aria-label="增大缩放"
              onClick={() => commitDocxZoom(shownPercent + 10, false)}
            >
              +
            </button>
            <button
              type="button"
              data-testid="docx-zoom-reset"
              onClick={() => commitDocxZoom(null, true)}
            >
              还原
            </button>
          </div>
        ) : null}
        <button
          type="button"
          className="sc-zoom"
          data-testid="docx-zoom"
          title="缩放"
          aria-label={'当前缩放 ' + shownPercent + '%，点击调整'}
          onClick={() => {
            setZoomDraft(String(shownPercent))
            setZoomMenuOpen((open) => !open)
          }}
        >
          {shownPercent}%
        </button>
      </div>
    </div>
  )
}
