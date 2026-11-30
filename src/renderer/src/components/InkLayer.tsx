import { useEffect, useRef, useState } from 'react'
import type { PointerEvent as ReactPointerEvent } from 'react'
import type { InkStroke } from '@shared/types'
import { drawStroke, paintStrokes, sizeCanvasToBox } from '../lib/stroke-canvas'

interface InkLayerProps {
  /** Bumped whenever the slide box is remeasured. */
  boxWidth: number
  boxHeight: number
  strokes: InkStroke[]
  /** Drawing is only captured in pen or eraser mode. */
  drawing: boolean
  tool: 'pen' | 'eraser'
  color: string
  widthPx: number
  /** Minimum contact size, in CSS pixels, that counts as a palm rather than a fingertip. */
  palmThreshold?: number
  onCommit: (stroke: InkStroke) => void
  /** Fires when a palm-sized contact starts or ends, so the host can show an eraser cue. */
  onPalmChange?: (active: boolean) => void
}

/**
 * Whether a pointer event is a palm rather than a deliberate mark.
 *
 * Two ways a classroom screen produces one: a whole hand resting on it, which arrives as a
 * touch with a large contact area, and the eraser end of a stylus, which the platform
 * reports as a pen with button 32 held.
 */
function isPalm(event: ReactPointerEvent<HTMLCanvasElement>, threshold: number): boolean {
  if (event.pointerType === 'pen' && (event.buttons & 32) !== 0) return true
  if (event.pointerType !== 'touch') return false
  return Math.max(event.width, event.height) >= threshold
}

/**
 * Annotation layer over the slide.
 *
 * It stays mounted when the pointer tool is active: unmounting the canvas used to
 * erase every stroke the moment the presenter switched back to pointer.
 */
export function InkLayer(props: InkLayerProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const drawingRef = useRef<InkStroke | null>(null)
  /** True while the current stroke came from a palm, so it erases instead of drawing. */
  const palmRef = useRef(false)
  /**
   * Where to draw the eraser ring, in viewport coordinates.
   *
   * Rendered here rather than by the host because this is the only place that sees the
   * pointer: a host would have to duplicate the listener and the coordinate maths for each
   * view that embeds the layer.
   */
  const [cue, setCue] = useState<{ x: number; y: number; size: number } | null>(null)
  const strokesRef = useRef<InkStroke[]>(props.strokes)
  const dprRef = useRef(1)

  strokesRef.current = props.strokes

  // Resize and repaint are separate concerns: resizing must not depend on strokes,
  // or every finished stroke would rebind the observer and reallocate the canvas.
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    if (props.boxWidth < 1 || props.boxHeight < 1) return
    dprRef.current = sizeCanvasToBox(canvas, props.boxWidth, props.boxHeight)
    paintStrokes(canvas, strokesRef.current, dprRef.current)
  }, [props.boxWidth, props.boxHeight])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    paintStrokes(canvas, props.strokes, dprRef.current)
  }, [props.strokes])

  const pointOf = (event: ReactPointerEvent<HTMLCanvasElement>): [number, number] => {
    const rect = event.currentTarget.getBoundingClientRect()
    return [(event.clientX - rect.left) / rect.width, (event.clientY - rect.top) / rect.height]
  }

  const onDown = (event: ReactPointerEvent<HTMLCanvasElement>): void => {
    // A palm is accepted even in pen mode: resting a hand on the screen during a lesson is
    // not a request to draw, and refusing it leaves a smudge across the slide.
    const palm = isPalm(event, props.palmThreshold ?? 40)
    if (!props.drawing && !palm) return
    palmRef.current = palm
    if (palm) {
      props.onPalmChange?.(true)
      // The ring matches the contact, so the reader can see how much a palm is about to
      // wipe before it wipes it.
      const contact = Math.max(event.width, event.height)
      setCue({ x: event.clientX, y: event.clientY, size: Math.min(160, Math.max(48, contact * 1.6)) })
    }
    event.currentTarget.setPointerCapture(event.pointerId)
    const [x, y] = pointOf(event)
    const stroke: InkStroke = {
      tool: palm ? 'eraser' : props.tool,
      color: props.color,
      width: props.widthPx,
      points: [x, y]
    }
    drawingRef.current = stroke

    const canvas = canvasRef.current
    const ctx = canvas?.getContext('2d')
    if (canvas && ctx) drawStroke(ctx, stroke, canvas.width, canvas.height, dprRef.current)
  }

  const onMove = (event: ReactPointerEvent<HTMLCanvasElement>): void => {
    if (palmRef.current) setCue((prev) => (prev ? { ...prev, x: event.clientX, y: event.clientY } : prev))
    const current = drawingRef.current
    if (!current) return
    const [x, y] = pointOf(event)
    // Push in place: rebuilding the array on every pointermove is quadratic in
    // stroke length and shows up as GC stutter on long annotations.
    const before = current.points.length
    current.points.push(x, y)

    const canvas = canvasRef.current
    const ctx = canvas?.getContext('2d')
    if (!canvas || !ctx) return
    const segment: InkStroke = {
      ...current,
      points: [current.points[before - 2], current.points[before - 1], x, y]
    }
    drawStroke(ctx, segment, canvas.width, canvas.height, dprRef.current)
  }

  const onUp = (): void => {
    const current = drawingRef.current
    drawingRef.current = null
    if (palmRef.current) {
      palmRef.current = false
      props.onPalmChange?.(false)
      setCue(null)
    }
    if (!current) return
    props.onCommit(current)
  }

  return (
    <>
      <canvas
        ref={canvasRef}
        className="ink-layer"
        data-testid="ink-layer"
        data-drawing={props.drawing}
        style={{ pointerEvents: props.drawing ? 'auto' : 'none' }}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onUp}
      />
      {/* The palm cue. A dashed ring at the contact's own size, so the reader can see what
          is about to be wiped before it is wiped — a palm leaves no other trace until the
          stroke lands. */}
      {cue ? (
        <span
          className="eraser-cursor eraser-cursor-palm"
          data-testid="palm-cursor"
          style={{ left: cue.x, top: cue.y, width: cue.size, height: cue.size }}
          aria-hidden="true"
        />
      ) : null}
    </>
  )
}
