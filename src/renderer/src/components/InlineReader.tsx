import { useCallback, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { categoryOf } from '@shared/formats'
import type { CategoryBinding, InkStroke, ToolbarStyle, ViewMode } from '@shared/types'
import { useAppStore } from '../store'
import { platform } from '../platform/api'
import { RenderQueue } from '../lib/render'
import { DocxColumnPage } from './DocxView'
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
  /** The ball offers this; the reader is already in single-column, so it returns to slides. */
  onSwitchToSlides: () => void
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
  onToggleFullscreen,
  onSwitchToSlides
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
  const [boardStrokes, setBoardStrokes] = useState<InkStroke[]>([])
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
      if (category === 'docx') {
        return tab.deckId ? <DocxColumnPage deckId={tab.deckId} pageIndex={index} box={box} /> : null
      }
      if (category === 'xls') {
        // The grid scrolls itself, so it is drawn at the box width rather than scaled into it.
        return tab.deckId ? (
          <div className="sheet-column-page" style={{ width: box.width }}>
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
              onStrokeStart={() => setExpanded(false)}
            />
          </div>
        ) : null
      }
      if (isNative) {
        return tab.nativeDeck ? (
          <NativePageCanvas deck={tab.nativeDeck} pageIndex={index} />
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
    [category, tab.deckId, tab.filePath, tab.nativeDeck, tab.pdfDoc, tab.tabId, isNative, tool, penColor, penWidth, strokesOf, commitStroke, queue]
  )

  const currentStrokes = strokesOf(tab.currentPage)

  return (
    <div className="inline-reader" data-testid="inline-reader" data-category={category}>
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
        onCommitStroke={commitStroke}
        initialPage={tab.currentPage}
        onVisiblePage={(page) => useAppStore.getState().setPage(tab.tabId, page)}
        onStrokeStart={() => setExpanded(false)}
        controllerRef={columnRef}
      />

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
          onCommit={(stroke) => setBoardStrokes((prev) => [...prev, stroke])}
        />
      )}

      <FloatingBallToolbar
        tool={tool}
        boardOpen={boardOpen}
        canUndo={currentStrokes.length > 0}
        penColor={penColor}
        penWidth={penWidth}
        eraserSize={eraserSize}
        visible
        expanded={expanded}
        popover={popover}
        viewMode="single-column"
        toolbarStyle={'fab' as ToolbarStyle}
        position={fabPosition}
        onPosition={setFabPosition}
        onToggle={() => setExpanded((open) => !open)}
        onTool={(next) => {
          setTool(next)
          setExpanded(false)
        }}
        onPopover={setPopover}
        onColor={setPenColor}
        onWidth={setPenWidth}
        onEraserSize={setEraserSize}
        onUndo={() => {
          const pages = tab.ink.map((page) =>
            page.pageIndex === tab.currentPage
              ? { ...page, strokes: page.strokes.slice(0, -1) }
              : page
          )
          writeInk(pages)
        }}
        onClear={() => {
          const pages = tab.ink.map((page) =>
            page.pageIndex === tab.currentPage ? { ...page, strokes: [] } : page
          )
          writeInk(pages)
        }}
        onToggleBoard={() => {
          setBoardOpen((open) => !open)
          setExpanded(false)
        }}
        onViewMode={(_mode: ViewMode) => onSwitchToSlides()}
        onToolbarStyle={() => undefined}
        onEnd={onToggleFullscreen}
      />
    </div>
  )
}
