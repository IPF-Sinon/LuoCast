import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { categoryOf } from '@shared/formats'
import type { CategoryBinding, InkStroke } from '@shared/types'
import { useAppStore } from '../store'
import { PALM_DEFAULT } from '../lib/palm'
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
import type { PlayTool } from './PlayToolbar'
import type { TabItem } from '../lib/tabs'
// The reading workspace's own styles. They cannot live in playback.css: that file is only
// imported by the lazily loaded Playback page, so on a cold start the column had no
// overflow and the document could not be scrolled at all.
import '../styles/reader.css'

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

  const [tool, setTool] = useState<PlayTool>('pointer')
  const [popover, setPopover] = useState<'pen' | 'eraser' | null>(null)
  const [penColor, setPenColor] = useState('#ef4444')
  const [penWidth, setPenWidth] = useState(2)
  const [eraserSize, setEraserSize] = useState(18)
  const [expanded, setExpanded] = useState(false)
  const [fabPosition, setFabPosition] = useState<FabPosition | null>(null)
  /** The whiteboard is a scratch surface over the document, not part of it. */
  const [boardOpen, setBoardOpen] = useState(false)
  /**
   * Whether the window is fullscreen.
   *
   * The reader does not own the window, so it asks the host and follows what comes back
   * rather than assuming the toggle succeeded.
   */
  const [fullscreen, setFullscreen] = useState(false)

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
    (pageIndex: number): InkStroke[] =>
      tab.ink.find((page) => page.pageIndex === pageIndex)?.strokes ?? [],
    [tab.ink]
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
              drawing={tool !== 'pointer'}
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
          drawing={tool === 'pen' || tool === 'eraser'}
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
    <div className="inline-reader" data-testid="inline-reader" data-category={category}>
      {category === 'docx' && tab.deckId ? (
        // One engine session for the whole document: it paginates once and keeps only
        // the nearby pages mounted, which is what the old per-page renderer could not do.
        <div className="docx-reader-host" ref={setDocxHost}>
          <DocxReader
            key={tab.deckId}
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
            drawing={tool === 'pen' || tool === 'eraser'}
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
          binding={binding}
          pageCount={tab.pageCount}
          pageSizes={tab.pageSizes}
          renderPage={renderPage}
          strokesOf={strokesOf}
          drawing={tool === 'pen' || tool === 'eraser'}
          tool={tool === 'eraser' ? 'eraser' : 'pen'}
          color={penColor}
          widthPx={penWidth}
          palmThreshold={PALM_DEFAULT}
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
          onCollapse={() => setBoardOpen(false)}
        />
      )}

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
          setBoardOpen((open) => !open)
        }}
        onEnd={onToggleFullscreen}
        fullscreen={fullscreen}
        // The host reports the resulting state through window:state, so the toggle does
        // not have to guess when the transition finished.
        onToggleFullscreen={onToggleFullscreen}
      />
    </div>
  )
}