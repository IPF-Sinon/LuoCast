/**
 * Putting the ink back on top of the picture.
 *
 * The ink layer is a canvas inside the slide frame, and a canvas's pixels do not survive
 * cloning — the saved DOM would have an empty one. Its content is therefore replayed onto
 * a transparent canvas of its own and drawn over the finished slide.
 *
 * Replaying rather than screenshotting the live canvas is what makes the eraser correct.
 * The eraser is drawn with destination-out, which on a transparent canvas erases ink and
 * nothing else; if the strokes were painted straight onto the slide, an eraser stroke
 * would punch a hole through the slide itself.
 *
 * The same stroke kernel the screen uses draws the replay, so a stroke shared is the
 * stroke that was drawn.
 */

import type { InkStroke } from '@shared/types'
import { drawStroke } from '../stroke-canvas'

/** The part of a canvas replay needs, so a test can stand in for it. */
export interface InkSurface {
  width: number
  height: number
  getContext: (id: '2d') => CanvasRenderingContext2D | null
}

export type CreateInkSurface = (width: number, height: number) => InkSurface

export const defaultCreateInkSurface: CreateInkSurface = (width, height) => {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  return canvas
}

/**
 * Replay strokes onto a transparent canvas.
 *
 * Returns null when the host cannot give a 2D context, which is worth reporting rather
 * than throwing: the slide is still shareable without its annotations.
 */
export function replayInk(
  strokes: readonly InkStroke[],
  width: number,
  height: number,
  dpr: number,
  create: CreateInkSurface = defaultCreateInkSurface
): InkSurface | null {
  if (strokes.length === 0) return null
  const surface = create(Math.max(1, width), Math.max(1, height))
  const context = surface.getContext('2d')
  if (!context) return null
  context.clearRect(0, 0, surface.width, surface.height)
  for (const stroke of strokes) {
    // An eraser's destination-out applies to this canvas alone, which is exactly the
    // isolation the slide underneath needs.
    drawStroke(context, stroke as InkStroke, surface.width, surface.height, dpr)
  }
  return surface
}

/** Draw the replayed ink onto the finished slide. */
export function compositeInk(
  target: Pick<InkSurface, 'getContext' | 'width' | 'height'>,
  ink: InkSurface
): boolean {
  const context = target.getContext('2d')
  if (!context) return false
  context.drawImage(ink as unknown as CanvasImageSource, 0, 0)
  return true
}
