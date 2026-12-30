import { describe, expect, it } from 'vitest'
import {
  HANDLES,
  IDENTITY_TRANSFORM,
  MIN_ELEMENT_PX,
  constrainTransform,
  describeTransform,
  foldDegrees,
  handleCursor,
  handlePoints,
  isIdentityTransform,
  mergeElementTransforms,
  normaliseTransform,
  resizeTransform,
  rotateTransform,
  scaleTransform,
  rotationDeltaDegrees,
  rotationHandlePoint,
  sameTransform,
  transformOf,
  transformStyleOf,
  transformedRect
} from '../../src/renderer/src/lib/element-transform'

/**
 * Element transforms: the arithmetic that a resize or a rotation is made of.
 *
 * These are pure functions on purpose. The geometry is where a drag feels right or
 * wrong — a corner that walks away from the pointer, a shape that mirrors itself, a
 * handle that falls off the page — so it is tested without a DOM in the way.
 */

const BOX = { width: 100, height: 50 }
const SLIDE = { width: 1280, height: 720 }

/** The visual box a transform draws, for asserting where an anchor ended up. */
function rect(transform: Parameters<typeof transformedRect>[0], anchor = { x: 0, y: 0 }) {
  return transformedRect(transform, BOX, anchor)
}

describe('1. identity is a shape that has not been touched', () => {
  it('treats a missing transform as the authored shape', () => {
    expect(transformOf(null)).toEqual(IDENTITY_TRANSFORM)
    expect(isIdentityTransform(transformOf(undefined))).toBe(true)
    expect(transformStyleOf(IDENTITY_TRANSFORM)).toBeNull()
  })

  it('compares a folded angle with its negative twin', () => {
    expect(foldDegrees(350)).toBe(-10)
    expect(foldDegrees(-10)).toBe(-10)
    expect(foldDegrees(180)).toBe(180)
    expect(foldDegrees(540)).toBe(180)
    expect(sameTransform({ ...IDENTITY_TRANSFORM, rotationDeg: 350 }, { ...IDENTITY_TRANSFORM, rotationDeg: -10 })).toBe(true)
  })

  it('never lets a stored scale reach zero or flip', () => {
    const negative = normaliseTransform({ scaleX: -2, scaleY: 0 })
    expect(negative.scaleX).toBeGreaterThan(0)
    expect(negative.scaleY).toBeGreaterThan(0)
  })
})

describe('2. a corner scales both axes and keeps the opposite corner still', () => {
  it('grows proportionally from the south-east grip', () => {
    const next = resizeTransform(IDENTITY_TRANSFORM, 'se', { dx: 100, dy: 0 }, BOX)
    // The x axis moved most, so it decides the factor for both axes.
    expect(next.scaleX).toBe(2)
    expect(next.scaleY).toBe(2)
    const after = rect(next)
    expect(after.left).toBeCloseTo(0, 5)
    expect(after.top).toBeCloseTo(0, 5)
    expect(after.width).toBeCloseTo(200, 5)
    expect(after.height).toBeCloseTo(100, 5)
  })

  it('keeps the south-east corner still when dragging north-west', () => {
    const before = rect(IDENTITY_TRANSFORM)
    const next = resizeTransform(IDENTITY_TRANSFORM, 'nw', { dx: -30, dy: -15 }, BOX)
    const after = rect(next)
    expect(after.left + after.width).toBeCloseTo(before.left + before.width, 5)
    expect(after.top + after.height).toBeCloseTo(before.top + before.height, 5)
    // 30% up on a 100px box is 1.3x, and the anchor absorbs the growth on the far side.
    expect(next.scaleX).toBeCloseTo(1.3, 5)
    expect(next.scaleY).toBeCloseTo(1.3, 5)
  })

  it('takes the pointer movement back into a rotated shape is own axes', () => {
    const start = normaliseTransform({ rotationDeg: 90 })
    const next = resizeTransform(start, 'e', { dx: 0, dy: 100 }, BOX)
    // The shape is on its side: a downward drag is "wider" for the shape itself.
    expect(next.scaleX).toBeCloseTo(2, 5)
    expect(next.rotationDeg).toBe(90)
  })
})

describe('3. an edge midpoint scales exactly one axis', () => {
  it('widens from the east grip without touching height', () => {
    const next = resizeTransform(IDENTITY_TRANSFORM, 'e', { dx: 50, dy: 40 }, BOX)
    expect(next.scaleX).toBe(1.5)
    expect(next.scaleY).toBe(1)
    const after = rect(next)
    expect(after.left).toBeCloseTo(0, 5)
    expect(after.height).toBeCloseTo(50, 5)
  })

  it('heightens from the south grip without touching width', () => {
    const next = resizeTransform(IDENTITY_TRANSFORM, 's', { dx: 40, dy: 25 }, BOX)
    expect(next.scaleX).toBe(1)
    expect(next.scaleY).toBe(1.5)
    const after = rect(next)
    expect(after.top).toBeCloseTo(0, 5)
    expect(after.width).toBeCloseTo(100, 5)
  })
})

describe('4. the shape can be made small, never inverted', () => {
  it('stops at the minimum size rather than collapsing to nothing', () => {
    const next = resizeTransform(IDENTITY_TRANSFORM, 'se', { dx: -1000, dy: -1000 }, BOX)
    expect(BOX.width * next.scaleX).toBeGreaterThanOrEqual(MIN_ELEMENT_PX - 0.01)
    expect(BOX.height * next.scaleY).toBeGreaterThanOrEqual(MIN_ELEMENT_PX - 0.01)
    expect(next.scaleX).toBeGreaterThan(0)
    expect(next.scaleY).toBeGreaterThan(0)
  })

  it('does not mirror the shape when the pointer crosses the anchor', () => {
    const next = resizeTransform(IDENTITY_TRANSFORM, 'e', { dx: -5000, dy: 0 }, BOX)
    expect(next.scaleX).toBeCloseTo(MIN_ELEMENT_PX / BOX.width, 4)
    expect(next.scaleY).toBe(1)
  })
})

describe('5. rotation snaps in the PowerPoint step', () => {
  it('rounds to 15 degrees when shift is held', () => {
    expect(rotateTransform(IDENTITY_TRANSFORM, 10, { snap: true }).rotationDeg).toBe(15)
    expect(rotateTransform(IDENTITY_TRANSFORM, 22.5, { snap: true }).rotationDeg).toBe(30)
    // -7 is nearer to zero than to a step; -22 is nearer to -15 than to zero.
    expect(rotateTransform(IDENTITY_TRANSFORM, -7, { snap: true }).rotationDeg).toBe(0)
    expect(rotateTransform(IDENTITY_TRANSFORM, -22, { snap: true }).rotationDeg).toBe(-15)
  })

  it('turns freely without shift, folded into one range', () => {
    expect(rotateTransform(IDENTITY_TRANSFORM, 10).rotationDeg).toBe(10)
    expect(rotateTransform({ ...IDENTITY_TRANSFORM, rotationDeg: 170 }, 30).rotationDeg).toBe(-160)
  })

  it('scales uniformly for a pinch without flipping or exceeding the cap', () => {
    const next = scaleTransform(IDENTITY_TRANSFORM, 2, BOX)
    expect(next.scaleX).toBe(2)
    expect(next.scaleY).toBe(2)
    expect(scaleTransform(IDENTITY_TRANSFORM, -1, BOX).scaleX).toBeGreaterThan(0)
    expect(scaleTransform(IDENTITY_TRANSFORM, 10, BOX).scaleX).toBe(4)
  })

  it('measures the sweep of a pointer around the shape centre', () => {
    const centre = { x: 0, y: 0 }
    // A quarter turn clockwise, from three o'clock to six o'clock.
    expect(rotationDeltaDegrees(centre, { x: 100, y: 0 }, { x: 0, y: 100 })).toBeCloseTo(90, 5)
    expect(rotationDeltaDegrees(centre, { x: 100, y: 0 }, { x: 0, y: -100 })).toBeCloseTo(-90, 5)
  })
})

describe('6. a shape may hang off the page but never leave it', () => {
  it('leaves a deliberate overhang alone', () => {
    const hanging = normaliseTransform({ x: -50, y: 0 })
    expect(constrainTransform(hanging, BOX, SLIDE)).toEqual(hanging)
  })

  it('pulls back a shape dragged far away, keeping a grabbable strip inside', () => {
    const far = constrainTransform(normaliseTransform({ x: -5000, y: 0 }), BOX, SLIDE)
    const box = rect(far)
    expect(box.left + box.width).toBeGreaterThanOrEqual(24 - 0.01)
    expect(box.left).toBeLessThan(0)
    expect(far.x).toBeGreaterThan(-5000)
  })

  it('keeps a rotated shape reachable by its drawn box', () => {
    const turned = normaliseTransform({ rotationDeg: 90, y: -4000 })
    const constrained = constrainTransform(turned, BOX, SLIDE)
    const box = transformedRect(constrained, BOX)
    expect(box.top + box.height).toBeGreaterThanOrEqual(24 - 0.01)
  })
})

describe('7. the CSS written for a transform never touches the library transform', () => {
  it('expresses rotation and scale as independent properties', () => {
    const css = transformStyleOf(normaliseTransform({ scaleX: 2, scaleY: 0.5, rotationDeg: 45 }))
    expect(css).toEqual({ rotate: '45deg', scale: '2 0.5' })
  })

  it('writes no rotation when the shape is only scaled', () => {
    const css = transformStyleOf(normaliseTransform({ scaleX: 2, scaleY: 2 }))
    expect(css?.rotate).toBe('0deg')
    expect(css?.scale).toBe('2 2')
  })

  it('describes a transform stably enough for a DOM attribute', () => {
    expect(describeTransform(normaliseTransform({ x: 12, y: -4, scaleX: 1.5, rotationDeg: 350 }))).toBe('12,-4,1.5,1,-10')
  })
})

describe('8. handles sit where the presenter expects them', () => {
  const rectBox = { left: 10, top: 20, width: 100, height: 50 }

  it('offers exactly the eight points, clockwise from the top left', () => {
    const points = handlePoints(rectBox)
    expect(Object.keys(points)).toEqual([...HANDLES])
    expect(points.nw).toEqual({ x: 10, y: 20 })
    expect(points.se).toEqual({ x: 110, y: 70 })
    expect(points.n).toEqual({ x: 60, y: 20 })
    expect(points.w).toEqual({ x: 10, y: 45 })
  })

  it('floats the rotation grip above the top edge on a leader', () => {
    const grip = rotationHandlePoint(rectBox)
    expect(grip.x).toBe(60)
    expect(grip.y).toBe(20 - 28)
  })

  it('turns the resize cursor with the shape', () => {
    expect(handleCursor('e', 0)).toBe('ew-resize')
    expect(handleCursor('e', 90)).toBe('ns-resize')
    expect(handleCursor('rotate')).toBe('grab')
  })
})

describe('9. legacy offsets and transforms fold into one map', () => {
  it('keeps a transform over an offset for the same shape', () => {
    const merged = mergeElementTransforms(
      { a: normaliseTransform({ scaleX: 2 }) },
      { a: { x: 5, y: 5 }, b: { x: 7, y: 8 } }
    )
    expect(merged.a.scaleX).toBe(2)
    expect(merged.b).toEqual(normaliseTransform({ x: 7, y: 8 }))
  })
})
