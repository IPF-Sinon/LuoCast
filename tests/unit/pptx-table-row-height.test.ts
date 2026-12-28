import { describe, expect, it } from 'vitest'
import { distributeSpan, effectiveRowHeights } from '../../src/renderer/src/lib/pptx/table-row-height'

describe('table rows keep their stored height as a floor', () => {
  it('grows a row whose text needs more than the stored height', () => {
    // chr2 page 12: a 25px header holding 28pt text and 2-line cells in a row stored at
    // 108px. PowerPoint grows both; the answers are placed against the grown rows.
    const result = effectiveRowHeights([25, 108.4, 166.7, 175.1], [67.2, 134.4, 134.4, 201.6])
    expect(result.heights).toEqual([67.2, 134.4, 166.7, 201.6])
    expect(result.total).toBeCloseTo(569.9, 1)
    expect(result.changed).toBe(true)
  })

  it('leaves rows whose content already fits untouched', () => {
    const result = effectiveRowHeights([100, 120], [60, 80])
    expect(result.heights).toEqual([100, 120])
    expect(result.total).toBe(220)
    expect(result.changed).toBe(false)
  })

  it('spreads a merged cell across the rows it covers', () => {
    const required = [0, 0]
    // A 3-line cell (200px) over two rows stored at 50px each needs 100px more, 50 per row.
    distributeSpan(required, [50, 50], 0, 2, 200)
    expect(required[0]).toBeCloseTo(100, 1)
    expect(required[1]).toBeCloseTo(100, 1)
  })

  it('does not shrink rows for a short merged cell', () => {
    const required = [0, 0]
    distributeSpan(required, [80, 80], 0, 2, 100)
    expect(required).toEqual([0, 0])
  })
})