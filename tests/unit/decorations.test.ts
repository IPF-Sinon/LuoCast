import { describe, expect, it } from 'vitest'
import { decorationVisibility, visibleStrokes, visibleTransform, visibleTransforms } from '../../src/renderer/src/lib/decorations'
import { emptyTab, type TabItem } from '../../src/renderer/src/lib/tabs'

function tabWith(patch: Partial<TabItem>): TabItem {
  return { ...emptyTab({ tabId: 't1', filePath: '/d/deck.pptx' }), status: 'ready', pageCount: 3, ...patch }
}

const stroke = { id: 's1', color: '#f00', width: 2, points: [{ x: 1, y: 2 }] } as never

describe('decoration visibility', () => {
  it('defaults to showing everything, including for a tab that predates the field', () => {
    expect(decorationVisibility(null)).toEqual({ ink: true, move: true, scale: true })
    expect(decorationVisibility({ decorations: undefined } as never)).toEqual({
      ink: true,
      move: true,
      scale: true
    })
  })

  it('hides ink from the page without touching what is stored', () => {
    const tab = tabWith({ ink: [{ pageIndex: 1, strokes: [stroke] }] })
    expect(visibleStrokes(tab, 1)).toHaveLength(1)
    const hidden = { ...tab, decorations: { ink: false, move: true, scale: true } }
    expect(visibleStrokes(hidden, 1)).toHaveLength(0)
    // The underlying annotation file is unchanged, so re-enabling shows it again.
    expect(tab.ink[0].strokes).toHaveLength(1)
    expect(visibleStrokes(tab, 1)).toHaveLength(1)
  })

  it('shows the authored position and size when move or scale is hidden', () => {
    const moved = { x: 40, y: 20, scaleX: 1.5, scaleY: 1.5, rotationDeg: 30 }
    const hiddenMove = { ...emptyTab({ tabId: 't', filePath: 'a.pptx' }), decorations: { ink: true, move: false, scale: true } }
    expect(visibleTransform(hiddenMove, moved)).toEqual({ x: 0, y: 0, scaleX: 1.5, scaleY: 1.5, rotationDeg: 30 })
    const hiddenScale = { ...hiddenMove, decorations: { ink: true, move: true, scale: false } }
    expect(visibleTransform(hiddenScale, moved)).toEqual({ x: 40, y: 20, scaleX: 1, scaleY: 1, rotationDeg: 0 })
    const hiddenBoth = { ...hiddenMove, decorations: { ink: true, move: false, scale: false } }
    expect(visibleTransform(hiddenBoth, moved)).toEqual({ x: 0, y: 0, scaleX: 1, scaleY: 1, rotationDeg: 0 })
  })

  it('filters a whole page of transforms and keeps the rest untouched', () => {
    const tab = { ...emptyTab({ tabId: 't', filePath: 'a.pptx' }), decorations: { ink: true, move: false, scale: false } }
    const out = visibleTransforms(tab, {
      a: { x: 10, y: 10, scaleX: 2, scaleY: 2, rotationDeg: 45 },
      b: { x: 0, y: 0, scaleX: 1, scaleY: 1, rotationDeg: 0 }
    })
    expect(out.a).toEqual({ x: 0, y: 0, scaleX: 1, scaleY: 1, rotationDeg: 0 })
    expect(out.b).toEqual({ x: 0, y: 0, scaleX: 1, scaleY: 1, rotationDeg: 0 })
  })
})
