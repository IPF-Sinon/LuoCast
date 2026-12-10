/**
 * Shared stroke drawing kernel.
 *
 * Slide annotations and the whiteboard use the same code so a pen behaves
 * identically on both surfaces, and a stroke that survives one survives the other.
 */

import type { InkStroke } from '@shared/types'

export type StrokeTool = 'pen' | 'eraser'

export interface StrokeStyle {
  color: string
  /** Width in CSS pixels; scaled by the canvas device ratio before drawing. */
  width: number
}

/** How many points a stroke's flat points array holds. */
function pointCount(stroke: InkStroke): number {
  return Math.floor(stroke.points.length / 2)
}

/**
 * The width sampled at one point, in CSS pixels.
 *
 * A palm eraser is as wide as the contact, and a hand does not keep one size as it rolls
 * across the panel, so each sample can carry its own width. Falls back to the stroke's
 * nominal width for the strokes that do not carry per-point widths — a pen, the ordinary
 * eraser, and every annotation saved before this field existed.
 */
export function pointWidthAt(stroke: InkStroke, index: number): number {
  const sampled = stroke.pointWidths?.[index]
  return typeof sampled === 'number' && Number.isFinite(sampled) && sampled > 0
    ? sampled
    : stroke.width
}

/**
 * Whether one path at one width draws the whole stroke.
 *
 * The fast path matters: a pen stroke is thousands of points at a single width, and
 * stroking it as one path is one draw call where the per-segment path is one per point.
 */
export function hasUniformWidth(stroke: InkStroke): boolean {
  if (!stroke.pointWidths || stroke.pointWidths.length === 0) return true
  const first = pointWidthAt(stroke, 0)
  const count = pointCount(stroke)
  for (let i = 1; i < count; i += 1) {
    if (pointWidthAt(stroke, i) !== first) return false
  }
  return true
}

/**
 * Append one sampled point to a stroke in flight, with the width it was drawn at.
 *
 * Widths are only recorded once one differs from the stroke's own width: a pen and a
 * steady hand are stored exactly as they always were, and only a variable-width swipe —
 * which is what a palm is — carries the extra array.
 */
export function appendStrokePoint(stroke: InkStroke, x: number, y: number, width: number): void {
  const index = pointCount(stroke)
  stroke.points.push(x, y)
  if (stroke.pointWidths === undefined && width === stroke.width) return
  const widths = stroke.pointWidths ?? []
  // Backfill the points recorded before the widths began, so index i always matches point i.
  while (widths.length < index) widths.push(stroke.width)
  widths.push(width)
  stroke.pointWidths = widths
}

/**
 * The segment from the second-to-last point to the last, for incremental drawing.
 *
 * Only this finger's newest segment is drawn while a stroke is in flight; the rest of the
 * canvas already holds the earlier ones. The segment carries the two widths it was
 * sampled at, so it is painted exactly as a later repaint of the whole stroke will paint it.
 */
export function lastStrokeSegment(stroke: InkStroke): InkStroke {
  const count = pointCount(stroke)
  const from = Math.max(0, count - 2) * 2
  const segment: InkStroke = { ...stroke, points: stroke.points.slice(from, from + 4) }
  if (stroke.pointWidths) {
    segment.pointWidths = stroke.pointWidths.slice(Math.max(0, count - 2), count)
  }
  return segment
}

/**
 * Tidy a stroke before it is committed.
 *
 * A swipe whose samples all share one width is stored at that width and without the
 * per-point array, so an ordinary pen or a steady hand is saved exactly as it always was.
 */
export function settleStrokeWidths(stroke: InkStroke): InkStroke {
  if (!stroke.pointWidths) return stroke
  if (!hasUniformWidth(stroke)) return stroke
  const settled: InkStroke = { ...stroke, width: pointWidthAt(stroke, 0) }
  delete settled.pointWidths
  return settled
}

/** Draw a single stroke onto a canvas of the given physical size. */
export function drawStroke(
  ctx: CanvasRenderingContext2D,
  stroke: InkStroke,
  width: number,
  height: number,
  dpr: number
): void {
  const pts = stroke.points
  if (pts.length < 2) return

  const count = pointCount(stroke)
  const xAt = (index: number): number => pts[index * 2] * width
  const yAt = (index: number): number => pts[index * 2 + 1] * height

  ctx.save()
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  ctx.strokeStyle = stroke.color
  ctx.fillStyle = stroke.color
  if (stroke.tool === 'eraser') ctx.globalCompositeOperation = 'destination-out'

  // A single point is a dot, not a zero-length path: without this a click left
  // nothing behind and the stroke vanished on the next repaint.
  if (count === 1) {
    ctx.beginPath()
    ctx.arc(xAt(0), yAt(0), (pointWidthAt(stroke, 0) * dpr) / 2, 0, Math.PI * 2)
    ctx.fill()
    ctx.restore()
    return
  }

  if (hasUniformWidth(stroke)) {
    ctx.beginPath()
    ctx.lineWidth = pointWidthAt(stroke, 0) * dpr
    ctx.moveTo(xAt(0), yAt(0))
    for (let i = 1; i < count; i += 1) ctx.lineTo(xAt(i), yAt(i))
    ctx.stroke()
    ctx.restore()
    return
  }

  // The width varies along the stroke — a palm following the hand. Each point is stamped
  // with a disc of the width sampled there, and each segment is stroked at the narrower of
  // its two widths. That is what the contact actually covered: the segment never widens to
  // the largest contact ever seen (the old overflow), and no point ever loses its own disc
  // (which would let erased ink come back on a repaint). Stamping discs and stroking
  // segments are both idempotent under destination-out, so replaying them in any order
  // reproduces the erase exactly.
  for (let i = 0; i < count; i += 1) {
    ctx.beginPath()
    ctx.arc(xAt(i), yAt(i), (pointWidthAt(stroke, i) * dpr) / 2, 0, Math.PI * 2)
    ctx.fill()
  }
  for (let i = 1; i < count; i += 1) {
    const narrowest = Math.min(pointWidthAt(stroke, i - 1), pointWidthAt(stroke, i))
    ctx.beginPath()
    ctx.lineWidth = narrowest * dpr
    ctx.moveTo(xAt(i - 1), yAt(i - 1))
    ctx.lineTo(xAt(i), yAt(i))
    ctx.stroke()
  }
  ctx.restore()
}

/** Repaint every stroke onto a cleared canvas. */
export function paintStrokes(
  canvas: HTMLCanvasElement,
  strokes: InkStroke[],
  dpr: number
): void {
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  ctx.clearRect(0, 0, canvas.width, canvas.height)
  for (const stroke of strokes) drawStroke(ctx, stroke, canvas.width, canvas.height, dpr)
}

/**
 * Size a canvas to its container in physical pixels.
 *
 * Returns the device ratio actually used, so callers can scale line widths.
 */
export function sizeCanvasToBox(canvas: HTMLCanvasElement, cssWidth: number, cssHeight: number): number {
  const dpr = Math.min(2, window.devicePixelRatio || 1)
  const width = Math.max(1, Math.floor(cssWidth * dpr))
  const height = Math.max(1, Math.floor(cssHeight * dpr))
  if (canvas.width !== width) canvas.width = width
  if (canvas.height !== height) canvas.height = height
  return dpr
}
