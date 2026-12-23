import { useEffect, useRef, useState } from 'react'
import type { PointerEvent as ReactPointerEvent } from 'react'
import type { InkStroke } from '@shared/types'
import {
  appendStrokePoint,
  drawStroke,
  lastStrokeSegment,
  paintStrokes,
  settleStrokeWidths,
  sizeCanvasToBox
} from '../lib/stroke-canvas'
import {
  LATE_PALM_FRAMES,
  MULTI_TOUCH_PALM,
  PALM_DEFAULT,
  PointerStrokes,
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
  /** Shared canvas ref so the magnifier can composite the live annotations. */
  canvasRef?: { current: HTMLCanvasElement | null }
  /** Fired when the canvas pixels change, including strokes and erasures in flight. */
  onPaint?: () => void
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
  const internalCanvasRef = useRef<HTMLCanvasElement | null>(null)
  const canvasRef = props.canvasRef ?? internalCanvasRef
  /**
   * The strokes in flight, one per pointer.
   *
   * A single slot let two fingers write into the same points array, so the line jumped
   * between them on every move and drew a zigzag across the slide. Keyed by pointerId each
   * finger keeps its own stroke, and a palm can lock the others out.
   */
  const strokes = useRef(new PointerStrokes())
  /**
   * Where to draw the eraser ring, in viewport coordinates.
   *
   * Rendered here rather than by the host because this is the only place that sees the
   * pointer: a host would have to duplicate the listener and the coordinate maths for each
   * view that embeds the layer.
   */
  const [cue, setCue] = useState<EraserCue | null>(null)
  /** Mirrors the tracker for rendering: a ref change does not re-render, and data-mode is read during one. */
  const [palmMode, setPalmMode] = useState(false)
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
    props.onPaint?.()
  }, [props.boxWidth, props.boxHeight])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    paintStrokes(canvas, props.strokes, dprRef.current)
    props.onPaint?.()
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
  const beginErase = (pointerId: number, x: number, y: number, widthPx: number): void => {
    // The first sample carries its own width so the stroke is aligned for per-point
    // widths from the very first move, and a single tap still leaves a dot of the right
    // size (drawStroke stamps the first point with the width recorded here).
    const stroke: InkStroke = {
      tool: 'eraser',
      color: props.color,
      width: widthPx,
      pointWidths: [widthPx],
      points: [x, y]
    }
    strokes.current.begin(pointerId, stroke)
    const canvas = canvasRef.current
    const ctx = canvas?.getContext('2d')
    if (canvas && ctx) {
      drawStroke(ctx, stroke, canvas.width, canvas.height, dprRef.current)
      props.onPaint?.()
    }
  }

  /** Repaint from the committed strokes, dropping anything a palm invalidated. */
  const repaint = (): void => {
    const canvas = canvasRef.current
    if (!canvas) return
    paintStrokes(canvas, strokesRef.current, dprRef.current)
    props.onPaint?.()
  }

  /**
   * Hand the surface to a palm.
   *
   * The other strokes in flight are dropped, not committed: they were drawn by fingers
   * the reader did not mean to use, and leaving them behind puts stray marks under the
   * palm's own erasing. Repainting is what removes the segments already drawn for them.
   */
  const adoptPalm = (pointerId: number): void => {
    const dropped = strokes.current.claimPalm(pointerId)
    setPalmMode(true)
    props.onPalmChange?.(true)
    if (dropped.length > 0) repaint()
  }

  const onDown = (event: ReactPointerEvent<HTMLCanvasElement>): void => {
    // Only the primary button draws. A right press opens the page's context menu, and
    // recording it as a stroke left a dot on the slide under the menu — the menu then also
    // hid or showed that dot as if it were real annotation.
    if (event.button !== 0) return
    const pointerId = event.pointerId
    const threshold = props.palmThreshold ?? PALM_DEFAULT
    // A palm is accepted even in pen mode: resting a hand on the screen during a lesson is
    // not a request to draw, and refusing it leaves a smudge across the slide.
    const palm = isPalmContact(event, threshold)
    if (!props.drawing && !palm) return

    // While a palm owns the surface every other contact is ignored, so the fingertips of
    // the same resting hand cannot draw.
    if (!strokes.current.accepts(pointerId)) return

    const [x, y] = pointOf(event)
    event.currentTarget.setPointerCapture(pointerId)

    if (palm) {
      adoptPalm(pointerId)
      // The erasing stroke is as wide as the contact, not as wide as the pen. Erasing with
      // a 2px pen stroke under a 120px hand would wipe a line instead of the patch the hand
      // is covering, which is the opposite of what a palm is for.
      const width = palmEraseWidth(contactSize(event))
      setCue({ x: event.clientX, y: event.clientY, size: width })
      beginErase(pointerId, x, y, width)
      return
    }

    // The ordinary eraser removes a disc, so it is as wide as the eraser setting — not as
    // wide as the pen. Using widthPx here made the ring and the actual erasure disagree.
    const stroke: InkStroke = {
      tool: props.tool,
      color: props.color,
      width: props.tool === 'eraser' ? (props.eraserSize ?? 24) : props.widthPx,
      points: [x, y]
    }
    strokes.current.begin(pointerId, stroke)
    const canvas = canvasRef.current
    const ctx = canvas?.getContext('2d')
    if (canvas && ctx) {
      drawStroke(ctx, stroke, canvas.width, canvas.height, dprRef.current)
      props.onPaint?.()
    }
  }

  const onMove = (event: ReactPointerEvent<HTMLCanvasElement>): void => {
    const pointerId = event.pointerId
    if (!strokes.current.accepts(pointerId)) return

    const threshold = props.palmThreshold ?? PALM_DEFAULT
    const contact = contactSize(event)
    const current = strokes.current.get(pointerId)
    const isPalm = strokes.current.isPalm(pointerId)

    // A palm that was read as a pen on the first frame. The contact rectangle is often zero
    // until the browser has a second sample, so the first event of a hand press can look
    // like a fingertip. Rather than let it draw, watch the next few frames and convert the
    // stroke the moment the area gives it away.
    if (!isPalm && current && strokes.current.framesOf(pointerId) < LATE_PALM_FRAMES) {
      const grew = event.pointerType === 'touch' && contact >= threshold
      const manyFingers = event.pointerType === 'touch' && touchCount(event) >= MULTI_TOUCH_PALM
      if (grew || manyFingers) {
        adoptPalm(pointerId)
        const width = palmEraseWidth(contact)
        // Replace the mis-started stroke rather than adding to it: the points already
        // recorded were drawn with the pen's width and are not what the hand is doing.
        const [px, py] = pointOf(event)
        setCue({ x: event.clientX, y: event.clientY, size: width })
        strokes.current.drop(pointerId)
        repaint()
        beginErase(pointerId, px, py, width)
        strokes.current.countFrame(pointerId)
        return
      }
    }

    const palmNow = strokes.current.isPalm(pointerId)

    // While erasing with a palm, the width follows the contact: a hand does not keep the
    // same area as it moves, so every sample records the width it was taken at. The
    // stroke's own width stays the widest contact ever seen, which is now only a fallback:
    // a reader that understands one width (an older build, or ink saved before per-point
    // widths) still covers the whole swipe instead of narrowing it and reviving the edges.
    // The repaint itself uses the per-point widths, so nothing overflows when the hand
    // shrinks and nothing comes back.
    let sampleWidth: number | null = null
    if (palmNow) {
      const width = palmEraseWidth(contact)
      const active = strokes.current.get(pointerId)
      if (active) active.width = Math.max(active.width, width)
      sampleWidth = width
      setCue({ x: event.clientX, y: event.clientY, size: width })
    } else if (props.tool === 'eraser' && props.drawing) {
      // The ordinary eraser gets the same ring, at the size it actually removes.
      const size = props.eraserSize ?? 24
      setCue({ x: event.clientX, y: event.clientY, size })
    }

    strokes.current.countFrame(pointerId)
    const stroke = strokes.current.get(pointerId)
    if (!stroke) return
    const [x, y] = pointOf(event)
    // Push in place: rebuilding the array on every pointermove is quadratic in
    // stroke length and shows up as GC stutter on long annotations.
    appendStrokePoint(stroke, x, y, sampleWidth ?? stroke.width)

    const canvas = canvasRef.current
    const ctx = canvas?.getContext('2d')
    if (!canvas || !ctx) return
    // Only this finger's last segment: the other fingers have their own strokes.
    drawStroke(ctx, lastStrokeSegment(stroke), canvas.width, canvas.height, dprRef.current)
    props.onPaint?.()
  }

  const onUp = (event: ReactPointerEvent<HTMLCanvasElement>): void => {
    const pointerId = event.pointerId
    const current = strokes.current.end(pointerId)
    // A swipe whose hand never changed size is committed at that one width and without the
    // per-point array, so a steady palm is saved exactly like any other stroke.
    if (current) props.onCommit(settleStrokeWidths(current))

    // The ring belongs to whichever pointer is erasing. Only that pointer clears it, so
    // lifting one finger does not blank the cue for a palm still on the screen.
    const palmGone = !strokes.current.palmActive
    if (palmGone && palmMode) {
      setPalmMode(false)
      props.onPalmChange?.(false)
    }
    setCue(null)
  }

  /**
   * A pointer left the canvas.
   *
   * The stroke itself is not ended: with capture held the pointer still reports moves, and
   * the ring is only cleared when nothing is in flight at all.
   */
  const onLeave = (event: ReactPointerEvent<HTMLCanvasElement>): void => {
    if (!strokes.current.get(event.pointerId)) setCue(null)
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