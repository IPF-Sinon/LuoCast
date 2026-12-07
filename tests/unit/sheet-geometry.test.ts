// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it, vi } from 'vitest'
import type { SpreadsheetModel } from '../../src/renderer/src/lib/sheet/types'

/**
 * The grid places cells by coordinate, not by document order.
 *
 * The IPC payload is sparse — an empty cell and an entirely empty row are omitted — so
 * a renderer that flowed the returned rows collapsed every gap: a blank row vanished,
 * and a row whose values begin at column D drew them under column A. These tests pin
 * the positions the grid computes, which is what a screenshot of the real courseware
 * showed going wrong.
 */

const model = vi.hoisted(() => ({ current: null as SpreadsheetModel | null }))

vi.mock('../../src/renderer/src/lib/sheet/registry', () => ({
  cachedSheet: () => model.current,
  loadSheet: async () => model.current
}))

import { SheetView } from '../../src/renderer/src/components/SheetView'

function sparseModel(): SpreadsheetModel {
  return {
    deckId: 'deck',
    sheets: ['Sheet1'],
    active: 'Sheet1',
    activeIndex: 0,
    encoding: 'binary',
    truncated: false,
    sheet: {
      name: 'Sheet1',
      rowCount: 10,
      colCount: 5,
      firstRow: 0,
      firstCol: 0,
      // Row 1 (index 1) is blank on purpose: it must still occupy its space.
      rows: [
        { row: 0, cells: [{ col: 0, text: 'A1', kind: 'text' }] },
        // The row after the blank one starts at column 3, not column 0.
        { row: 2, cells: [{ col: 3, text: 'D3', kind: 'text' }] },
        { row: 3, cells: [{ col: 1, text: 'B4', kind: 'text' }] }
      ],
      // A merge over C5:D6, whose anchor holds the value.
      merges: [{ firstRow: 4, firstCol: 2, lastRow: 5, lastCol: 3 }],
      colWidths: [
        { col: 0, width: 100 },
        { col: 1, width: 50 },
        { col: 2, width: 70 },
        { col: 3, width: 30 },
        { col: 4, width: 96 }
      ],
      // Row 1 is authored taller, which is what a real workbook does for a header row.
      rowHeights: [{ row: 1, height: 44 }]
    }
  }
}

async function render(): Promise<HTMLDivElement> {
  const host = document.createElement('div')
  const root = createRoot(host)
  model.current = sparseModel()
  await act(async () => {
    root.render(
      createElement(SheetView, {
        deckId: 'deck',
        path: 'x.xls',
        api: {} as never,
        pageIndex: 0,
        onSelectSheet: () => undefined,
        strokes: [],
        drawing: false,
        tool: 'pen',
        color: '#000',
        widthPx: 2,
        onCommitStroke: () => undefined
      })
    )
  })
  await act(async () => undefined)
  return host
}

describe('the sparse sheet keeps its coordinates', () => {
  it('places a cell at the summed width of the columns before it', async () => {
    const host = await render()
    const cell = Array.from(host.querySelectorAll<HTMLElement>('.xls-sheet-cell-placed')).find(
      (el) => el.textContent === 'D3'
    )
    expect(cell).toBeTruthy()
    // Columns A, B and C are 100 + 50 + 70 wide, so D starts at 220.
    expect(cell?.style.left).toBe('220px')
  })

  it('keeps a blank row as real space instead of closing the gap', async () => {
    const host = await render()
    const cell = Array.from(host.querySelectorAll<HTMLElement>('.xls-sheet-cell-placed')).find(
      (el) => el.textContent === 'B4'
    )
    // Rows 0, 1 (authored 44) and 2 are before row 3: 20 + 44 + 20.
    expect(cell?.style.top).toBe('84px')
  })

  it('draws a merge once, at its top-left, spanning the block', async () => {
    const host = await render()
    const merged = host.querySelector<HTMLElement>('.xls-sheet-merged')
    expect(merged).toBeTruthy()
    // Anchor at C5: 100 + 50 = 150 from the left; four rows down is 20 + 44 + 20 + 20.
    expect(merged?.style.left).toBe('150px')
    expect(merged?.style.top).toBe('104px')
    // C and D are 70 + 30 wide; two default rows are 40 tall.
    expect(merged?.style.width).toBe('100px')
    expect(merged?.style.height).toBe('40px')
  })
})