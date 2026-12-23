import {
  magnifierDomOffset,
  magnifierFocalPoint,
  type MagnifierPoint,
  type MagnifierRect
} from '@shared/magnifier-geometry'

/** What the magnifier is looking at. */
export type MagnifierSourceMode = 'slide' | 'documentPage' | 'whiteboard'

/** A box in window coordinates. */
export interface MagnifierSourceRect {
  left: number
  top: number
  width: number
  height: number
}

/** One look at the surface the magnifier samples. */
export interface MagnifierSourceFrame {
  /** The canvas holding the pixels, for the bitmap strategies. */
  canvas: HTMLCanvasElement | null
  /** Where that canvas sits in the window. */
  rect: MagnifierSourceRect
  /** A counter that changes whenever the canvas has been painted since the last look. */
  revision?: number
  /** Fill painted behind a transparent source canvas (the whiteboard ink layer). */
  background?: string
}

/**
 * A surface that is not the page frame the magnifier was born looking at.
 *
 * The overlay used to assume its subject was the slide frame and measure it. The board is
 * a different surface entirely — its own canvas, its own box, its own version — so the
 * caller hands it over instead: a `read` that returns the canvas and box now (a canvas can
 * be recreated), and a `version` that changes whenever the content does.
 */
export interface MagnifierSource {
  mode: MagnifierSourceMode
  /** Read the surface now. Called on every repaint, so a recreated canvas is picked up. */
  read(): MagnifierSourceFrame | null
  /** A value that changes whenever the surface's content changes; a change repaints. */
  version: number | string
}

/**
 * The two ways the magnifier fills its box.
 *
 * Both were written for the round lens and are kept as they were: the sampling is the part
 * that was right, and only the shape of the window around it changed. Keeping them here
 * rather than in the component means the overlay is only responsible for the frame — where
 * it sits, how it resizes — and not for how a page is read.
 */

/**
 * Paint a bitmap page into the box.
 *
 * A PDF page is already a canvas, so the box is a second canvas that samples the first
 * one. Sampling is exact, costs one blit per frame, and works whatever the page contains —
 * no re-parsing, no re-rendering, nothing to flicker.
 *
 * The focal point is in the source canvas's own CSS pixels and the box is measured in
 * device pixels, so the transform carries both the power and the device ratio.
 */
export function paintBitmapMagnifier(
  target: HTMLCanvasElement,
  source: HTMLCanvasElement,
  rect: MagnifierRect,
  pageOrigin: MagnifierPoint,
  zoom: number,
  background?: string
): void {
  const dpr = Math.min(2, window.devicePixelRatio || 1)
  const pixelsWide = Math.max(1, Math.floor(rect.width * dpr))
  const pixelsHigh = Math.max(1, Math.floor(rect.height * dpr))
  if (target.width !== pixelsWide) target.width = pixelsWide
  if (target.height !== pixelsHigh) target.height = pixelsHigh

  const ctx = target.getContext('2d')
  if (!ctx) return
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.clearRect(0, 0, target.width, target.height)
  if (background) {
    ctx.fillStyle = background
    ctx.fillRect(0, 0, target.width, target.height)
  }

  // The backing store is bigger than the CSS box whenever the device ratio is above 1, so
  // the source has to be drawn at its CSS size for the two to line up.
  const cssWidth = Math.max(1, source.clientWidth)
  const cssHeight = Math.max(1, source.clientHeight)
  if (cssWidth < 1 || cssHeight < 1) return

  const focal = magnifierFocalPoint(rect, pageOrigin)

  ctx.save()
  ctx.translate(target.width / 2, target.height / 2)
  ctx.scale(zoom * dpr, zoom * dpr)
  ctx.translate(-focal.x, -focal.y)
  ctx.drawImage(source, 0, 0, source.width, source.height, 0, 0, cssWidth, cssHeight)
  ctx.restore()
}

/**
 * The transform for the DOM strategy: a copy of the page, scaled about the focal point.
 *
 * A natively drawn page is live DOM, so the box holds a second copy at the same authored
 * size and scales it. Vector text stays vector: no re-rasterisation to flicker, and glyph
 * edges stay sharp at 4x, which is the whole reason to magnify a page of text.
 */
export function domMagnifierTransform(
  rect: MagnifierRect,
  pageOrigin: MagnifierPoint,
  zoom: number
): string {
  const offset = magnifierDomOffset(rect, pageOrigin, zoom)
  return 'translate(' + offset.x + 'px, ' + offset.y + 'px) scale(' + zoom + ')'
}
