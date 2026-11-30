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

interface WhiteboardProps {
  strokes: InkStroke[]
  tool: 'pen' | 'eraser'
  color: string
  widthPx: number
  /** Diameter of the ordinary eraser, so the ring matches what it removes. */
  eraserSize?: number
  /** Minimum contact size, in CSS pixels, that counts as a palm rather than a fingertip. */
  palmThreshold?: number
  onCommit: (stroke: InkStroke) => void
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
 * Full-screen annotation board, sharing the stroke kernel with slide ink.
 *
 * Resize and repaint are deliberately separate effects. Binding the resize
 * listener to the stroke list made every finished stroke reallocate the canvas,
 * which is what caused the flash and the full double repaint on each stroke.
 *
 * Palm erasing and the eraser ring are the same code as the slide layer, by way of
 * ../lib/palm. They were separate before, and the whiteboard quietly kept the old behaviour
 * when the slide layer was fixed.
 */
export function Whiteboard({
  strokes,
  tool,
  color,
  widthPx,
  eraserSize = 24,
  palmThreshold = PALM_DEFAULT,
  onCommit
}: WhiteboardProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const drawingRef = useRef<InkStroke | null>(null)
  /** True while the current stroke came from a palm, so it erases instead of drawing. */
  const palmRef = useRef(false)
  /** How many moves into the stroke we are, for catching a palm that started as a pen. */
  const framesRef = useRef(0)
  const [cue, setCue] = useState<EraserCue | null>(null)
  /** Mirrors palmRef for rendering: a ref change does not re-render, and data-mode is read during one. */
  const [palmMode, setPalmMode] = useState(false)
  const strokesRef = useRef<InkStroke[]>(strokes)
  const dprRef = useRef(1)

  strokesRef.current = strokes

  useEffect(() => {
    const resize = (): void => {
      const canvas = canvasRef.current
      if (!canvas) return
      dprRef.current = sizeCanvasToBox(canvas, window.innerWidth, window.innerHeight)
      paintStrokes(canvas, strokesRef.current, dprRef.current)
    }
    resize()
    window.addEventListener('resize', resize)
    return () => window.removeEventListener('resize', resize)
  }, [])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    paintStrokes(canvas, strokes, dprRef.current)
  }, [strokes])

  const pointOf = (event: ReactPointerEvent<HTMLCanvasElement>): [number, number] => {
    const rect = event.currentTarget.getBoundingClientRect()
    return [(event.clientX - rect.left) / rect.width, (event.clientY - rect.top) / rect.height]
  }

  /** Start an erasing stroke of the given width. Shared by the palm and late-palm paths. */
  const beginErase = (x: number, y: number, width: number): void => {
    const stroke: InkStroke = { tool: 'eraser', color, width, points: [x, y] }
    drawingRef.current = stroke
    const canvas = canvasRef.current
    const ctx = canvas?.getContext('2d')
    if (canvas && ctx) drawStroke(ctx, stroke, canvas.width, canvas.height, dprRef.current)
  }

  const onDown = (event: ReactPointerEvent<HTMLCanvasElement>): void => {
    framesRef.current = 0
    const palm = isPalmContact(event, palmThreshold)
    event.currentTarget.setPointerCapture(event.pointerId)
    const [x, y] = pointOf(event)

    if (palm) {
      palmRef.current = true
      setPalmMode(true)
      // As wide as the contact, not as wide as the pen: erasing with a 2px stroke under a
      // 120px hand wipes a line instead of the patch the hand is covering.
      const width = palmEraseWidth(contactSize(event))
      setCue({ x: event.clientX, y: event.clientY, size: width })
      beginErase(x, y, width)
      return
    }

    const stroke: InkStroke = { tool, color, width: widthPx, points: [x, y] }
    drawingRef.current = stroke
    const canvas = canvasRef.current
    const ctx = canvas?.getContext('2d')
    if (canvas && ctx) drawStroke(ctx, stroke, canvas.width, canvas.height, dprRef.current)
  }

  const onMove = (event: ReactPointerEvent<HTMLCanvasElement>): void => {
    const contact = contactSize(event)

    // A palm read as a pen on the first frame: the contact rectangle is often zero until the
    // browser has a second sample. Watch the next few frames and convert the stroke the
    // moment the area gives it away, rather than leaving a pen line across the board.
    if (!palmRef.current && drawingRef.current && framesRef.current < LATE_PALM_FRAMES) {
      const grew = event.pointerType === 'touch' && contact >= palmThreshold
      const manyFingers = event.pointerType === 'touch' && touchCount(event) >= MULTI_TOUCH_PALM
      if (grew || manyFingers) {
        palmRef.current = true
      setPalmMode(true)
        const width = palmEraseWidth(contact)
        const [x, y] = pointOf(event)
        setCue({ x: event.clientX, y: event.clientY, size: width })
        beginErase(x, y, width)
        framesRef.current = LATE_PALM_FRAMES
        return
      }
    }

    if (palmRef.current) {
      const width = palmEraseWidth(contact)
      if (drawingRef.current) drawingRef.current.width = width
      setCue({ x: event.clientX, y: event.clientY, size: width })
    } else if (tool === 'eraser') {
      setCue({ x: event.clientX, y: event.clientY, size: eraserSize })
    }

    framesRef.current += 1
    const current = drawingRef.current
    if (!current) return
    const [x, y] = pointOf(event)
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
    palmRef.current = false
    setPalmMode(false)
    setCue(null)
    if (!current) return
    onCommit(current)
  }

  /** The pointer left the board: nothing is being erased any more, so the ring must go. */
  const onLeave = (): void => {
    if (!drawingRef.current) setCue(null)
  }

  return (
    <>
      <canvas
        ref={canvasRef}
        className="whiteboard"
        data-testid="whiteboard"
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onUp}
        onPointerLeave={onLeave}
      />
      {cue ? (
        <span
          className="eraser-cursor"
          data-testid="whiteboard-eraser-cursor"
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
