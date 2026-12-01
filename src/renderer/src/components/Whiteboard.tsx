import { useEffect, useRef, useState } from 'react'
import type { PointerEvent as ReactPointerEvent } from 'react'
import type { InkStroke } from '@shared/types'
import { BoardRoll, clampBoardHeight } from './BoardRoll'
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
  /** Children drawn over the paper, such as the page pill. */
  children?: React.ReactNode
  /** Called when the presenter rolls the blind up. */
  onCollapse?: () => void
}

/**
 * The height the board opens at: the full window less the space the roll bar and the
 * bottom chrome need.
 *
 * Computed rather than left to CSS because the same number has to be a real pixel value for
 * the drag to start from, and because a percentage here would disagree with the clamp the
 * moment the window was resized.
 */
function initialBoardHeight(): number {
  if (typeof window === 'undefined') return 0
  return clampBoardHeight(window.innerHeight - 82, window.innerHeight)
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
  onCommit,
  children,
  onCollapse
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
  /**
   * How tall the blind is, in CSS pixels.
   *
   * Held here rather than in Playback on purpose: Playback.tsx is being edited by another
   * task at the same time, and a board height is this component's own concern — nothing
   * outside needs to know it. It starts at the initial height the design calls for and is
   * dragged from there.
   */
  const [height, setHeight] = useState(() => initialBoardHeight())
  /** The window height the clamp is measured against, kept current for the drag. */
  const [viewport, setViewport] = useState(() => (typeof window === 'undefined' ? 0 : window.innerHeight))

  strokesRef.current = strokes

  /**
   * Size the canvas to the board, not to the window.
   *
   * This used to read window.innerWidth/innerHeight, which was correct while the board
   * filled the viewport. It is now a blind that can be dragged to any height, so a
   * viewport-sized canvas would be clipped by the board and — worse — every stroke is
   * stored as a fraction of the canvas, so a canvas taller than the board would stretch
   * the ink vertically.
   *
   * A ResizeObserver rather than a window listener: the height changes when the roll bar is
   * dragged, which fires no window resize at all.
   */
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const box = canvas.parentElement ?? canvas

    /** The CSS box the canvas was last sized to, so a no-op observer callback costs nothing. */
    let lastWidth = -1
    let lastHeight = -1

    const resize = (): void => {
      // clientWidth/Height of the board itself, so the canvas and its strokes share one
      // coordinate space with what the presenter sees.
      const width = box.clientWidth
      const height = box.clientHeight
      if (width <= 0 || height <= 0) return
      // An observer fires on every drag frame; repainting an unchanged box would redraw
      // thousands of points per frame for nothing.
      if (width === lastWidth && height === lastHeight) return
      lastWidth = width
      lastHeight = height
      dprRef.current = sizeCanvasToBox(canvas, width, height)
      // Repainting is what keeps the ink undistorted: every point is a fraction of the
      // canvas, so the same fractions on the new box land on the same place in the board.
      paintStrokes(canvas, strokesRef.current, dprRef.current)
    }

    resize()
    // The clamp is measured against the window, so a window resize can put the board's
    // current height outside the range; it is pulled back in rather than left hanging.
    const onWindowResize = (): void => {
      setViewport(window.innerHeight)
      setHeight((current) => clampBoardHeight(current, window.innerHeight))
    }
    window.addEventListener('resize', onWindowResize)
    const observer = new ResizeObserver(resize)
    observer.observe(box)
    // The window listener stays for a device-pixel-ratio change on a monitor switch, which
    // ResizeObserver does not report when the CSS box is unchanged.
    window.addEventListener('resize', resize)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', resize)
      window.removeEventListener('resize', onWindowResize)
    }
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
      {/* The blind. Its height is the one thing the drag changes, and the canvas measures
          against it rather than against the window: every stroke is stored as a fraction of
          the canvas, so a canvas taller than the paper would stretch the ink. */}
      <div
        className="whiteboard"
        data-testid="whiteboard"
        style={{ height }}
      >
        <div className="whiteboard-paper">
          <canvas
            ref={canvasRef}
            className="whiteboard-surface"
            data-testid="whiteboard-canvas"
            onPointerDown={onDown}
            onPointerMove={onMove}
            onPointerUp={onUp}
            onPointerCancel={onUp}
            onPointerLeave={onLeave}
          />
          {children}
        </div>
        <BoardRoll
          height={height}
          viewportHeight={viewport}
          onResize={setHeight}
          onCollapse={() => onCollapse?.()}
        />
      </div>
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
