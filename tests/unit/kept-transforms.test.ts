import { describe, expect, it } from 'vitest'
import { ElementTransformSession } from '../../src/renderer/src/lib/element-transform-session'

/**
 * Keeping a show's placements.
 *
 * Only the pages a show touched are listed, and a page whose transforms were all undone is
 * not listed at all. The save path writes exactly what this returns, so a 67-page deck must
 * not gain a row for every page because one answer was moved.
 */
describe('the transform session', () => {
  it('lists only the pages that hold a transform', () => {
    const session = new ElementTransformSession()
    session.write('tab-a', 3, 'shape-1', { x: 10, y: 0, scaleX: 1, scaleY: 1, rotationDeg: 0 })
    session.write('tab-a', 9, 'shape-2', { x: 0, y: 5, scaleX: 1, scaleY: 1, rotationDeg: 0 })
    expect(session.pagesFor('tab-a')).toEqual([3, 9])
    // Another tab's pages never leak into this one.
    expect(session.pagesFor('tab-b')).toEqual([])
  })

  it('drops a page from the list once its transforms are gone', () => {
    const session = new ElementTransformSession()
    session.write('tab-a', 1, 'shape-1', { x: 10, y: 0, scaleX: 1, scaleY: 1, rotationDeg: 0 })
    expect(session.pagesFor('tab-a')).toEqual([1])
    session.write('tab-a', 1, 'shape-1', null)
    expect(session.pagesFor('tab-a')).toEqual([])
  })

  it('hydrates a page back to what was saved', () => {
    const session = new ElementTransformSession()
    session.hydrate('tab-a', 2, {
      'shape-7': { x: 12, y: -4, scaleX: 1.5, scaleY: 1.5, rotationDeg: 15 }
    })
    expect(session.read('tab-a', 2)['shape-7']).toMatchObject({ x: 12, y: -4, scaleX: 1.5 })
  })

  it('treats a saved identity transform as no transform', () => {
    // A keystroke that ended exactly where it started must not come back as a kept move.
    const session = new ElementTransformSession()
    session.hydrate('tab-a', 4, {
      'shape-3': { x: 0, y: 0, scaleX: 1, scaleY: 1, rotationDeg: 0 }
    })
    expect(session.pagesFor('tab-a')).toEqual([])
  })
})
