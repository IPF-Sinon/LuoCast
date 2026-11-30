import { useEffect, useRef, useState } from 'react'
import type { PointerEvent as ReactPointerEvent } from 'react'
import type { InkStroke } from '@shared/types'
import { drawStroke, paintStrokes, sizeCanvasToBox } from '../lib/stroke-canvas'
import {
  LATE_PALM_FRAMES,
  MULTI_TOUCH_PALM,
  PALM_DEFAULT,
  contactSize,
  isPalmContact,
  palmEraseWidth,
  touchCount
} from '../lib/palm'
import type { EraserCue } from '../lib/palm'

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
  /** Diameter of the ordinary eraser, so the ring matches what it actually removes. */
  eraserSize?: number
  onCommit: (stroke: InkStroke) => void
  /** Fires when a palm-sized contact starts or ends, so the host can show an eraser cue. */
  onPalmChange?: (active: boolean) => void
}

/** The eraser glyph shown in the middle of the cue ring. */
function EraserMark({ size }: { size: number }): React.JSX.Element {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M8.5 20.5 3.8 15.8a1.6 1.6 0 0 1 0-2.3l8.4-8.4a1.6 1.6 0 0 1 2.3 0l4.7 4.7a1.6 1.6 0 0 1 0 2.3l-8.1 8.4z" />
      <path d="m7 12 5 5" />
    </svg>
  )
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
  const [cue, setCue] = useState<EraserCue | null>(null)
  /** Mirrors palmRef for rendering: a ref change does not re-render, and data-mode is read during one. */
  const [palmMode, setPalmMode] = useState(false)
  /** How many moves into the stroke we are, for catching a palm that started as a pen. */
  const framesRef = useRef(0)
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

  /**
   * Start an erasing stroke of the given width at a point, in normalised coordinates.
   *
   * Used both when a palm starts the stroke and when one is recognised a few frames in, so
   * the two paths produce the same stroke rather than two subtly different ones.
   */
  const beginErase = (x: number, y: number, widthPx: number): void => {
    const stroke: InkStroke = { tool: 'eraser', color: props.color, width: widthPx, points: [x, y] }
    drawingRef.current = stroke
    const canvas = canvasRef.current
    const ctx = canvas?.getContext('2d')
    if (canvas && ctx) drawStroke(ctx, stroke, canvas.width, canvas.height, dprRef.current)
  }

  const onDown = (event: ReactPointerEvent<HTMLCanvasElement>): void => {
    framesRef.current = 0
    const threshold = props.palmThreshold ?? PALM_DEFAULT
    // A palm is accepted even in pen mode: resting a hand on the screen during a lesson is
    // not a request to draw, and refusing it leaves a smudge across the slide.
    const palm = isPalmContact(event, threshold)
    if (!props.drawing && !palm) return

    palmRef.current = palm
    setPalmMode(palm)
    const [x, y] = pointOf(event)
    event.currentTarget.setPointerCapture(event.pointerId)

    if (palm) {
      props.onPalmChange?.(true)
      // The erasing stroke is as wide as the contact, not as wide as the pen. Erasing with a
      // 2px pen stroke under a 120px hand would wipe a line instead of the patch the hand is
      // covering, which is the opposite of what a palm is for.
      const width = palmEraseWidth(contactSize(event))
      setCue({ x: event.clientX, y: event.clientY, size: width })
      beginErase(x, y, width)
      return
    }

    const stroke: InkStroke = {
      tool: props.tool,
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
    const threshold = props.palmThreshold ?? PALM_DEFAULT
    const contact = contactSize(event)

    // A palm that was read as a pen on the first frame. The contact rectangle is often zero
    // until the browser has a second sample, so the first event of a hand press can look like
    // a fingertip. Rather than let it draw, watch the next few frames and convert the stroke
    // the moment the area gives it away.
    if (!palmRef.current && drawingRef.current && framesRef.current < LATE_PALM_FRAMES) {
      const grew = event.pointerType === 'touch' && contact >= threshold
      const manyFingers = event.pointerType === 'touch' && touchCount(event) >= MULTI_TOUCH_PALM
      if (grew || manyFingers) {
        palmRef.current = true
        setPalmMode(true)
        props.onPalmChange?.(true)
        const width = palmEraseWidth(contact)
        // Replace the mis-started stroke rather than adding to it: the points already recorded
        // were drawn with the pen's width and are not what the hand is doing.
        const [x, y] = pointOf(event)
        setCue({ x: event.clientX, y: event.clientY, size: width })
        beginErase(x, y, width)
        framesRef.current = LATE_PALM_FRAMES
        return
      }
    }

    // While erasing with a palm, the width follows the contact: a hand does not keep the same
    // area as it moves, and a fixed width would either leave marks or take too much.
    if (palmRef.current) {
      const width = palmEraseWidth(contact)
      if (drawingRef.current) drawingRef.current.width = width
      setCue({ x: event.clientX, y: event.clientY, size: width })
    } else if (props.tool === 'eraser' && props.drawing) {
      // The ordinary eraser gets the same ring, at the size it actually removes.
      const size = props.eraserSize ?? 24
      setCue({ x: event.clientX, y: event.clientY, size })
    }

    framesRef.current += 1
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
    framesRef.current = 0
    const current = drawingRef.current
    drawingRef.current = null
    if (palmRef.current) {
      palmRef.current = false
    setPalmMode(false)
      props.onPalmChange?.(false)
    }
    // The ring goes when the pointer lifts, whether that was a palm or the eraser.
    setCue(null)
    if (!current) return
    props.onCommit(current)
  }

  /** The pointer left the canvas: nothing is being erased any more, so the ring must go. */
  const onLeave = (): void => {
    if (!drawingRef.current) setCue(null)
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
        onPointerLeave={onLeave}
      />
      {/* What the eraser is about to remove, at exactly the size it will remove it.
          A ring alone leaves the reader guessing which end is the eraser; the mark in the
          middle answers that without a label. */}
      {cue ? (
        <span
          className="eraser-cursor"
          data-testid="palm-cursor"
          data-mode={palmMode ? 'palm' : 'eraser'}
          style={{ left: cue.x, top: cue.y, width: cue.size, height: cue.size }}
          aria-hidden="true"
        >
          <EraserMark size={Math.min(20, cue.size * 0.42)} />
        </span>
      ) : null}
    </>
  )
}
