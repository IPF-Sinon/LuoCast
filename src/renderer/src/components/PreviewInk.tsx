import { useEffect, useRef } from 'react'
import { paintStrokes } from '../lib/stroke-canvas'
import type { InkStroke } from '@shared/types'

/**
 * Annotations drawn over a preview page, read only.
 *
 * The preview is where a lesson is looked at, not where it is annotated, so this paints and
 * never takes a pointer. It is sized to the page's own shape rather than to a measured box:
 * a stroke is stored as a fraction of the page, so any rectangle with the page's aspect
 * ratio maps it correctly, and there is no layout measurement to go stale on a resize.
 */
export function PreviewInk({
  ratio,
  strokes
}: {
  /** The page's width divided by its height. */
  ratio: number
  strokes: InkStroke[]
}): React.JSX.Element {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const paint = (): void => {
      const box = canvas.getBoundingClientRect()
      if (box.width < 2 || box.height < 2) return
      const dpr = Math.min(2, window.devicePixelRatio || 1)
      const width = Math.max(1, Math.floor(box.width * dpr))
      const height = Math.max(1, Math.floor(box.height * dpr))
      if (canvas.width !== width) canvas.width = width
      if (canvas.height !== height) canvas.height = height
      paintStrokes(canvas, strokes, dpr)
    }
    paint()
    // The stage can be resized, and a fullscreen toggle changes the box without a re-render
    // of this component.
    const observer = new ResizeObserver(paint)
    observer.observe(canvas)
    return () => observer.disconnect()
  }, [strokes])

  return (
    <canvas
      ref={canvasRef}
      className="preview-ink"
      data-testid="preview-ink"
      // The page's shape, so the fractions land where they were drawn.
      style={{ aspectRatio: String(ratio) }}
      aria-hidden="true"
    />
  )
}
