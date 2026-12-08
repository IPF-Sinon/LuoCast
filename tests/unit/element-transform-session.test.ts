import { describe, expect, it, vi } from 'vitest'
import { ElementTransformSession } from '../../src/renderer/src/lib/element-transform-session'
import { IDENTITY_TRANSFORM, normaliseTransform } from '../../src/renderer/src/lib/element-transform'

/**
 * The per-tab transform session.
 *
 * Moves and resizes used to live in a map keyed by tab and page inside Playback. That
 * worked until undo had to reason about batches and a repaint had to replay a page:
 * both need a store that is idempotent and that never lets one tab see another's shapes.
 */

const A = normaliseTransform({ x: 20, y: 10 })
const B = normaliseTransform({ x: -5, y: 0, scaleX: 2, rotationDeg: 30 })

describe('1. a transform belongs to one tab and one page', () => {
  it('does not leak a shape between tabs', () => {
    const session = new ElementTransformSession()
    session.write('tab-1', 0, 'node-1', A)
    expect(session.read('tab-2', 0)).toEqual({})
    expect(session.read('tab-1', 0)['node-1']).toEqual(A)
  })

  it('does not leak a shape between pages', () => {
    const session = new ElementTransformSession()
    session.write('tab-1', 0, 'node-1', A)
    expect(session.read('tab-1', 1)).toEqual({})
  })

  it('forgets one page and tells the views that watch it', () => {
    const session = new ElementTransformSession()
    const listener = vi.fn()
    session.subscribe(listener)
    session.write('tab', 0, 'node', A)
    expect(session.clearPage('tab', 0)).toBe(true)
    expect(session.read('tab', 0)).toEqual({})
    expect(listener).toHaveBeenCalledTimes(2)
    // Nothing to forget the second time.
    expect(session.clearPage('tab', 0)).toBe(false)
    expect(listener).toHaveBeenCalledTimes(2)
  })

  it('forgets a whole tab when it closes, and only that tab', () => {
    const session = new ElementTransformSession()
    session.write('tab-1', 0, 'node-1', A)
    session.write('tab-2', 0, 'node-1', B)
    expect(session.clearTab('tab-1')).toBe(true)
    expect(session.read('tab-1', 0)).toEqual({})
    expect(session.read('tab-2', 0)['node-1']).toEqual(B)
    expect(session.clearTab('tab-1')).toBe(false)
  })
})

describe('2. writing the same transform twice changes nothing', () => {
  it('reports a change only the first time', () => {
    const session = new ElementTransformSession()
    const listener = vi.fn()
    session.subscribe(listener)
    expect(session.write('tab', 0, 'node', A)).toBe(true)
    expect(session.write('tab', 0, 'node', { ...A })).toBe(false)
    expect(listener).toHaveBeenCalledTimes(1)
    expect(session.getVersion()).toBe(1)
  })

  it('treats an identity transform as no transform', () => {
    const session = new ElementTransformSession()
    expect(session.write('tab', 0, 'node', IDENTITY_TRANSFORM)).toBe(false)
    session.write('tab', 0, 'node', A)
    expect(session.write('tab', 0, 'node', null)).toBe(true)
    expect(session.read('tab', 0)).toEqual({})
  })

  it('keeps a null for a shape that was never moved', () => {
    const session = new ElementTransformSession()
    expect(session.write('tab', 0, 'node', null)).toBe(false)
    expect(session.read('tab', 0)).toEqual({})
  })

  it('hands a stable map to React between writes', () => {
    const session = new ElementTransformSession()
    session.write('tab', 0, 'node', A)
    const first = session.read('tab', 0)
    expect(session.read('tab', 0)).toBe(first)
    session.write('tab', 0, 'node', B)
    expect(session.read('tab', 0)).not.toBe(first)
  })
})

describe('3. a batch restore is one write and one undo step', () => {
  it('stores many shapes without notifying per shape', () => {
    const session = new ElementTransformSession()
    const listener = vi.fn()
    session.subscribe(listener)
    const changed = session.writeMany('tab', 0, [
      { nodeId: 'a', transform: A },
      { nodeId: 'b', transform: B }
    ])
    expect(changed).toBe(true)
    expect(listener).toHaveBeenCalledTimes(1)
    expect(session.read('tab', 0)).toMatchObject({ a: A, b: B })
  })

  it('does not report a batch that changes nothing', () => {
    const session = new ElementTransformSession()
    session.writeMany('tab', 0, [{ nodeId: 'a', transform: A }])
    expect(session.writeMany('tab', 0, [{ nodeId: 'a', transform: A }])).toBe(false)
  })
})

describe('4. replay is idempotent', () => {
  it('applies the same page again and again without drifting', () => {
    const session = new ElementTransformSession()
    session.writeMany('tab', 0, [
      { nodeId: 'b', transform: B },
      { nodeId: 'a', transform: A }
    ])
    const seen: Array<[string, string]> = []
    const apply = (nodeId: string, transform: { x: number }) => {
      seen.push([nodeId, String(transform.x)])
    }
    expect(session.replay('tab', 0, apply)).toBe(2)
    const first = [...seen]
    session.replay('tab', 0, apply)
    // Stable order (a before b) and identical values: a repaint cannot reorder a page.
    expect(seen.slice(0, 2)).toEqual(first)
    expect(seen).toHaveLength(4)
  })
})

describe('5. a snapshot is a copy, not the store', () => {
  it('cannot be edited into the live session from an undo entry', () => {
    const session = new ElementTransformSession()
    session.write('tab', 0, 'node', A)
    const snapshot = session.snapshot('tab', 0)
    snapshot['node'].x = 999
    expect(session.read('tab', 0)['node'].x).toBe(20)
  })
})
