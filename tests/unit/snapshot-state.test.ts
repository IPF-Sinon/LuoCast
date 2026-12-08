import { describe, expect, it } from 'vitest'
import {
  lockSnapshotState,
  snapshotCaption,
  snapshotFileStem,
  snapshotStateDrift
} from '../../src/renderer/src/lib/slide-snapshot/lock'
import { decodeBase64, encodeBase64, utf8Bytes } from '../../src/renderer/src/lib/slide-snapshot/base64'
import type { InkStroke } from '@shared/types'

/**
 * The facts a snapshot is a photograph of.
 *
 * Every failure mode this file covers ends the same way on a projector: a shared picture
 * of the wrong page, or of two pages at once. The lock exists so that cannot happen, and
 * these tests pin down what "the same state" means — including that two records with the
 * same entries in a different order are still the same state, because a trigger map is
 * rebuilt on every click and its key order is not a fact.
 */

function stroke(over: Partial<InkStroke> = {}): InkStroke {
  return { tool: 'pen', color: '#e11d48', width: 3, points: [0.1, 0.2, 0.3, 0.4], ...over }
}

/** A live page state: mutable, because the point of locking is what happens next. */
interface MutableState {
  tab: string
  deck: string
  page: number
  pageCount: number
  step: number
  triggerProgress: Record<string, number>
  transform: Record<string, { x: number; y: number }>
  strokes: InkStroke[]
}

function state(over: Partial<MutableState> = {}): MutableState {
  return {
    tab: '第2课时 DNA 的结构',
    deck: '第2课时 DNA 的结构.pptx',
    page: 34,
    pageCount: 52,
    step: 2,
    triggerProgress: { shape7: 1, shape9: 2 },
    transform: { shape7: { x: 12, y: -4 } },
    strokes: [stroke()],
    ...over
  }
}

describe('locking the page state', () => {
  it('copies, so a later page turn cannot reach into a capture already in flight', () => {
    const live = state()
    const locked = lockSnapshotState(live)

    live.page = 35
    live.strokes.push(stroke({ color: '#000000' }))
    live.transform.shape7.x = 999
    live.triggerProgress.shape7 = 5

    expect(locked.page).toBe(34)
    expect(locked.strokes).toHaveLength(1)
    expect(locked.transform.shape7.x).toBe(12)
    expect(locked.triggerProgress.shape7).toBe(1)
  })

  it('is frozen all the way down, so an undo cannot redraw history', () => {
    const locked = lockSnapshotState(state())
    expect(Object.isFrozen(locked)).toBe(true)
    expect(Object.isFrozen(locked.strokes)).toBe(true)
    expect(Object.isFrozen(locked.strokes[0])).toBe(true)
    expect(Object.isFrozen(locked.transform.shape7)).toBe(true)
    expect(() => {
      ;(locked as { page: number }).page = 1
    }).toThrow()
  })

  it('reports what changed, in words the presenter can act on', () => {
    const locked = lockSnapshotState(state())
    expect(snapshotStateDrift(locked, state())).toEqual([])
    expect(snapshotStateDrift(locked, state({ page: 35 }))).toEqual(['页码'])
    expect(snapshotStateDrift(locked, state({ step: 3 }))).toEqual(['动画步'])
    expect(snapshotStateDrift(locked, state({ deck: '另一个.pptx' }))).toEqual(['文件'])
    expect(snapshotStateDrift(locked, state({ strokes: [] }))).toEqual(['墨迹'])
    expect(
      snapshotStateDrift(locked, state({ transform: { shape9: { x: 1, y: 1 } } }))
    ).toEqual(['元素位置'])
    expect(
      snapshotStateDrift(locked, state({ triggerProgress: { shape9: 2, shape7: 1 } }))
    ).toEqual([])
    expect(
      snapshotStateDrift(locked, state({ triggerProgress: { shape7: 2, shape9: 2 } }))
    ).toEqual(['触发器'])
  })
})

describe('what the file and the caption say', () => {
  it('names the page in the file name, one-based as the UI shows it', () => {
    expect(snapshotFileStem(state())).toBe('第2课时 DNA 的结构.pptx 第35页')
  })

  it('falls back when the tab has no name yet', () => {
    expect(snapshotFileStem(state({ tab: '', deck: '' }))).toBe('洛映快照 第35页')
  })

  it('captions the page and clamps a page count that has not arrived', () => {
    expect(snapshotCaption(state())).toBe('第2课时 DNA 的结构.pptx · 第 35 页 / 共 52 页')
    expect(snapshotCaption(state({ pageCount: 0 }))).toBe(
      '第2课时 DNA 的结构.pptx · 第 35 页 / 共 35 页'
    )
  })
})

describe('base64 for the IPC payload', () => {
  it('round trips every padding length', () => {
    for (let length = 0; length < 16; length += 1) {
      const bytes = Uint8Array.from({ length }, (_, index) => (index * 37 + 11) % 256)
      const text = encodeBase64(bytes)
      expect(text.length % 4).toBe(0)
      expect(Array.from(decodeBase64(text))).toEqual(Array.from(bytes))
    }
  })

  it('encodes the bytes of a Chinese title, not its UTF-16 units', () => {
    const bytes = utf8Bytes('洛映')
    expect(bytes.length).toBe(6)
    expect(encodeBase64(bytes)).toBe('5rSb5pig')
  })

  it('refuses malformed input rather than guessing around it', () => {
    expect(() => decodeBase64('abc')).toThrow()
    expect(() => decodeBase64('ab$d')).toThrow()
  })
})
