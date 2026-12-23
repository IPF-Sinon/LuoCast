import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { categoryOf } from '@shared/formats'
import type { CategoryBinding, InkStroke } from '@shared/types'
import { useAppStore } from '../store'
import { PALM_DEFAULT } from '../lib/palm'
import { useBoardVisibility } from '../lib/board-visibility'
import { ContextSubmenu } from './ContextSubmenu'
import { decorationVisibility, visibleStrokes } from '../lib/decorations'
import { useTimedNotice } from '../lib/timed-notice'
import { platform } from '../platform/api'
import { RenderQueue } from '../lib/render'
import { DocxReader } from './DocxView'
import { DocxPageInk } from './DocxPageInk'
import { SheetView } from './SheetView'
import {
  NativePageCanvas,
  PageCanvas,
  SingleColumnView,
  type PageBox,
  type SingleColumnController
} from './SingleColumnView'
import { FloatingBallToolbar, type FabPosition } from './FloatingBallToolbar'
import { Whiteboard } from './Whiteboard'
import { PlayToolbar, type PlayTool } from './PlayToolbar'
import type { TabItem } from '../lib/tabs'
// The reading workspace's own styles. They cannot live in playback.css: that file is only
// imported by the lazily loaded Playback page, so on a cold start the column had no
// overflow and the document could not be scrolled at all.
import '../styles/reader.css'
import { captureSlideSnapshot } from '../lib/slide-snapshot'

export interface InlineReaderProps {
  tab: TabItem
  binding: CategoryBinding
  /** Fullscreen belongs to the shell; the ball only asks for a change. */
  onToggleFullscreen: () => void
}

/**
 * The single-column workspace, mounted in the main window rather than in playback.
 *
 * A document bound to single-column is something you read, not something you present, so it
 * opens here: no thumbnail rail, no pager footer, and no "start presenting" step between the
 * reader and their file. The floating ball carries the tools the footer would otherwise hold.
 *
 * Kept separate from Playback on purpose. Playback takes the whole screen and swaps the app
 * into presentation mode; this stays inside the ordinary window with the tab bar intact,
 * which is what makes it possible to open a second document without leaving.
 */
export function InlineReader({
  tab,
  binding,
  onToggleFullscreen
}: InlineReaderProps): React.JSX.Element {
  const category = categoryOf(tab.filePath)
  const isNative = tab.engineMode === 'native-pptx'
  const decorations = decorationVisibility(tab)

  const [tool, setTool] = useState<PlayTool>('pointer')
  const [popover, setPopover] = useState<'pen' | 'eraser' | null>(null)
  const [penColor, setPenColor] = useState('#ef4444')
  const [penWidth, setPenWidth] = useState(2)
  const [eraserSize, setEraserSize] = useState(18)
  const [expanded, setExpanded] = useState(false)
  const [fabPosition, setFabPosition] = useState<FabPosition | null>(null)
  /** The whiteboard is a scratch surface over the document, not part of it. */
  const { boardOpen, boardClosing, closeBoard, toggleBoard } = useBoardVisibility()
  /**
   * Whether the window is fullscreen.
   *
   * The reader does not own the window, so it asks the host and follows what comes back
   * rather than assuming the toggle succeeded.
   */
  const [fullscreen, setFullscreen] = useState(false)
  /** Where the reading view's context menu is, in window coordinates. */
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null)
  /**
   * What the wheel does in this column.
   *
   * Scrolling is the default: a reader moving through a document reaches for the wheel to
   * move, and zooming instead would be a surprise. Kept per mount rather than saved, which
   * is honest about what it is — a reading preference for this session.
   */
  const [wheelMode, setWheelMode] = useState<'scroll' | 'zoom'>('scroll')
  const [toolbarStyle, setToolbarStyle] = useState(binding.toolbarStyle)
  /** A short message shown after a share, e.g. the path the page was saved to. */
  const { notice: readerNotice, showNotice: showReaderNotice, dismissNotice: dismissReaderNotice } = useTimedNotice()
  /** True while a share is running, so a second press cannot start another. */
  const [sharingPage, setSharingPage] = useState(false)
  /**
   * The page the menu was opened on.
   *
   * Captured when the menu opens rather than read when an item is clicked: the reader may
   * scroll under it, and "share this page" has to mean the page that was right-clicked.
   */
  const [menuPage, setMenuPage] = useState<number | null>(null)
  /** The whole reading surface, for measuring a right-click against the pages inside it. */
  const rootRef = useRef<HTMLDivElement | null>(null)

  // Escape closes the menu; a wheel press does too, because a menu left open over a page
  // that has moved on would act on the wrong page.
  useEffect(() => {
    if (!menu) return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      setMenu(null)
    }
    const onWheel = (): void => setMenu(null)
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('wheel', onWheel, { passive: true })
    return () => {
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('wheel', onWheel)
    }
  }, [menu])

  /**
   * Which page of the reading column a point belongs to.
   *
   * Measured from the page boxes themselves, because the formats do not share one marker: a
   * column page carries data-page, a Word page is wrapped in data-docx-page-wrapper. Falling
   * back to the current page is what the menu did before, so a share could target a page the
   * reader was not looking at.
   */
  const pageAtPoint = useCallback(
    (x: number, y: number): number => {
      const root = rootRef.current
      if (root) {
        const wrappers = root.querySelectorAll<HTMLElement>(
          '.sc-page[data-page], [data-docx-page-wrapper]'
        )
        for (const element of wrappers) {
          const box = element.getBoundingClientRect()
          if (x < box.left || x > box.right || y < box.top || y > box.bottom) continue
          const raw = element.dataset.page ?? element.dataset.index
          const page = Number(raw)
          if (Number.isFinite(page)) return page
        }
      }
      return tab.currentPage
    },
    [tab.currentPage]
  )

  /**
   * Save the page the reader is looking at.
   *
   * The column draws the page in a scroll container, so the capture root is that page's own
   * element, not the whole scroller: capturing the scroller would put every mounted page in
   * one image. The page's ink is already part of its DOM, so nothing has to be composed.
   */
  const sharePage = useCallback(async (format: 'png' | 'html'): Promise<void> => {
    if (sharingPage) return
    setMenu(null)
    // Whichever page the menu was opened on. A column page marks itself data-page; a Word
    // page is wrapped in data-docx-page-wrapper. Looking only for the column marker is why
    // a share from a Word document never found its page at all.
    const target = menuPage ?? tab.currentPage
    const host =
      rootRef.current?.querySelector<HTMLElement>('.sc-page[data-page="' + target + '"]') ??
      rootRef.current?.querySelector<HTMLElement>(
        '[data-docx-page-wrapper][data-index="' + target + '"]'
      ) ??
      null
    // Read the strokes at call time: this callback is created once per render, and the
    // page may have been annotated since.
    const latestTab = useAppStore.getState().tabs.find((entry) => entry.tabId === tab.tabId)
    // Sharing includes the page's annotations regardless of the temporary display switch.
    const pageStrokes = latestTab?.ink.find((entry) => entry.pageIndex === target)?.strokes ?? []
    if (!host) {
      showReaderNotice('这一页还没有绘制完成，稍等一下再分享。')
      return
    }
    setSharingPage(true)
    try {
      const snapshot = await captureSlideSnapshot({
        root: host,
        inkLayer: host.querySelector<HTMLCanvasElement>(
          'canvas.ink-layer, canvas.docx-ink-canvas, canvas[data-testid="single-column-ink"]'
        ),
        state: {
          tab: tab.title,
          deck: tab.title,
          page: target,
          pageCount: tab.pageCount,
          step: 0,
          triggerProgress: {},
          transform: {},
          strokes: pageStrokes
        }
      })
      const result = await platform().saveSlideSnapshot({
        pngBase64: snapshot.pngBase64,
        format,
        title: tab.title,
        pageIndex: target,
        pageCount: tab.pageCount
      })
      if (!result.saved) return
      const saved = format === 'html' ? '本页已保存为 HTML' : '本页已保存为图片' + (result.path ? '：' + result.path : '')
      showReaderNotice(saved, 3000)
    } catch (error) {
      showReaderNotice(error instanceof Error ? error.message : String(error))
    } finally {
      setSharingPage(false)
    }
  }, [sharingPage, tab, menuPage])

  useEffect(() => {
    let cancelled = false
    void platform()
      .isFullscreen()
      .then((on) => {
        if (!cancelled) setFullscreen(on)
      })
      .catch(() => undefined)
    const off = platform().onWindowState((state) => setFullscreen(state.fullscreen))
    return () => {
      cancelled = true
      off()
    }
  }, [])
  const [boardStrokes, setBoardStrokes] = useState<InkStroke[]>([])
  const [boardBackground, setBoardBackground] = useState<'paper' | 'blackboard'>('paper')
  /**
   * The board's own little undo stack.
   *
   * Clearing the board set it to empty with nothing recorded, so the clear could not be
   * taken back — the button greyed out and the strokes were gone. Each edit keeps the
   * previous list so undo restores it, the same way the slide history works.
   */
  const boardPast = useRef<InkStroke[][]>([])
  /**
   * The page's own undo history, for the same reason the board needed one.
   *
   * Undo was "drop the last stroke", which cannot take back a clear: after clearing the
   * list is empty, so undo removed nothing and the annotations were simply gone. Each edit
   * records the list it replaced, and undo restores that.
   */
  const pagePast = useRef<Array<Array<{ pageIndex: number; strokes: InkStroke[] }>>>([])
  /** The Word reader's host element, where the per-page ink layers attach. */
  const [docxHost, setDocxHost] = useState<HTMLDivElement | null>(null)
  const columnRef = useRef<SingleColumnController | null>(null)
  // One queue per reader, so a fast scroll cannot ask for more concurrent renders than the
  // browser can service. The queue holds no resources to release when the reader goes away.
  const queue = useMemo(() => new RenderQueue(), [])

  const strokesOf = useCallback(
    (pageIndex: number): InkStroke[] => visibleStrokes(tab, pageIndex),
    [tab.ink, tab.decorations]
  )

  /** Write the stroke list back and persist it, so a reopen still has the marks. */
  const writeInk = useCallback(
    (pages: Array<{ pageIndex: number; strokes: InkStroke[] }>): void => {
      useAppStore.getState().updateTab(tab.tabId, { ink: pages })
      if (tab.deckId) void platform().saveInk(tab.deckId, pages)
    },
    [tab.tabId, tab.deckId]
  )

  const commitStroke = useCallback(
    (pageIndex: number, stroke: InkStroke): void => {
      pagePast.current.push(tab.ink)
      const existing = tab.ink.find((page) => page.pageIndex === pageIndex)
      const pages = existing
        ? tab.ink.map((page) =>
            page.pageIndex === pageIndex ? { ...page, strokes: [...page.strokes, stroke] } : page
          )
        : [...tab.ink, { pageIndex, strokes: [stroke] }]
      writeInk(pages)
    },
    [tab.ink, writeInk]
  )

  const renderPage = useCallback(
    (index: number, box: PageBox): ReactNode => {
      if (category === 'xls') {
        // The grid scrolls itself, so it is drawn at the box width rather than scaled into it.
        return tab.deckId ? (
          <div className="xls-sheet-column-page" style={{ width: box.width }}>
            <SheetView
              deckId={tab.deckId}
              path={tab.filePath}
              api={platform()}
              pageIndex={index}
              onSelectSheet={(sheetIndex) => useAppStore.getState().setPage(tab.tabId, sheetIndex)}
              strokes={strokesOf(index)}
              drawing={tool !== 'pointer' && decorations.ink}
              tool={tool === 'eraser' ? 'eraser' : 'pen'}
              color={penColor}
              widthPx={penWidth}
              onCommitStroke={(stroke) => commitStroke(index, stroke)}
              onStrokeStart={() => undefined}
            />
          </div>
        ) : null
      }
      if (isNative) {
        return tab.pptxParsed ? (
          <NativePageCanvas
            pageIndex={index}
            presentation={tab.pptxParsed}
            timing={tab.pptxTiming ?? undefined}
            highlights={tab.pptxHighlights ?? undefined}
            size={tab.pageSizes[index]}
          />
        ) : null
      }
      return tab.pdfDoc ? (
        <PageCanvas
          doc={tab.pdfDoc}
          pageIndex={index}
          width={box.width}
          height={box.height}
          zoom={box.zoom}
          queue={queue}
        />
      ) : null
    },
    [category, tab.deckId, tab.filePath, tab.pptxParsed, tab.pdfDoc, tab.tabId, isNative, tool, penColor, penWidth, strokesOf, commitStroke, queue]
  )

  // Word pages take ink: the per-page layer maps a stroke to the page it was drawn on, so
  // the index is the reader's own page index, the same one slides use. The notice that
  // used to explain why page ink was unavailable is gone with the limitation.
  const currentStrokes = strokesOf(tab.currentPage)

  /**
   * A spreadsheet is its own workspace, not a page in a document column.
   *
   * It used to go through SingleColumnView like a PDF, which put the grid on a page-shaped
   * sheet inside an outer scroller: two scrollbars, a paper margin and a large empty band
   * under a short table, plus the reading badge sitting on top of the sheet tabs. The grid
   * already owns scrolling, zooming and ink, so it is given the whole area.
   */
  if (category === 'xls' && tab.deckId) {
    return (
      <div
        className="inline-reader inline-reader-sheet"
        data-testid="inline-reader"
        data-category={category}
      >
        <SheetView
          deckId={tab.deckId}
          path={tab.filePath}
          api={platform()}
          pageIndex={tab.currentPage}
          onSelectSheet={(index) => useAppStore.getState().setPage(tab.tabId, index)}
          strokes={currentStrokes}
          drawing={(tool === 'pen' || tool === 'eraser') && decorations.ink}
          tool={tool === 'eraser' ? 'eraser' : 'pen'}
          color={penColor}
          widthPx={penWidth}
          onCommitStroke={(stroke) => commitStroke(tab.currentPage, stroke)}
          onStrokeStart={() => undefined}
        />
      </div>
    )
  }

  return (
    <div
      ref={rootRef}
      className="inline-reader"
      data-testid="inline-reader"
      data-category={category}
      // Capture, not bubble.
      //
      // The Word viewer's own context menu runs on its root element, calls preventDefault
      // and stops propagation, so a bubble listener here never fired: right-clicking a
      // document showed the library's Copy menu instead of this one. Capture runs first,
      // identifies the page under the pointer, and reserves the event.
      onContextMenuCapture={(event) => {
        // Floating controls and menus are UI chrome; right-clicking them must not open the
        // document's context menu through this capture listener.
        const target = event.target as Element | null
        if (target?.closest('.fab-root, .fab-menu, .play-chrome, .stage-menu, .stage-menu-catcher, button, input, select, textarea')) {
          return
        }
        // While a pen or eraser is active, a right press belongs to drawing, not to a
        // menu; in particular it must not interrupt a touch/pen gesture.
        if (tool !== 'pointer') {
          event.preventDefault()
          event.stopPropagation()
          return
        }
        // A text selection keeps the system menu: copying a passage out of a document is a
        // real thing to want, and this menu cannot do it.
        const selection = window.getSelection()
        if (selection && !selection.isCollapsed && String(selection).trim() !== '') return
        event.preventDefault()
        event.stopPropagation()
        setMenuPage(pageAtPoint(event.clientX, event.clientY))
        setMenu({ x: event.clientX, y: event.clientY })
      }}
    >
      {category === 'docx' && tab.deckId ? (
        // One engine session for the whole document: it paginates once and keeps only
        // the nearby pages mounted, which is what the old per-page renderer could not do.
        <div className="docx-reader-host" ref={setDocxHost}>
          <DocxReader
            key={tab.deckId}
            wheelMode={wheelMode}
            zoomLocked={tool === 'pen' || tool === 'eraser'}
            deckId={tab.deckId}
            initialPage={tab.currentPage}
            onVisiblePage={(page) => {
              if (page !== tab.currentPage) useAppStore.getState().setPage(tab.tabId, page)
            }}
          />
          <DocxPageInk
            host={docxHost}
            strokesOf={strokesOf}
            tool={tool === 'eraser' ? 'eraser' : 'pen'}
            color={penColor}
            widthPx={penWidth}
            drawing={(tool === 'pen' || tool === 'eraser') && decorations.ink}
            // The configured eraser, not the pen: erasing with a 2px pen width under an
            // 18px ring was why the Word eraser felt like a different tool from the one in
            // the show.
            eraserSize={eraserSize}
            palmThreshold={PALM_DEFAULT}
            onCommit={(page, stroke) => commitStroke(page, stroke)}
            // Never fold the ball on its own, the same rule the other surfaces follow.
            onStrokeStart={() => undefined}
          />
        </div>
      ) : (
        <SingleColumnView
          category={category}
          binding={{ ...binding, toolbarStyle }}
          pageCount={tab.pageCount}
          pageSizes={tab.pageSizes}
          renderPage={renderPage}
          strokesOf={strokesOf}
          drawing={(tool === 'pen' || tool === 'eraser') && decorations.ink}
          zoomLocked={tool === 'pen' || tool === 'eraser'}
          tool={tool === 'eraser' ? 'eraser' : 'pen'}
          color={penColor}
          widthPx={penWidth}
          palmThreshold={PALM_DEFAULT}
          wheelMode={wheelMode}
          eraserSize={eraserSize}
          onCommitStroke={commitStroke}
          initialPage={tab.currentPage}
          onVisiblePage={(page) => useAppStore.getState().setPage(tab.tabId, page)}
          // Never fold the ball by itself. Starting a stroke used to put the fan away,
          // which read as the menu closing on its own while the pen was in use.
          onStrokeStart={() => undefined}
          // A sheet owns its ink; without this the same stroke was drawn twice.
          selfAnnotating={category === 'xls'}
          controllerRef={columnRef}
        />
      )}

      {/* The reading position, kept small: the page is what matters. */}
      {!boardOpen && (
        <div className="inline-reader-badge" data-testid="reader-badge">
          {tab.currentPage + 1} / {tab.pageCount}
        </div>
      )}

      {boardOpen && (
        <Whiteboard
          strokes={boardStrokes}
          tool={tool === 'eraser' ? 'eraser' : 'pen'}
          color={penColor}
          widthPx={penWidth}
          eraserSize={eraserSize}
          palmThreshold={PALM_DEFAULT}
          onCommit={(stroke) =>
            setBoardStrokes((prev) => {
              boardPast.current.push(prev)
              return [...prev, stroke]
            })
          }
          // The ^ on the roll bar asks the board to go away. Without this the button was
          // there and inert, which reads as a broken control rather than a missing one.
          onCollapse={closeBoard}
          closing={boardClosing}
          background={boardBackground}
          onBackgroundChange={setBoardBackground}
        />
      )}

      {readerNotice ? (
        <div className="preview-notice" role="status" data-testid="reader-notice">
          <span>{readerNotice}</span>
          <button type="button" onClick={dismissReaderNotice} aria-label="关闭提示">
            ×
          </button>
        </div>
      ) : null}

      {menu ? (
        <>
          <div
            className="stage-menu-catcher"
            onClick={() => setMenu(null)}
            onContextMenu={(event) => {
              event.preventDefault()
              setMenu(null)
            }}
            role="presentation"
          />
          <div
            className="stage-menu"
            data-testid="reader-menu"
            role="menu"
            style={{
              // Clamped so a menu opened near an edge lands fully on screen.
              left: Math.min(menu.x, window.innerWidth - 176),
              top: Math.min(menu.y, window.innerHeight - 248),
              maxHeight: window.innerHeight - 16
            }}
          >
            <button
              type="button"
              role="menuitem"
              data-testid="reader-menu-toolbar-style"
              onClick={() => {
                setToolbarStyle((style) => (style === 'fab' ? 'bar' : 'fab'))
                setMenu(null)
              }}
            >
              {toolbarStyle === 'fab' ? '切换为底栏样式' : '切换为悬浮球样式'}
            </button>
            <button
              type="button"
              role="menuitem"
              data-testid="reader-menu-prev"
              disabled={tab.currentPage <= 0}
              onClick={() => {
                setMenu(null)
                const page = Math.max(0, tab.currentPage - 1)
                // Move the host and the column together: the column follows the page the
                // app reports, and scrolling here alone would fight that.
                useAppStore.getState().setPage(tab.tabId, page)
                columnRef.current?.scrollToPage(page)
              }}
            >
              上一页
            </button>
            <button
              type="button"
              role="menuitem"
              data-testid="reader-menu-next"
              disabled={tab.currentPage >= tab.pageCount - 1}
              onClick={() => {
                setMenu(null)
                const page = Math.min(tab.pageCount - 1, tab.currentPage + 1)
                useAppStore.getState().setPage(tab.tabId, page)
                columnRef.current?.scrollToPage(page)
              }}
            >
              下一页
            </button>

            <ContextSubmenu
              label={sharingPage ? '正在分享…' : '分享本页'}
              testId="reader-menu-share"
              disabled={sharingPage}
            >
              <button
                type="button"
                role="menuitem"
                data-testid="reader-menu-share-html"
                disabled={sharingPage}
                onClick={() => void sharePage('html')}
              >
                网页（HTML）
              </button>
              <button
                type="button"
                role="menuitem"
                data-testid="reader-menu-share-png"
                disabled={sharingPage}
                onClick={() => void sharePage('png')}
              >
                图片（PNG）
              </button>
            </ContextSubmenu>
            <ContextSubmenu label="滚轮行为" testId="reader-menu-wheel">
              <button
                type="button"
                role="menuitemradio"
                aria-checked={wheelMode === 'zoom'}
                data-testid="reader-menu-wheel-zoom"
                onClick={() => {
                  setWheelMode('zoom')
                  setMenu(null)
                }}
              >
                {wheelMode === 'zoom' ? '✓ ' : ''}缩放
              </button>
              <button
                type="button"
                role="menuitemradio"
                aria-checked={wheelMode === 'scroll'}
                data-testid="reader-menu-wheel-scroll"
                onClick={() => {
                  setWheelMode('scroll')
                  setMenu(null)
                }}
              >
                {wheelMode === 'scroll' ? '✓ ' : ''}滚动
              </button>
            </ContextSubmenu>
            <button
              type="button"
              role="menuitem"
              data-testid="reader-menu-fullscreen"
              onClick={() => {
                setMenu(null)
                onToggleFullscreen()
              }}
            >
              {fullscreen ? '退出全屏' : '全屏'}
            </button>
          </div>
        </>
      ) : null}

      {toolbarStyle === 'fab' ? (
      <FloatingBallToolbar
        tool={tool}
        boardOpen={boardOpen}
        canUndo={boardOpen ? boardPast.current.length > 0 : pagePast.current.length > 0}
        penColor={penColor}
        penWidth={penWidth}
        eraserSize={eraserSize}
        visible
        expanded={expanded}
        popover={popover}
        position={fabPosition}
        boundsRef={rootRef}
        onPosition={setFabPosition}
        onToggle={() => setExpanded((open) => !open)}
        onTool={(next) => {
          // Choosing a tool does not put the fan away. A presenter picks up the pen and
          // then adjusts the colour, the width or the eraser size — closing the menu on the
          // first choice made every one of those a second trip through the ball. The fan
          // closes when a stroke starts, or when the ball itself is tapped.
          setTool(next)
        }}
        onPopover={setPopover}
        onColor={setPenColor}
        onWidth={setPenWidth}
        onEraserSize={setEraserSize}
        onUndo={() => {
          // The board is its own surface with its own strokes; undo and clear have to act
          // on whichever one is on screen. Without this the whiteboard's clear button
          // wiped the page's annotations and left the board untouched.
          if (boardOpen) {
            const previous = boardPast.current.pop()
            if (previous) setBoardStrokes(previous)
            return
          }
          const previous = pagePast.current.pop()
          if (previous) writeInk(previous)
        }}
        onClear={() => {
          if (boardOpen) {
            // Record the clear so it can be undone: the board's strokes are not kept
            // anywhere else, and a clear with no history is a one-way door.
            setBoardStrokes((prev) => {
              boardPast.current.push(prev)
              return []
            })
            return
          }
          // With ink hidden, clearing would delete strokes the reader cannot see. The clear
          // is recorded and therefore undoable, but a delete of invisible content is still
          // a surprise: ask for the ink to be shown first.
          if (decorations.ink === false) {
            showReaderNotice('批注已隐藏，先勾选“显示修饰 → 批注”再清除。')
            return
          }
          // Recorded, so clearing the page is not a one-way door either.
          pagePast.current.push(tab.ink)
          // A page with no entry yet is created rather than skipped: mapping over tab.ink
          // left the array untouched, so "clear" on a page whose strokes had not been
          // recorded did nothing at all and looked broken.
          const hasEntry = tab.ink.some((page) => page.pageIndex === tab.currentPage)
          const pages = hasEntry
            ? tab.ink.map((page) =>
                page.pageIndex === tab.currentPage ? { ...page, strokes: [] } : page
              )
            : [...tab.ink, { pageIndex: tab.currentPage, strokes: [] }]
          writeInk(pages)
        }}
        onToggleBoard={() => {
          // Opening the board is not a request to fold the ball; it stays where the
          // presenter left it.
          toggleBoard()
        }}
        onEnd={onToggleFullscreen}
        fullscreen={fullscreen}
        // The host reports the resulting state through window:state, so the toggle does
        // not have to guess when the transition finished.
        onToggleFullscreen={onToggleFullscreen}
      />
      ) : (
        <PlayToolbar
          tool={tool}
          boardOpen={boardOpen}
          canUndo={boardOpen ? boardPast.current.length > 0 : pagePast.current.length > 0}
          penColor={penColor}
          penWidth={penWidth}
          eraserSize={eraserSize}
          visible
          popover={popover}
          pageIndex={tab.currentPage}
          pageCount={tab.pageCount}
          onTool={setTool}
          onPopover={setPopover}
          onColor={setPenColor}
          onWidth={setPenWidth}
          onEraserSize={setEraserSize}
          onPrev={() => {
            const page = Math.max(0, tab.currentPage - 1)
            useAppStore.getState().setPage(tab.tabId, page)
            columnRef.current?.scrollToPage(page)
          }}
          onNext={() => {
            const page = Math.min(tab.pageCount - 1, tab.currentPage + 1)
            useAppStore.getState().setPage(tab.tabId, page)
            columnRef.current?.scrollToPage(page)
          }}
          onJumpToPage={(page) => {
            const next = Math.max(0, Math.min(tab.pageCount - 1, page - 1))
            useAppStore.getState().setPage(tab.tabId, next)
            columnRef.current?.scrollToPage(next)
          }}
          onToggleBoard={toggleBoard}
          onUndo={() => {
            if (boardOpen) {
              const previous = boardPast.current.pop()
              if (previous) setBoardStrokes(previous)
              return
            }
            const previous = pagePast.current.pop()
            if (previous) writeInk(previous)
          }}
          onClear={() => {
            if (boardOpen) {
              setBoardStrokes((prev) => {
                boardPast.current.push(prev)
                return []
              })
              return
            }
            if (decorations.ink === false) {
              showReaderNotice('批注已隐藏，先勾选“显示修饰 → 批注”再清除。')
              return
            }
            pagePast.current.push(tab.ink)
            const hasEntry = tab.ink.some((page) => page.pageIndex === tab.currentPage)
            const pages = hasEntry
              ? tab.ink.map((page) =>
                  page.pageIndex === tab.currentPage ? { ...page, strokes: [] } : page
                )
              : [...tab.ink, { pageIndex: tab.currentPage, strokes: [] }]
            writeInk(pages)
          }}
          onEnd={onToggleFullscreen}
        />
      )}
    </div>
  )
}