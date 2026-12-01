import { describe, expect, it } from 'vitest'
import {
  MAGNIFIER_DEFAULT_HEIGHT,
  MAGNIFIER_DEFAULT_WIDTH,
  MAGNIFIER_DEFAULT_ZOOM,
  MAGNIFIER_LIGHTS_OUT_SHADOW,
  MAGNIFIER_MAX_ZOOM,
  MAGNIFIER_MIN_HEIGHT,
  MAGNIFIER_MIN_WIDTH,
  MAGNIFIER_MIN_ZOOM,
  centeredMagnifierRect,
  clampMagnifierZoom,
  clampMagnifierRect,
  magnifierDomOffset,
  magnifierFocalPoint,
  moveMagnifierRect,
  resizeMagnifierRect,
  type MagnifierRect
} from '../../src/shared/magnifier-geometry'

/**
 * The magnifier box's arithmetic.
 *
 * These are the cases that are easy to get wrong and impossible to see: a box that opens
 * partly off screen, a corner drag that flips the box inside out, a power of 9x. jsdom
 * does not compute layout, so none of this could be checked by rendering the component —
 * which is exactly why the geometry is a module of its own and not inline in the JSX.
 */
const VIEWPORT = { width: 1280, height: 800 }

describe('where the box opens', () => {
  it('opens at 380x260 in the middle of the screen', () => {
    const rect = centeredMagnifierRect(VIEWPORT)
    expect(rect.width).toBe(MAGNIFIER_DEFAULT_WIDTH)
    expect(rect.height).toBe(MAGNIFIER_DEFAULT_HEIGHT)
    expect(rect.x).toBe((1280 - 380) / 2)
    expect(rect.y).toBe((800 - 260) / 2)
  })

  it('never opens larger than a small window', () => {
    // A box wider than the screen could not be dragged back, because its handles would be
    // past the edge where they cannot be grabbed.
    const rect = centeredMagnifierRect({ width: 300, height: 200 })
    expect(rect.width).toBe(300)
    expect(rect.height).toBe(200)
    expect(rect.x).toBe(0)
    expect(rect.y).toBe(0)
  })
})

describe('holding the box inside the viewport', () => {
  it('pulls a box dragged past the right and bottom edges back in', () => {
    const rect = clampMagnifierRect({ x: 1200, y: 700, width: 380, height: 260 }, VIEWPORT)
    expect(rect.x).toBe(1280 - 380)
    expect(rect.y).toBe(800 - 260)
  })

  it('pulls a box dragged past the left and top edges back in', () => {
    const rect = clampMagnifierRect({ x: -80, y: -40, width: 380, height: 260 }, VIEWPORT)
    expect(rect.x).toBe(0)
    expect(rect.y).toBe(0)
  })

  it('grows a box shrunk below the minimum, so it stays grabbable', () => {
    const rect = clampMagnifierRect({ x: 100, y: 100, width: 20, height: 10 }, VIEWPORT)
    expect(rect.width).toBe(MAGNIFIER_MIN_WIDTH)
    expect(rect.height).toBe(MAGNIFIER_MIN_HEIGHT)
  })

  it('lets the viewport win when it is smaller than the minimum', () => {
    // A box larger than the screen cannot be placed anywhere sensible, so the screen sets
    // the limit rather than the minimum.
    const rect = clampMagnifierRect({ x: 0, y: 0, width: 380, height: 260 }, { width: 120, height: 90 })
    expect(rect.width).toBe(120)
    expect(rect.height).toBe(90)
    expect(rect.x).toBe(0)
    expect(rect.y).toBe(0)
  })
})

describe('moving the box', () => {
  it('follows the pointer', () => {
    const start: MagnifierRect = { x: 100, y: 100, width: 380, height: 260 }
    const moved = moveMagnifierRect(start, 40, -25, VIEWPORT)
    expect(moved.x).toBe(140)
    expect(moved.y).toBe(75)
    expect(moved.width).toBe(380)
  })

  it('stops at the edge instead of leaving the screen', () => {
    const start: MagnifierRect = { x: 100, y: 100, width: 380, height: 260 }
    const moved = moveMagnifierRect(start, 5000, 5000, VIEWPORT)
    expect(moved.x).toBe(1280 - 380)
    expect(moved.y).toBe(800 - 260)
  })
})

describe('dragging a corner', () => {
  const start: MagnifierRect = { x: 400, y: 300, width: 380, height: 260 }

  it('grows the bottom-right corner and leaves the top-left where it was', () => {
    const out = resizeMagnifierRect(start, 'se', 60, 40, VIEWPORT)
    expect(out.x).toBe(400)
    expect(out.y).toBe(300)
    expect(out.width).toBe(440)
    expect(out.height).toBe(300)
  })

  it('moves the top-left corner and holds the bottom-right still', () => {
    // The anchored edge is what makes a corner drag feel right: dragging the top-left
    // should not slide the whole box.
    const out = resizeMagnifierRect(start, 'nw', 50, 30, VIEWPORT)
    expect(out.x).toBe(450)
    expect(out.y).toBe(330)
    expect(out.x + out.width).toBe(400 + 380)
    expect(out.y + out.height).toBe(300 + 260)
  })

  it('refuses to shrink past the minimum rather than flipping the box', () => {
    const out = resizeMagnifierRect(start, 'se', -5000, -5000, VIEWPORT)
    expect(out.width).toBe(MAGNIFIER_MIN_WIDTH)
    expect(out.height).toBe(MAGNIFIER_MIN_HEIGHT)
    expect(out.x).toBe(400)
    expect(out.y).toBe(300)
  })

  it('stops at the viewport edge rather than shrinking to fit what is left', () => {
    const out = resizeMagnifierRect(start, 'se', 5000, 5000, VIEWPORT)
    expect(out.x + out.width).toBe(1280)
    expect(out.y + out.height).toBe(800)
  })

  it('keeps a northwest drag inside the top-left corner', () => {
    const out = resizeMagnifierRect(start, 'nw', -5000, -5000, VIEWPORT)
    expect(out.x).toBe(0)
    expect(out.y).toBe(0)
    expect(out.width).toBeGreaterThanOrEqual(MAGNIFIER_MIN_WIDTH)
  })
})

describe('the power', () => {
  it('starts at 2x and spans 1.5x to 4x', () => {
    expect(MAGNIFIER_DEFAULT_ZOOM).toBe(2)
    expect(MAGNIFIER_MIN_ZOOM).toBe(1.5)
    expect(MAGNIFIER_MAX_ZOOM).toBe(4)
  })

  it('clamps a wheel gesture at both ends', () => {
    expect(clampMagnifierZoom(0.2)).toBe(MAGNIFIER_MIN_ZOOM)
    expect(clampMagnifierZoom(99)).toBe(MAGNIFIER_MAX_ZOOM)
    expect(clampMagnifierZoom(2.5)).toBe(2.5)
  })

  it('falls back rather than propagating a broken value', () => {
    // A NaN would blank the box instead of merely looking wrong, so it is not clamped —
    // it is replaced.
    expect(clampMagnifierZoom(Number.NaN)).toBe(MAGNIFIER_DEFAULT_ZOOM)
    expect(clampMagnifierZoom(Number.POSITIVE_INFINITY)).toBe(MAGNIFIER_MAX_ZOOM)
  })
})

describe('what the box is looking at', () => {
  it('reads the page point under its own centre', () => {
    const rect: MagnifierRect = { x: 400, y: 300, width: 380, height: 260 }
    const focal = magnifierFocalPoint(rect, { x: 100, y: 50 })
    expect(focal.x).toBe(400 + 190 - 100)
    expect(focal.y).toBe(300 + 130 - 50)
  })

  it('puts that same point in the middle of the scaled copy', () => {
    // The two strategies have to agree: the canvas one samples around the focal point, the
    // DOM one positions its copy so that the focal point lands in the middle. This checks
    // the DOM side actually does that, for a zoom that is not 1.
    const rect: MagnifierRect = { x: 400, y: 300, width: 380, height: 260 }
    const origin = { x: 100, y: 50 }
    const zoom = 2.5
    const offset = magnifierDomOffset(rect, origin, zoom)
    const focal = magnifierFocalPoint(rect, origin)
    // Where the focal point of the page ends up on screen, in box coordinates.
    const landed = offset.x + zoom * focal.x
    expect(landed).toBeCloseTo(rect.width / 2, 6)
    const landedY = offset.y + zoom * focal.y
    expect(landedY).toBeCloseTo(rect.height / 2, 6)
  })
})

describe('the lights-out shade', () => {
  it('darkens everything outside the box with one huge spread', () => {
    // A spread this large covers the viewport whatever its size, which is what lets the
    // shade live on the box itself instead of a second full-screen element that would have
    // to be kept in step with it.
    expect(MAGNIFIER_LIGHTS_OUT_SHADOW).toBe('0 0 0 9999px rgba(0, 0, 0, 0.65)')
  })
})
