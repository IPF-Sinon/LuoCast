/**
 * Gives a table row the height PowerPoint gives it.
 *
 * A row's stored height is a minimum, not a fixed size: PowerPoint grows the row when a
 * cell's text needs more room. The library instead sizes the rows as percentages of the
 * graphic frame's extent, so a deck whose stored row heights are shorter than the frame
 * (chr2 page 12: rows total 475px inside a 544px frame, with a 25px header holding 28pt
 * text) draws every row short and the header text spills above the table. The answer
 * frames, which are separate shapes at fixed coordinates, then sit below their blanks.
 *
 * The pass measures each row's content and keeps the stored height as the floor. Merged
 * cells (rowSpan) spread their content across the rows they cover, the way PowerPoint
 * grows the rows of a merged cell together.
 */

/** EMU per CSS pixel: 914400 EMU per inch, 96 pixels per inch. */
const EMU_PER_PX = 914400 / 96

/** A row height in slide pixels. */
export interface TableRowHeights {
  heights: number[]
  total: number
  changed: boolean
}

/** Effective heights: each stored height is a floor for the row's content. */
export function effectiveRowHeights(
  storedPx: number[],
  requiredPx: number[]
): TableRowHeights {
  const heights = storedPx.map((height, index) =>
    Math.max(Number.isFinite(height) ? height : 0, requiredPx[index] ?? 0)
  )
  const total = heights.reduce((sum, height) => sum + height, 0)
  const changed = heights.some(
    (height, index) => height > (Number.isFinite(storedPx[index]) ? storedPx[index] : 0) + 0.5
  )
  return { heights, total, changed }
}

/**
 * Spread a merged cell's required height across the rows it covers.
 * `needed` is the height the cell wants beyond what the rows already claim.
 */
export function distributeSpan(
  requiredPx: number[],
  storedPx: number[],
  firstRow: number,
  rowSpan: number,
  cellPx: number
): void {
  const span = Math.max(1, Math.min(rowSpan, requiredPx.length - firstRow))
  let covered = 0
  for (let row = firstRow; row < firstRow + span; row += 1) {
    covered += Math.max(storedPx[row] ?? 0, requiredPx[row] ?? 0)
  }
  const needed = cellPx - covered
  if (!(needed > 0)) return
  const each = needed / span
  for (let row = firstRow; row < firstRow + span; row += 1) {
    requiredPx[row] = Math.max(requiredPx[row] ?? 0, (storedPx[row] ?? 0) + each)
  }
}

/** The content height of a cell's text body, in slide pixels. */
function cellContentPx(td: HTMLTableCellElement, scale: number): number {
  const body = td.querySelector<HTMLElement>('[data-rpv-table-text-body]')
  if (!body) return 0
  const style = getComputedStyle(body)
  const padding = Number.parseFloat(style.paddingTop) + Number.parseFloat(style.paddingBottom)
  let height = 0
  for (const paragraph of body.querySelectorAll<HTMLElement>('[data-rpv-text-paragraph]')) {
    const paragraphStyle = getComputedStyle(paragraph)
    const marginTop = Number.parseFloat(paragraphStyle.marginTop)
    const marginBottom = Number.parseFloat(paragraphStyle.marginBottom)
    height += paragraph.getBoundingClientRect().height / scale
    if (Number.isFinite(marginTop)) height += marginTop
    if (Number.isFinite(marginBottom)) height += marginBottom
  }
  return height + (Number.isFinite(padding) ? padding : 0)
}

export interface TableNodeHeight {
  id: string
  /** Stored row heights in EMU, as the slide model holds them. */
  rowHeights: number[]
}

export function applyTableRowHeights(
  root: HTMLElement,
  tables: TableNodeHeight[],
  slideWidthPx: number
): void {
  if (tables.length === 0 || !(slideWidthPx > 0)) return
  const scale = root.getBoundingClientRect().width / slideWidthPx
  if (!(scale > 0.01)) return
  const byId = new Map(tables.map((table) => [table.id, table.rowHeights]))
  for (const table of Array.from(root.querySelectorAll<HTMLTableElement>('table'))) {
    const frame = table.closest<HTMLElement>('[data-rpv-node-id]')
    const rowHeightsEmu = frame ? byId.get(frame.dataset.rpvNodeId ?? '') : undefined
    if (!frame || !rowHeightsEmu || rowHeightsEmu.length === 0) continue
    const rows = Array.from(table.rows)
    if (rows.length !== rowHeightsEmu.length) continue
    const storedPx = rowHeightsEmu.map((height) => height / EMU_PER_PX)
    const requiredPx = rows.map(() => 0)
    for (let rowIndex = 0; rowIndex < rows.length; rowIndex += 1) {
      for (const td of Array.from(rows[rowIndex].cells)) {
        const span = td.rowSpan || 1
        const content = cellContentPx(td, scale)
        if (span === 1) {
          requiredPx[rowIndex] = Math.max(requiredPx[rowIndex], content)
        } else {
          distributeSpan(requiredPx, storedPx, rowIndex, span, content)
        }
      }
    }
    const result = effectiveRowHeights(storedPx, requiredPx)
    if (!result.changed) continue
    frame.style.height = `${result.total}px`
    table.style.height = `${result.total}px`
    rows.forEach((row, index) => {
      row.style.height = `${result.heights[index]}px`
    })
  }
}
