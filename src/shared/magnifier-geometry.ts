/**
 * Geometry for the magnifier box.
 *
 * Everything here is arithmetic on rectangles: no DOM, no React, no canvas. That is
 * deliberate. jsdom does not compute layout, so a test that rendered the box could not
 * check where it ended up; a test that calls these functions can check exactly that.
 * The component is then only responsible for wiring pointer events to these results.
 */

export interface MagnifierSize {
  width: number
  height: number
}

export interface MagnifierRect {
  x: number
  y: number
  width: number
  height: number
}

export interface MagnifierPoint {
  x: number
  y: number
}

/** Where the box opens: wide enough for a line of body text, short enough to leave the page. */
export const MAGNIFIER_DEFAULT_WIDTH = 380
export const MAGNIFIER_DEFAULT_HEIGHT = 260
/** Below this the box shows so little that it stops being worth having open. */
export const MAGNIFIER_MIN_WIDTH = 160
export const MAGNIFIER_MIN_HEIGHT = 120

export const MAGNIFIER_DEFAULT_ZOOM = 2
export const MAGNIFIER_MIN_ZOOM = 1.5
export const MAGNIFIER_MAX_ZOOM = 4

/** The four handles, named by the corner they sit on. */
export type MagnifierCorner = 'nw' | 'ne' | 'sw' | 'se'

/**
 * Hold the power inside the useful range.
 *
 * NaN is the one value that cannot be clamped to anything meaningful — it would blank the
 * box rather than merely look wrong — so it falls back to the default. An infinity is just
 * an absurd power and clamps to the ceiling like any other.
 */
export function clampMagnifierZoom(value: number): number {
  if (Number.isNaN(value)) return MAGNIFIER_DEFAULT_ZOOM
  return Math.min(MAGNIFIER_MAX_ZOOM, Math.max(MAGNIFIER_MIN_ZOOM, value))
}

/**
 * The box in the middle of the viewport, at its opening size.
 *
 * The size is capped by the viewport so that opening the magnifier in a small window does
 * not put part of it off screen, where it could not be grabbed to move back.
 */
export function centeredMagnifierRect(viewport: MagnifierSize): MagnifierRect {
  const width = Math.min(MAGNIFIER_DEFAULT_WIDTH, Math.max(1, viewport.width))
  const height = Math.min(MAGNIFIER_DEFAULT_HEIGHT, Math.max(1, viewport.height))
  return {
    x: Math.max(0, (viewport.width - width) / 2),
    y: Math.max(0, (viewport.height - height) / 2),
    width,
    height
  }
}

/**
 * Push a rectangle back inside the viewport, keeping it at least the minimum size.
 *
 * Both halves matter: a box dragged past an edge has to come back, and a box resized down
 * to nothing has to stay grabbable. When the viewport itself is smaller than the minimum,
 * the viewport wins — a box larger than the screen cannot be positioned anywhere.
 */
export function clampMagnifierRect(rect: MagnifierRect, viewport: MagnifierSize): MagnifierRect {
  const minWidth = Math.min(MAGNIFIER_MIN_WIDTH, Math.max(1, viewport.width))
  const minHeight = Math.min(MAGNIFIER_MIN_HEIGHT, Math.max(1, viewport.height))
  const width = Math.min(Math.max(rect.width, minWidth), Math.max(minWidth, viewport.width))
  const height = Math.min(Math.max(rect.height, minHeight), Math.max(minHeight, viewport.height))
  const x = Math.min(Math.max(rect.x, 0), Math.max(0, viewport.width - width))
  const y = Math.min(Math.max(rect.y, 0), Math.max(0, viewport.height - height))
  return { x, y, width, height }
}

/** Move the box by a delta, then put it back inside the viewport. */
export function moveMagnifierRect(
  rect: MagnifierRect,
  dx: number,
  dy: number,
  viewport: MagnifierSize
): MagnifierRect {
  return clampMagnifierRect({ ...rect, x: rect.x + dx, y: rect.y + dy }, viewport)
}

/**
 * Drag one corner, holding the opposite one still.
 *
 * The anchored edge is what makes this feel right: dragging the bottom-right corner should
 * move the bottom-right corner, not slide the whole box. The minimum is applied against
 * that anchored edge too, so a corner dragged past it stops rather than flipping the box
 * inside out.
 */
export function resizeMagnifierRect(
  rect: MagnifierRect,
  corner: MagnifierCorner,
  dx: number,
  dy: number,
  viewport: MagnifierSize
): MagnifierRect {
  const right = rect.x + rect.width
  const bottom = rect.y + rect.height
  const west = corner === 'nw' || corner === 'sw'
  const north = corner === 'nw' || corner === 'ne'

  let left = rect.x
  let top = rect.y
  let nextRight = right
  let nextBottom = bottom

  if (west) left = Math.min(rect.x + dx, right - MAGNIFIER_MIN_WIDTH)
  else nextRight = Math.max(right + dx, rect.x + MAGNIFIER_MIN_WIDTH)

  if (north) top = Math.min(rect.y + dy, bottom - MAGNIFIER_MIN_HEIGHT)
  else nextBottom = Math.max(bottom + dy, rect.y + MAGNIFIER_MIN_HEIGHT)

  // The viewport clamps after the minimum, so dragging a corner out of the window stops at
  // the edge instead of shrinking the box to fit the space that is left.
  left = Math.max(0, left)
  top = Math.max(0, top)
  nextRight = Math.min(viewport.width, nextRight)
  nextBottom = Math.min(viewport.height, nextBottom)

  const minWidth = Math.min(MAGNIFIER_MIN_WIDTH, Math.max(1, viewport.width))
  const minHeight = Math.min(MAGNIFIER_MIN_HEIGHT, Math.max(1, viewport.height))
  const width = Math.max(minWidth, nextRight - left)
  const height = Math.max(minHeight, nextBottom - top)

  return clampMagnifierRect(
    { x: west ? nextRight - width : left, y: north ? nextBottom - height : top, width, height },
    viewport
  )
}

/**
 * The page point that ends up in the middle of the box.
 *
 * The box is a window onto the page, so what it shows is decided by its centre. Both
 * rendering strategies need this same point: the canvas one samples around it, the DOM one
 * positions its copy so that this point lands in the middle.
 */
export function magnifierFocalPoint(
  rect: MagnifierRect,
  pageOrigin: MagnifierPoint
): MagnifierPoint {
  return {
    x: rect.x + rect.width / 2 - pageOrigin.x,
    y: rect.y + rect.height / 2 - pageOrigin.y
  }
}

/**
 * Where to put the scaled copy of the page, for the DOM strategy.
 *
 * The copy is laid out at the page's authored size and then transformed. Solving
 * `offset + zoom * focal = centre` for `offset` puts the focal point in the middle of the
 * box, which is the same thing the canvas strategy samples.
 */
export function magnifierDomOffset(
  rect: MagnifierRect,
  pageOrigin: MagnifierPoint,
  zoom: number
): MagnifierPoint {
  const focal = magnifierFocalPoint(rect, pageOrigin)
  return {
    x: rect.width / 2 - zoom * focal.x,
    y: rect.height / 2 - zoom * focal.y
  }
}

/**
 * The lights-out shade: everything outside the box goes dark.
 *
 * A spread of 9999px is the usual trick for "dim everything but this element" without an
 * extra full-screen node: the shadow is clipped by nothing, so it covers the viewport
 * whatever its size. Expressed here so the value is testable and there is one place to
 * change it.
 */
export const MAGNIFIER_LIGHTS_OUT_SHADOW = '0 0 0 9999px rgba(0, 0, 0, 0.65)'
