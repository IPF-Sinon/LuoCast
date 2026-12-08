import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties } from 'react'
import type { InkStroke } from '@shared/types'
import { InkLayer } from './InkLayer'
import { loadSheet, cachedSheet } from '../lib/sheet/registry'
import type { MergedRegion, SheetKind, SheetSource, SpreadsheetModel } from '../lib/sheet/types'

/** A cell's text with the kind that decides its alignment. */
interface SheetCellText {
  text: string
  kind: SheetKind
}
import '../styles/sheet.css'

/** Default row height and column width, in CSS pixels. */
/** Height of a row the file does not size, close to what WPS shows for an empty sheet. */
const DEFAULT_ROW_HEIGHT = 20
const COL_WIDTH = 96
/** Width of the row-number gutter and height of the header row. */
const GUTTER = 48
const HEADER_HEIGHT = 30

/**
 * Rows fetched at once.
 *
 * A window rather than the whole sheet: the Rust side caps a single call, and asking
 * for everything would send megabytes across IPC to draw a screenful.
 */
const WINDOW_ROWS = 500

/**
 * A spreadsheet, drawn as a real grid.
 *
 * The grid is HTML rather than a canvas so the text stays sharp and selectable at any
 * zoom, which is the same reason DocxView draws pages as HTML.
 *
 * Two things are deliberately unlike a plain table:
 *
 * - Cells are POSITIONED, not flowed. The IPC payload is sparse — an empty cell and an
 *   empty row are omitted — so laying the returned rows out as consecutive flex items
 *   collapsed every gap. A sheet with a blank row 6 drew row 7 directly under row 5,
 *   and a row whose values start at column D drew them under column A. Position comes
 *   from the column-width prefix sums and the absolute row index instead.
 * - The header, the row numbers and the grid scroll together. They are separate
 *   elements rather than sticky cells, because a merged cell spanning the frozen
 *   columns cannot be expressed as a sticky cell, but they are driven from one scroll
 *   position so the letters stay over their columns.
 */
export interface SheetViewProps {
  deckId: string
  /** The file to open. */
  path: string
  api: SheetSource
  /** Page the reader is on, which selects the sheet tab. */
  pageIndex: number
  /** A sheet tab was chosen. */
  onSelectSheet: (sheetIndex: number) => void
  /** Fit the sheet to the window rather than scrolling it. */
  fit?: boolean
  strokes: InkStroke[]
  drawing: boolean
  tool: 'pen' | 'eraser'
  color: string
  widthPx: number
  onCommitStroke: (stroke: InkStroke) => void
  onStrokeStart?: () => void
  onDoubleClick?: () => void
}

/** Column letters: A, B, ... Z, AA, AB, ... */
export function columnName(index: number): string {
  let name = ''
  let value = index
  while (value >= 0) {
    name = String.fromCharCode(65 + (value % 26)) + name
    value = Math.floor(value / 26) - 1
  }
  return name
}

/**
 * Which columns a row draws, given the merges that start on it.
 *
 * Kept exported because the merge rules are what the geometry tests pin.
 */
export function coveredBy(merges: MergedRegion[], row: number, col: number): MergedRegion | null {
  for (const region of merges) {
    if (
      row >= region.firstRow &&
      row <= region.lastRow &&
      col >= region.firstCol &&
      col <= region.lastCol
    ) {
      return region
    }
  }
  return null
}

export function SheetView(props: SheetViewProps) {
  const [model, setModel] = useState<SpreadsheetModel | null>(
    () => cachedSheet(props.deckId, {}) ?? null
  )
  const [error, setError] = useState('')
  const [zoom, setZoom] = useState(1)
  const scrollerRef = useRef<HTMLDivElement | null>(null)
  const headerCellsRef = useRef<HTMLDivElement | null>(null)
  const gutterCellsRef = useRef<HTMLDivElement | null>(null)

  // The sheet a page index selects. A workbook is one document with several sheets, so
  // the page the reader is on picks the tab rather than a page within one sheet.
  const sheetName = useMemo(() => {
    if (!model) return undefined
    return model.sheets[props.pageIndex] ?? model.sheets[0]
  }, [model, props.pageIndex])

  useEffect(() => {
    let cancelled = false
    const request = { sheet: sheetName, rowCount: WINDOW_ROWS }
    void loadSheet(props.deckId, props.api, props.path, request).then(
      (loaded) => {
        if (!cancelled) {
          setModel(loaded)
          setError('')
        }
      },
      (failure: unknown) => {
        if (!cancelled) setError(failure instanceof Error ? failure.message : String(failure))
      }
    )
    return () => {
      cancelled = true
    }
  }, [props.deckId, props.api, props.path, sheetName])

  const book = model
  const sheet = book?.sheet ?? null

  /** Column widths, from the file where it states one and the default otherwise. */
  const widths = useMemo(() => {
    const stated = new Map<number, number>()
    for (const width of sheet?.colWidths ?? []) stated.set(width.col, width.width)
    return stated
  }, [sheet])

  const widthOf = useCallback(
    (col: number): number => widths.get(col) ?? COL_WIDTH,
    [widths]
  )

  /**
   * Ctrl+wheel zooms, matching the pinch gesture the reading column offers.
   *
   * Attached to the scroller itself rather than to the window, and guarded so the
   * reading column's own handler does not also act on the gesture: two zooms per wheel
   * tick made the grid jump.
   */
  useEffect(() => {
    const scroller = scrollerRef.current
    if (!scroller) return
    const onWheel = (event: WheelEvent): void => {
      if (!event.ctrlKey) return
      event.preventDefault()
      event.stopPropagation()
      setZoom((current) => Math.min(3, Math.max(0.5, current - event.deltaY * 0.001)))
    }
    scroller.addEventListener('wheel', onWheel, { passive: false })
    return () => scroller.removeEventListener('wheel', onWheel)
  }, [sheet, error])

  /** Keep the frozen header and gutter over the columns and rows they belong to. */
  const syncScroll = useCallback((): void => {
    const scroller = scrollerRef.current
    if (!scroller) return
    const header = headerCellsRef.current
    const gutter = gutterCellsRef.current
    if (header) header.style.transform = 'translateX(' + -scroller.scrollLeft + 'px)'
    if (gutter) gutter.style.transform = 'translateY(' + -scroller.scrollTop + 'px)'
  }, [])

  /**
   * Row heights: the file's own, with a default for the rest.
   *
   * Kept as a sorted list plus prefix sums of the *difference* from the default, so the
   * top of any row and the whole grid height are O(log n) without allocating an array the
   * length of the sheet — a workbook may claim a million rows.
   */
  const statedHeights = useMemo(() => {
    const rows = [...(sheet?.rowHeights ?? [])].sort((a, b) => a.row - b.row)
    const prefix: number[] = []
    let delta = 0
    for (const entry of rows) {
      delta += entry.height - DEFAULT_ROW_HEIGHT
      prefix.push(delta)
    }
    return { rows, prefix, totalDelta: delta }
  }, [sheet?.rowHeights])

  const heightOf = useCallback(
    (row: number): number => {
      // A stated height for exactly this row, if any.
      const { rows } = statedHeights
      let low = 0
      let high = rows.length - 1
      while (low <= high) {
        const mid = (low + high) >> 1
        const current = rows[mid].row
        if (current === row) return rows[mid].height
        if (current < row) low = mid + 1
        else high = mid - 1
      }
      return DEFAULT_ROW_HEIGHT
    },
    [statedHeights]
  )

  /** Top of a row: the default height for every row before it, plus the stated deltas. */
  const rowTop = useCallback(
    (row: number): number => {
      const { rows, prefix } = statedHeights
      let low = 0
      let high = rows.length - 1
      let extra = 0
      while (low <= high) {
        const mid = (low + high) >> 1
        if (rows[mid].row < row) {
          extra = prefix[mid]
          low = mid + 1
        } else {
          high = mid - 1
        }
      }
      return (row - (sheet?.firstRow ?? 0)) * DEFAULT_ROW_HEIGHT + extra
    },
    [statedHeights, sheet?.firstRow]
  )

  if (error) {
    return (
      <div className="xls-sheet-error" data-testid="sheet-error">
        {error}
      </div>
    )
  }
  if (!book || !sheet) {
    return <div className="xls-sheet-loading" data-testid="sheet-loading" />
  }

  const cols = sheet.colCount
  const merges = sheet.merges
  // Columns are absolute sheet indices, and a sheet's data need not start at A1, so
  // the drawn columns are the range the window actually covers.
  const firstCol = sheet.firstCol
  const drawnCols = Array.from({ length: cols }, (_, offset) => firstCol + offset)

  /**
   * Left edge of each drawn column: the prefix sum of the widths before it.
   *
   * A map rather than an array because the keys are absolute column indices, and a
   * sheet whose data starts at column C has no entry for A or B.
   */
  const colLeft = new Map<number, number>()
  let acc = 0
  for (const col of drawnCols) {
    colLeft.set(col, acc)
    acc += widthOf(col)
  }
  const totalWidth = acc

  const firstRow = sheet.firstRow


  const gridHeight = Math.max(
    DEFAULT_ROW_HEIGHT,
    (sheet.rowCount - firstRow) * DEFAULT_ROW_HEIGHT + statedHeights.totalDelta
  )

  /**
   * Rows that carry data, keyed by absolute index.
   *
   * The value KEEPS its kind, not just its text: a number is right-aligned and a date is
   * centred, which is how a spreadsheet reads. Reducing the cell to a string here threw
   * that away before the renderer could use it, so every cell came out left-aligned.
   */
  const rowsByIndex = new Map<number, Map<number, SheetCellText>>()
  let lastRowWithData = firstRow - 1
  for (const row of sheet.rows) {
    const cells = new Map<number, SheetCellText>()
    for (const cell of row.cells) cells.set(cell.col, { text: cell.text, kind: cell.kind })
    rowsByIndex.set(row.row, cells)
    if (row.row > lastRowWithData) lastRowWithData = row.row
  }

  // Blank rows are kept: a sheet with row 6 empty must still leave row 6's space, and
  // zebra striping only lines up if every row is accounted for.
  const drawnRows = Array.from(
    { length: Math.max(0, lastRowWithData - firstRow + 1) },
    (_, offset) => firstRow + offset
  )

  const gridStyle: CSSProperties = {
    width: totalWidth,
    height: gridHeight,
    // Zoom scales the content once. The scroll extent comes from the wrapper, which is
    // sized to the scaled value: multiplying the width here as well made the scrollbar
    // twice as long as the grid.
    transform: zoom === 1 ? undefined : 'scale(' + zoom + ')',
    transformOrigin: 'top left'
  }

  return (
    <div className="xls-sheet-view" data-testid="sheet-view" onDoubleClick={props.onDoubleClick}>
      <div className="xls-sheet-grid-wrap">
        <div className="xls-sheet-header" style={{ height: HEADER_HEIGHT }}>
          <div className="xls-sheet-header-corner" style={{ width: GUTTER, minWidth: GUTTER }} />
          {/* Fills the strip to the right of the last column, so a sheet narrower than
              the window does not leave the frozen band stopping halfway across. */}
          <div className="xls-sheet-header-filler" aria-hidden="true" />
          <div
            className="xls-sheet-header-clip"
            // Ordered after the filler in the flex line: the filler sits at the end of the
            // strip even though it is declared before it.
            style={{ flex: '0 0 auto', minWidth: 0, overflow: 'hidden', order: 2 }}
          >
            <div
              className="xls-sheet-header-cells"
              ref={headerCellsRef}
              style={{ width: totalWidth * zoom }}
            >
              {drawnCols.map((col) => (
                <div
                  key={col}
                  className="xls-sheet-header-cell"
                  style={{ width: widthOf(col) * zoom, minWidth: widthOf(col) * zoom }}
                >
                  {columnName(col)}
                </div>
              ))}
            </div>
          </div>
        </div>

        <div className="xls-sheet-body">
          <div className="xls-sheet-gutter" style={{ width: GUTTER, minWidth: GUTTER }}>
            <div ref={gutterCellsRef} style={{ willChange: 'transform' }}>
              {drawnRows.map((row) => (
                <div
                  key={row}
                  className="xls-sheet-gutter-cell"
                  style={{ height: heightOf(row) * zoom }}
                >
                  {row + 1}
                </div>
              ))}
            </div>
            {/* Outside the translated strip, so it stays put while the numbers scroll. */}
            <div className="xls-sheet-gutter-filler" aria-hidden="true" />
          </div>

          <div className="xls-sheet-scroller" ref={scrollerRef} onScroll={syncScroll}>
            <div
              className="xls-sheet-scaled"
              style={{ width: totalWidth * zoom, height: gridHeight * zoom }}
            >
              <div className="xls-sheet-grid" style={gridStyle} data-testid="sheet-grid">
                {/* Row bands. Drawn per row so the stripe and the horizontal rules stay
                    under the sparse cells without needing a placeholder cell for every
                    empty position. */}
                {drawnRows.map((row) => (
                  <div
                    key={'band' + row}
                    className="xls-sheet-band"
                    data-even={row % 2 === 0}
                    style={{ top: rowTop(row), height: heightOf(row), width: totalWidth }}
                  />
                ))}
                {/* Vertical rules, one per drawn column. */}
                {drawnCols.map((col) => (
                  <div
                    key={'rule' + col}
                    className="xls-sheet-col-rule"
                    style={{ left: colLeft.get(col) ?? 0, width: widthOf(col), height: gridHeight }}
                  />
                ))}

                {/* Values. A cell inside a merge is skipped: the merge draws it, once,
                    at its top-left, so the value cannot appear twice. */}
                {drawnRows.map((row) => {
                  const cells = rowsByIndex.get(row)
                  if (!cells) return null
                  return Array.from(cells.entries()).map(([col, cell]) => {
                    if (coveredBy(merges, row, col)) return null
                    const left = colLeft.get(col)
                    // A value outside the drawn column range belongs to a column this
                    // window does not cover; skipping is better than drawing it at 0.
                    if (left === undefined) return null
                    const width = widthOf(col)
                    return (
                      <div
                        key={row + ':' + col}
                        className={
                          'xls-sheet-cell xls-sheet-cell-placed xls-kind-' + cell.kind
                        }
                        style={{ left, top: rowTop(row), width, height: heightOf(row) }}
                        title={cell.text}
                      >
                        {cell.text}
                      </div>
                    )
                  })
                })}

                {/* Merged blocks, drawn last so they sit over the bands. */}
                {merges.map((region) => {
                  const anchorRow = Math.max(region.firstRow, firstRow)
                  const anchorCol = Math.max(region.firstCol, firstCol)
                  const lastCol = Math.min(region.lastCol, firstCol + cols - 1)
                  if (lastCol < firstCol || anchorRow > region.lastRow) return null
                  const left = colLeft.get(anchorCol)
                  if (left === undefined) return null
                  let width = 0
                  for (let col = anchorCol; col <= lastCol; col += 1) width += widthOf(col)
                  let height = 0
                  for (let row = anchorRow; row <= region.lastRow; row += 1) height += heightOf(row)
                  const anchor =
                    rowsByIndex.get(region.firstRow)?.get(region.firstCol) ??
                    ({ text: '', kind: 'text' } as SheetCellText)
                  const text = anchor.text
                  return (
                    <div
                      key={'merge' + region.firstRow + ':' + region.firstCol}
                      className={'xls-sheet-cell xls-sheet-merged xls-kind-' + anchor.kind}
                      style={{ left, top: rowTop(anchorRow), width, height }}
                      title={text}
                    >
                      {text}
                    </div>
                  )
                })}

                {/* The annotation layer is sized to the CONTENT and lives inside the
                    scaled grid, so a stroke stays on its cell through scrolling and
                    zooming. It is the only ink layer for a sheet: the reading column
                    does not add a second one. */}
                <div
                  className="xls-sheet-ink"
                  style={{ width: totalWidth, height: gridHeight }}
                >
                  <InkLayer
                    boxWidth={totalWidth}
                    boxHeight={gridHeight}
                    strokes={props.strokes}
                    drawing={props.drawing}
                    tool={props.tool}
                    color={props.color}
                    widthPx={props.widthPx}
                    onCommit={props.onCommitStroke}
                  />
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      <div className="xls-sheet-tabs" data-testid="sheet-tabs">
        {book.sheets.map((name, index) => (
          <button
            key={name}
            type="button"
            className={'xls-sheet-tab' + (index === props.pageIndex ? ' xls-sheet-tab-active' : '')}
            onClick={() => props.onSelectSheet(index)}
          >
            {name}
          </button>
        ))}
        <span className="xls-sheet-status">
          {sheet.rows.length} / {sheet.rowCount} 行
          {book.encoding === 'gbk' ? ' · GBK' : ''}
        </span>
      </div>
    </div>
  )
}