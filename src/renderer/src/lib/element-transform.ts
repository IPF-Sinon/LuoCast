/**
 * Element transforms during a show: move, eight-handle resize and rotation.
 *
 * Everything here is arithmetic on plain objects. It lives away from React and the DOM
 * because this is the part that has to be exactly right:
 *
 * - a handle has to scale about the corner OPPOSITE to the one being dragged, or the
 *   shape walks away from the pointer;
 * - the shape may be dragged partly off the slide (presenters do that on purpose to hide
 *   the answer key) but some of it has to stay reachable;
 * - a flip is never allowed: a negative scale mirrors the shape, and a mirrored shape on
 *   a projector is a lie about what the deck says;
 * - the same transform written twice must leave the page exactly as it was. That is what
 *   makes replaying a tab's session safe.
 *
 * A transform is stored as an offset and two scale factors from the shape AS AUTHORED,
 * never from the shape's current state. Recomputing from the authored baseline is what
 * keeps repeated applies idempotent: values never accumulate.
 */

/** Where a shape sits, relative to where the deck put it. */
export interface ElementTransform {
  /** Horizontal offset in slide pixels. */
  x: number
  /** Vertical offset in slide pixels. */
  y: number
  /** Scale on the shape's own x axis. Always positive. */
  scaleX: number
  /** Scale on the shape's own y axis. Always positive. */
  scaleY: number
  /** Rotation about the shape's centre, in degrees. Zero is as authored. */
  rotationDeg: number
}

/** The shape's size as authored, in slide pixels. */
export interface ElementBox {
  width: number
  height: number
}

/** The slide, in slide pixels. */
export interface SlideBounds {
  width: number
  height: number
}

export interface Point {
  x: number
  y: number
}

/** An axis-aligned rectangle in whatever space the caller measures in. */
export interface RectLike {
  left: number
  top: number
  width: number
  height: number
}

export const IDENTITY_TRANSFORM: ElementTransform = Object.freeze({
  x: 0,
  y: 0,
  scaleX: 1,
  scaleY: 1,
  rotationDeg: 0
})

/**
 * The smallest a shape may become while being resized.
 *
 * A shape shrunk to nothing cannot be selected again, so the gesture that made it
 * unreachable would also be the last gesture possible on it.
 */
export const MIN_ELEMENT_PX = 16

/** How much of a shape must stay on the slide, so it can always be grabbed back. */
export const KEEP_VISIBLE_PX = 24

/** Shift rotates in this increment, the same 15 degrees PowerPoint uses. */
export const ROTATION_STEP_DEG = 15

/** How far the rotation handle floats above the shape's top edge. */
export const ROTATION_LEADER_PX = 28

/** The eight resize handles, clockwise from the top left. */
export const HANDLES = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'] as const
export type TransformHandle = (typeof HANDLES)[number]
/** The eight resize handles plus the rotation grip. */
export type GestureHandle = TransformHandle | 'rotate'

const CORNERS: ReadonlySet<string> = new Set(['nw', 'ne', 'se', 'sw'])
const EPSILON = 1e-4

/** Round to a sane number of decimals, so a float never reaches a style attribute. */
export function roundTo(value: number, decimals = 2): number {
  const factor = Math.pow(10, decimals)
  return Math.round(value * factor) / factor
}

/** True for the four corner handles, which scale both axes together. */
export function isCornerHandle(handle: TransformHandle): boolean {
  return CORNERS.has(handle)
}

/** The direction a handle pulls the shape's right edge: 1 east, -1 west, 0 neither. */
export function handleDirectionX(handle: TransformHandle): number {
  if (handle.includes('e')) return 1
  if (handle.includes('w')) return -1
  return 0
}

/** The direction a handle pulls the shape's bottom edge: 1 south, -1 north, 0 neither. */
export function handleDirectionY(handle: TransformHandle): number {
  if (handle.includes('s')) return 1
  if (handle.includes('n')) return -1
  return 0
}

/** Fold an angle into (-180, 180]. Visually identical angles compare equal. */
export function foldDegrees(degrees: number): number {
  const folded = ((degrees + 180) % 360 + 360) % 360 - 180
  return folded === -180 ? 180 : folded
}

/** Rotate a vector by an angle in degrees, positive clockwise on screen. */
export function rotateVector(point: Point, degrees: number): Point {
  const radians = (degrees * Math.PI) / 180
  const cos = Math.cos(radians)
  const sin = Math.sin(radians)
  return {
    x: point.x * cos - point.y * sin,
    y: point.x * sin + point.y * cos
  }
}

/** The angle of a pointer around a centre, in degrees, measured from three o'clock. */
export function pointerAngleDegrees(center: Point, point: Point): number {
  return (Math.atan2(point.y - center.y, point.x - center.x) * 180) / Math.PI
}

/** The angle swept from one pointer position to another around a centre. */
export function rotationDeltaDegrees(center: Point, from: Point, to: Point): number {
  return foldDegrees(pointerAngleDegrees(center, to) - pointerAngleDegrees(center, from))
}

/**
 * Force a transform into the only values this feature allows to exist.
 *
 * Scales are floored above zero: zero or negative is a flip, and a flipped shape is not
 * something a presenter can have meant. Angles are folded so "350" and "-10" are one
 * value, which keeps equality checks (and therefore undo) honest.
 */
export function normaliseTransform(transform: Partial<ElementTransform>): ElementTransform {
  const scaleX = Number.isFinite(transform.scaleX) ? (transform.scaleX as number) : 1
  const scaleY = Number.isFinite(transform.scaleY) ? (transform.scaleY as number) : 1
  return {
    x: roundTo(Number.isFinite(transform.x) ? (transform.x as number) : 0),
    y: roundTo(Number.isFinite(transform.y) ? (transform.y as number) : 0),
    scaleX: roundTo(Math.max(EPSILON, scaleX), 4),
    scaleY: roundTo(Math.max(EPSILON, scaleY), 4),
    rotationDeg: roundTo(foldDegrees(Number.isFinite(transform.rotationDeg) ? (transform.rotationDeg as number) : 0))
  }
}

/** The canonical form of a possibly-absent transform. */
export function transformOf(value: Partial<ElementTransform> | null | undefined): ElementTransform {
  if (!value) return IDENTITY_TRANSFORM
  return normaliseTransform(value)
}

/** True when a transform would leave the shape exactly as the deck drew it. */
export function isIdentityTransform(transform: ElementTransform | null | undefined): boolean {
  if (!transform) return true
  return (
    Math.abs(transform.x) < EPSILON &&
    Math.abs(transform.y) < EPSILON &&
    Math.abs(transform.scaleX - 1) < EPSILON &&
    Math.abs(transform.scaleY - 1) < EPSILON &&
    Math.abs(foldDegrees(transform.rotationDeg)) < EPSILON
  )
}

/** True when two transforms would draw the same shape. */
export function sameTransform(
  a: ElementTransform | null | undefined,
  b: ElementTransform | null | undefined
): boolean {
  if (!a || !b) return !a && !b
  return (
    Math.abs(a.x - b.x) < EPSILON &&
    Math.abs(a.y - b.y) < EPSILON &&
    Math.abs(a.scaleX - b.scaleX) < EPSILON &&
    Math.abs(a.scaleY - b.scaleY) < EPSILON &&
    Math.abs(foldDegrees(a.rotationDeg) - foldDegrees(b.rotationDeg)) < EPSILON
  )
}

/**
 * Fold the legacy offset map into the transform map.
 *
 * Moves used to be stored as bare {x,y} offsets. A tab that was opened before this
 * feature shipped can still hand one over, and a caller that only moves things has no
 * reason to know about scale factors.
 */
export function mergeElementTransforms(
  transforms: Record<string, ElementTransform> | undefined,
  offsets: Record<string, { x: number; y: number }> | undefined
): Record<string, ElementTransform> {
  const merged: Record<string, ElementTransform> = {}
  for (const [id, offset] of Object.entries(offsets ?? {})) {
    if (!offset) continue
    merged[id] = normaliseTransform({ x: offset.x, y: offset.y })
  }
  for (const [id, transform] of Object.entries(transforms ?? {})) {
    if (!transform) continue
    merged[id] = transformOf(transform)
  }
  return merged
}

/**
 * Resize one shape by dragging a handle.
 *
 * `delta` is the pointer movement in slide pixels, already divided by the zoom the page
 * happens to be drawn at. It is turned back into the shape's own axes first: a rotated
 * shape's "wider" is not the screen's "right", and without that correction dragging a
 * handle on a rotated shape used to grow it in a direction the pointer was not going.
 *
 * A corner scales both axes by one factor (the axis the pointer moved most decides,
 * which is what makes the corner track the pointer). An edge midpoint scales one axis.
 * The handle opposite the one being dragged stays nailed in place.
 */
export function resizeTransform(
  start: ElementTransform,
  handle: TransformHandle,
  delta: { dx: number; dy: number },
  box: ElementBox,
  options: { minSize?: number } = {}
): ElementTransform {
  const minSize = options.minSize ?? MIN_ELEMENT_PX
  const width = Math.max(EPSILON, box.width)
  const height = Math.max(EPSILON, box.height)
  const corner = isCornerHandle(handle)
  const dirX = handleDirectionX(handle)
  const dirY = handleDirectionY(handle)

  // The pointer moved in slide space; the shape lives in its own rotated space.
  const local = rotateVector({ x: delta.dx, y: delta.dy }, -start.rotationDeg)

  const visualWidth = Math.max(EPSILON, width * start.scaleX)
  const visualHeight = Math.max(EPSILON, height * start.scaleY)
  const factorX = dirX === 0 ? 1 : 1 + (dirX * local.x) / visualWidth
  const factorY = dirY === 0 ? 1 : 1 + (dirY * local.y) / visualHeight

  let factor: number
  if (corner) {
    factor = Math.abs(factorX - 1) >= Math.abs(factorY - 1) ? factorX : factorY
  } else if (dirX !== 0) {
    factor = factorX
  } else {
    factor = factorY
  }

  // A floor on the factor, not on the result: scaling up past the floor is untouched,
  // and scaling down stops where the shape is still grabbable.
  const scaleXFloor = minSize / visualWidth
  const scaleYFloor = minSize / visualHeight
  const floor = corner ? Math.max(scaleXFloor, scaleYFloor) : dirX !== 0 ? scaleXFloor : scaleYFloor
  factor = Math.max(factor, floor)

  const scaleX = roundTo(start.scaleX * (corner || dirX !== 0 ? factor : 1), 4)
  const scaleY = roundTo(start.scaleY * (corner || dirY !== 0 ? factor : 1), 4)
  const nextWidth = width * scaleX
  const nextHeight = height * scaleY

  // Keep the anchor still: the centre has to move by half the growth, towards the
  // handle being dragged. Then rotate that nudge back into slide coordinates.
  const shift = rotateVector(
    {
      x: (dirX * (nextWidth - visualWidth)) / 2,
      y: (dirY * (nextHeight - visualHeight)) / 2
    },
    start.rotationDeg
  )

  return normaliseTransform({
    x: start.x + shift.x,
    y: start.y + shift.y,
    scaleX,
    scaleY,
    rotationDeg: start.rotationDeg
  })
}

/**
 * Turn the shape by a dragged rotation grip.
 *
 * Shift snaps to the 15 degree step. Snapping is applied to the RESULT rather than to the
 * delta, so a shape rotated 7 degrees starts a snapped gesture from a clean multiple
 * instead of inheriting the odd angle.
 */
export function rotateTransform(
  start: ElementTransform,
  deltaDegrees: number,
  options: { snap?: boolean } = {}
): ElementTransform {
  let rotation = start.rotationDeg + deltaDegrees
  if (options.snap) {
    rotation = Math.round(rotation / ROTATION_STEP_DEG) * ROTATION_STEP_DEG
  }
  return normaliseTransform({ ...start, rotationDeg: rotation })
}

/**
 * Uniformly scale a shape from a touch pinch.
 *
 * The independent CSS scale property is centred on the authored layout box, so a pinch
 * only changes the two scale axes here.  A small floor keeps the shape grabbable; callers
 * may still run the result through constrainTransform to keep it on the slide.
 */
export function scaleTransform(
  start: ElementTransform,
  factor: number,
  box: ElementBox,
  options: { minSize?: number; maxScale?: number } = {}
): ElementTransform {
  const minSize = options.minSize ?? MIN_ELEMENT_PX
  const maxScale = options.maxScale ?? 4
  const width = Math.max(EPSILON, box.width * start.scaleX)
  const height = Math.max(EPSILON, box.height * start.scaleY)
  const minimum = Math.max(minSize / width, minSize / height)
  const safeFactor = Math.min(
    maxScale,
    Math.max(minimum, Number.isFinite(factor) && factor > 0 ? factor : 1)
  )
  return normaliseTransform({
    ...start,
    scaleX: start.scaleX * safeFactor,
    scaleY: start.scaleY * safeFactor
  })
}

/**
 * The axis-aligned box a transform draws, in slide pixels.
 *
 * `anchor` is where the deck put the shape's top left corner. Because rotation turns the
 * shape about its centre, the drawn shape is bounded by the rotated corners, so this is
 * the enclosing box rather than the shape itself.
 */
export function transformedRect(
  transform: ElementTransform,
  box: ElementBox,
  anchor: Point = { x: 0, y: 0 }
): RectLike {
  const width = Math.max(EPSILON, box.width * transform.scaleX)
  const height = Math.max(EPSILON, box.height * transform.scaleY)
  // Scaling happens about the LAYOUT box's centre, so the centre moves with the offset
  // only — not with the scale. Using the scaled width here would walk the shape away
  // from the corner the handle is anchored to.
  const center = {
    x: anchor.x + transform.x + box.width / 2,
    y: anchor.y + transform.y + box.height / 2
  }
  const radians = (transform.rotationDeg * Math.PI) / 180
  const cos = Math.abs(Math.cos(radians))
  const sin = Math.abs(Math.sin(radians))
  const halfWidth = (width * cos + height * sin) / 2
  const halfHeight = (width * sin + height * cos) / 2
  return {
    left: center.x - halfWidth,
    top: center.y - halfHeight,
    width: halfWidth * 2,
    height: halfHeight * 2
  }
}

/**
 * Slide a shape back until a grabbable piece of it is on the slide.
 *
 * A shape may hang off the edge — hiding next week's answer off the right side is a real
 * use — but it must never end up entirely outside, where nothing can select it again.
 */
export function constrainTransform(
  transform: ElementTransform,
  box: ElementBox,
  bounds: SlideBounds,
  anchor: Point = { x: 0, y: 0 },
  keepVisible = KEEP_VISIBLE_PX
): ElementTransform {
  const rect = transformedRect(transform, box, anchor)
  const margin = Math.max(0, Math.min(keepVisible, Math.min(bounds.width, bounds.height) / 2))
  if (!(bounds.width > 0) || !(bounds.height > 0)) return transform

  // The centre may sit anywhere that leaves `margin` pixels of the box inside the page.
  const lowX = margin - rect.width / 2
  const highX = bounds.width - margin + rect.width / 2
  const lowY = margin - rect.height / 2
  const highY = bounds.height - margin + rect.height / 2

  const centerX = anchor.x + transform.x + box.width / 2
  const centerY = anchor.y + transform.y + box.height / 2

  // A shape wider than the page cannot satisfy both limits; centring it is the only
  // placement that keeps the same amount of it visible on both sides.
  const clampedX = lowX > highX ? bounds.width / 2 : Math.min(highX, Math.max(lowX, centerX))
  const clampedY = lowY > highY ? bounds.height / 2 : Math.min(highY, Math.max(lowY, centerY))

  const deltaX = clampedX - centerX
  const deltaY = clampedY - centerY
  if (Math.abs(deltaX) < EPSILON && Math.abs(deltaY) < EPSILON) return transform
  return normaliseTransform({ ...transform, x: transform.x + deltaX, y: transform.y + deltaY })
}

/**
 * The CSS an independent-property transform needs, or null when there is none.
 *
 * Rotation and scale are written to the `rotate` and `scale` properties rather than to
 * `transform`. The library — and the animation engine on top of it — own `transform`,
 * and appending to it accumulated across repaints until a shape drifted on every render.
 * The independent properties compose with `transform` instead of replacing it, so a
 * fly-in still animates and still lands on the presenter's rotation.
 */
export function transformStyleOf(transform: ElementTransform): { rotate: string; scale: string } | null {
  const rotate = roundTo(foldDegrees(transform.rotationDeg))
  const scaleX = roundTo(transform.scaleX, 4)
  const scaleY = roundTo(transform.scaleY, 4)
  const needsRotate = Math.abs(rotate) > EPSILON
  const needsScale = Math.abs(scaleX - 1) > EPSILON || Math.abs(scaleY - 1) > EPSILON
  if (!needsRotate && !needsScale) return null
  return {
    rotate: rotate + 'deg',
    scale: scaleX + ' ' + scaleY
  }
}

/** A short, stable description of a transform, for a DOM data attribute and for tests. */
export function describeTransform(transform: ElementTransform): string {
  return [
    roundTo(transform.x),
    roundTo(transform.y),
    roundTo(transform.scaleX, 4),
    roundTo(transform.scaleY, 4),
    roundTo(foldDegrees(transform.rotationDeg))
  ].join(',')
}

/** The eight handle centres, in the same space as `rect`. */
export function handlePoints(rect: RectLike): Record<TransformHandle, Point> {
  const left = rect.left
  const top = rect.top
  const right = rect.left + rect.width
  const bottom = rect.top + rect.height
  const middleX = left + rect.width / 2
  const middleY = top + rect.height / 2
  return {
    nw: { x: left, y: top },
    n: { x: middleX, y: top },
    ne: { x: right, y: top },
    e: { x: right, y: middleY },
    se: { x: right, y: bottom },
    s: { x: middleX, y: bottom },
    sw: { x: left, y: bottom },
    w: { x: left, y: middleY }
  }
}

/** Where the rotation grip sits: above the top edge, on the shape's vertical centre. */
export function rotationHandlePoint(rect: RectLike, leader = ROTATION_LEADER_PX): Point {
  return { x: rect.left + rect.width / 2, y: rect.top - leader }
}

/** The CSS cursor a handle should show, so the grip says what it does. */
export function handleCursor(handle: GestureHandle, rotationDeg = 0): string {
  if (handle === 'rotate') return 'grab'
  const cursors: Record<TransformHandle, string> = {
    nw: 'nwse-resize',
    n: 'ns-resize',
    ne: 'nesw-resize',
    e: 'ew-resize',
    se: 'nwse-resize',
    s: 'ns-resize',
    sw: 'nesw-resize',
    w: 'ew-resize'
  }
  // A shape turned on its side swaps its horizontal and vertical grips.
  const quarter = Math.round(rotationDeg / 90)
  if (quarter % 2 === 0) return cursors[handle]
  const swapped: Record<TransformHandle, TransformHandle> = {
    nw: 'ne',
    n: 'e',
    ne: 'se',
    e: 's',
    se: 'sw',
    s: 'w',
    sw: 'nw',
    w: 'n'
  }
  return cursors[swapped[handle]]
}
