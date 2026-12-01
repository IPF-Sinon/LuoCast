import {
  magnifierDomOffset,
  magnifierFocalPoint,
  type MagnifierPoint,
  type MagnifierRect
} from '@shared/magnifier-geometry'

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
  zoom: number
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
