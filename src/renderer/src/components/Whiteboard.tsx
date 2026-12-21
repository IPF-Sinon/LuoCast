import { useEffect, useRef, useState } from 'react'
import type { PointerEvent as ReactPointerEvent } from 'react'
import type { InkStroke } from '@shared/types'
import type { MagnifierSourceRect } from '../lib/magnifier-render'
import { BoardRoll, clampBoardHeight } from './BoardRoll'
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
import { platform } from '../platform/api'

/**
 * A live view of the board's ink, for the magnifier.
 *
 * The overlay samples the board's canvas exactly as it samples a slide canvas, so all it
 * needs is the canvas and where that canvas sits in the window. The object is created once
 * per canvas and mutated in place: `version` advances on a stroke commit, a clear, an undo,
 * a page turn and a height change, and `revision` advances on every frame the canvas is
 * painted, so a box that is already open can follow a stroke while it is being drawn.
 */
export interface WhiteboardSample {
  canvas: HTMLCanvasElement
  /** The canvas's box in window coordinates. */
  rect: MagnifierSourceRect
  /** Advances on commit, clear, undo, page turn and height change. */
  version: number
  /** Advances on every paint of the canvas, including each frame of a stroke in flight. */
  revision: number
}

/**
 * The board's own chrome, and the neighbouring controls a press must not dismiss it from.
 *
 * A press on the paper, the roll bar or the pager belongs to the board. A press on the
 * toolbar, an ink panel, the floating ball or the magnifier is aimed at a control, and
 * closing the board from under it would make that control unusable. Everything else on the
 * screen is background.
 */
export const BOARD_KEEP_SELECTOR = [
  '.whiteboard',
  '.board-roll',
  '.board-pager',
  '.play-chrome',
  '.ink-popover',
  '.fab-root',
  '.stage-menu',
  '.magnifier-box',
  '[data-testid="magnifier"]',
  '[data-testid="magnifier-controls"]'
].join(', ')

/** Whether two stroke lists hold the same strokes, by reference. */
function sameStrokes(a: InkStroke[], b: InkStroke[]): boolean {
  if (a === b) return true
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false
  }
  return true
}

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
  /** A ref the host fills with the live sampling surface, for the magnifier overlay. */
  sampleRef?: { current: WhiteboardSample | null }
  /** Called with the new version whenever what the canvas shows changes. */
  onSampleChange?: (version: number) => void
  /** Bumped by the host on a board page turn, so the sampling version follows the page. */
  pageKey?: string | number
  /**
   * Put the board away when the background outside it is pressed. Defaults to true, and
   * only has an effect when `onCollapse` is provided.
   */
  closeOnOutside?: boolean
  /** True while the roll-up animation plays; the host unmounts once it ends. */
  closing?: boolean
  /** Board paper colour. The ink is unchanged when this changes. */
  background?: 'paper' | 'blackboard'
  onBackgroundChange?: (background: 'paper' | 'blackboard') => void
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
  onCollapse,
  sampleRef,
  onSampleChange,
  pageKey,
  closeOnOutside = true,
  closing = false,
  background: backgroundProp,
  onBackgroundChange
}: WhiteboardProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  /**
   * The strokes in flight, one per pointer.
   *
   * A single slot let two fingers write into the same points array, so the line jumped
   * between them and drew a zigzag across the board. Keyed by pointerId each finger keeps
   * its own stroke, and a palm can lock the others out.
   */
  const inFlight = useRef(new PointerStrokes())
  const [cue, setCue] = useState<EraserCue | null>(null)
  /** Mirrors the tracker for rendering: a ref change does not re-render, and data-mode is read during one. */
  const [palmMode, setPalmMode] = useState(false)
  const [localBackground, setLocalBackground] = useState<'paper' | 'blackboard'>('paper')
  const background = backgroundProp ?? localBackground
  const [boardMenu, setBoardMenu] = useState<{ x: number; y: number } | null>(null)
  const [boardNotice, setBoardNotice] = useState<string | null>(null)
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
  /*
   * The unroll is a CSS animation on mount, not a transition from a state flag.
   *
   * A transition needs the clipped value to be painted first, and a single
   * requestAnimationFrame can run before that paint: the blind then appeared fully open with
   * no motion at all, which is exactly what was reported. An animation declared on the
   * element starts with the element, so the first painted frame is the rolled-up one.
   */
  /** The window height the clamp is measured against, kept current for the drag. */
  const [viewport, setViewport] = useState(() => (typeof window === 'undefined' ? 0 : window.innerHeight))

  strokesRef.current = strokes

  // ------------------------------------------------------- the magnifier's sampling surface

  /** The single sample object handed to the host; its counters are bumped in place. */
  const sampleSlot = useRef<WhiteboardSample | null>(null)
  const revisionRef = useRef(0)
  /** The stroke list last seen, so an equal-but-new array does not advance the version. */
  const lastStrokesRef = useRef<InkStroke[] | null>(null)

  const readRect = (canvas: HTMLCanvasElement): MagnifierSourceRect => {
    const box = canvas.getBoundingClientRect()
    return { left: box.left, top: box.top, width: box.width, height: box.height }
  }

  const ensureSample = (): WhiteboardSample | null => {
    const canvas = canvasRef.current
    if (!canvas) return null
    let sample = sampleSlot.current
    if (!sample || sample.canvas !== canvas) {
      sample = { canvas, rect: readRect(canvas), version: 0, revision: revisionRef.current }
      sampleSlot.current = sample
      if (sampleRef) sampleRef.current = sample
    }
    return sample
  }

  /** Something that changes what the canvas shows happened: advance the version. */
  const publishSample = (): void => {
    const sample = ensureSample()
    if (!sample) return
    sample.rect = readRect(sample.canvas)
    sample.version += 1
    onSampleChange?.(sample.version)
  }

  /** The canvas was painted: advance the paint counter so a live box knows to re-blit. */
  const notePaint = (): void => {
    const sample = ensureSample()
    if (!sample) return
    revisionRef.current += 1
    sample.revision = revisionRef.current
  }

  // Refs so the effects below (which bind once) always call the current callbacks.
  const publishRef = useRef(publishSample)
  publishRef.current = publishSample
  const notePaintRef = useRef(notePaint)
  notePaintRef.current = notePaint
  const collapseRef = useRef(onCollapse)
  collapseRef.current = onCollapse
  /** Whether a press on the background can put the board away. */
  const canCloseOnOutside = closeOnOutside && onCollapse !== undefined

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
      notePaintRef.current()
      publishRef.current()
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
    notePaintRef.current()
    // A commit, a clear, an undo and a page turn all arrive as a new stroke list; an
    // equal-but-new array (a parent that rebuilds one each render) must not advance the
    // version, or the host would be repainted on every frame of its own re-render.
    const changed = lastStrokesRef.current !== null && !sameStrokes(lastStrokesRef.current, strokes)
    lastStrokesRef.current = strokes
    if (changed) publishRef.current()
  }, [strokes])

  // A page turn is also a new stroke list, but a host that holds two empty sheets would
  // otherwise give the same array twice; the page key makes the turn explicit.
  useEffect(() => {
    publishRef.current()
  }, [pageKey])

  /**
   * A press on the background puts the board away.
   *
   * Bound to the document rather than to a full-screen catcher element, because the board
   * is a blind: the slide stays visible down both sides and along the bottom, and a press
   * on any of that is a press on the background. Controls are exempted by selector, so
   * using the toolbar, an ink panel or the magnifier never closes the board from under the
   * pointer.
   *
   * The click the press produces is trapped on the next tick: the board unmounts on the
   * press, so without trapping it the click would land on the slide underneath and could
   * turn the page the reader was not asking to leave.
   */
  useEffect(() => {
    if (!canCloseOnOutside) return

    const swallowNextClick = (event: MouseEvent): void => {
      window.removeEventListener('click', swallowNextClick, true)
      event.preventDefault()
      event.stopPropagation()
    }

    const onPress = (event: PointerEvent): void => {
      const target = event.target
      if (!(target instanceof Element)) return
      if (target.closest(BOARD_KEEP_SELECTOR)) return
      window.addEventListener('click', swallowNextClick, true)
      // If the gesture is cancelled and no click ever comes, drop the trap.
      window.setTimeout(() => window.removeEventListener('click', swallowNextClick, true), 700)
      collapseRef.current?.()
    }

    document.addEventListener('pointerdown', onPress, true)
    return () => {
      document.removeEventListener('pointerdown', onPress, true)
      window.removeEventListener('click', swallowNextClick, true)
    }
  }, [canCloseOnOutside])

  const pointOf = (event: ReactPointerEvent<HTMLCanvasElement>): [number, number] => {
    const rect = event.currentTarget.getBoundingClientRect()
    return [(event.clientX - rect.left) / rect.width, (event.clientY - rect.top) / rect.height]
  }

  /** Start an erasing stroke of the given width. Shared by the palm and late-palm paths. */
  const beginErase = (pointerId: number, x: number, y: number, width: number): void => {
    // The first sample carries its own width so the stroke is aligned for per-point widths
    // from the first move, and a single tap still leaves a dot of the right size.
    const stroke: InkStroke = {
      tool: 'eraser',
      color,
      width,
      pointWidths: [width],
      points: [x, y]
    }
    inFlight.current.begin(pointerId, stroke)
    const canvas = canvasRef.current
    const ctx = canvas?.getContext('2d')
    if (canvas && ctx) {
      drawStroke(ctx, stroke, canvas.width, canvas.height, dprRef.current)
      notePaintRef.current()
    }
  }

  /** Repaint from the committed strokes, dropping anything a palm invalidated. */
  const repaint = (): void => {
    const canvas = canvasRef.current
    if (!canvas) return
    paintStrokes(canvas, strokesRef.current, dprRef.current)
    notePaintRef.current()
  }

  /**
   * Hand the surface to a palm.
   *
   * The other strokes in flight are dropped, not committed: they were drawn by fingers the
   * reader did not mean to use, and leaving them behind puts stray marks under the palm's
   * own erasing. Repainting is what removes the segments already drawn for them.
   */
  const adoptPalm = (pointerId: number): void => {
    const dropped = inFlight.current.claimPalm(pointerId)
    setPalmMode(true)
    if (dropped.length > 0) repaint()
  }

  const onDown = (event: ReactPointerEvent<HTMLCanvasElement>): void => {
    // Only the primary button draws, matching the slide's ink layer: a right press is not a
    // request to put a mark on the board.
    if (event.button !== 0) return
    const pointerId = event.pointerId
    const palm = isPalmContact(event, palmThreshold)
    // While a palm owns the surface every other contact is ignored, so the fingertips of
    // the same resting hand cannot draw.
    if (!inFlight.current.accepts(pointerId)) return

    event.currentTarget.setPointerCapture(pointerId)
    const [x, y] = pointOf(event)

    if (palm) {
      adoptPalm(pointerId)
      // As wide as the contact, not as wide as the pen: erasing with a 2px stroke under a
      // 120px hand wipes a line instead of the patch the hand is covering.
      const width = palmEraseWidth(contactSize(event))
      setCue({ x: event.clientX, y: event.clientY, size: width })
      beginErase(pointerId, x, y, width)
      return
    }

    // The ordinary eraser removes a disc, so it is as wide as the eraser setting — not as
    // wide as the pen. Using widthPx here made the ring and the actual erasure disagree.
    const stroke: InkStroke = {
      tool,
      color,
      width: tool === 'eraser' ? eraserSize : widthPx,
      points: [x, y]
    }
    inFlight.current.begin(pointerId, stroke)
    const canvas = canvasRef.current
    const ctx = canvas?.getContext('2d')
    if (canvas && ctx) {
      drawStroke(ctx, stroke, canvas.width, canvas.height, dprRef.current)
      notePaintRef.current()
    }
  }

  const onMove = (event: ReactPointerEvent<HTMLCanvasElement>): void => {
    const pointerId = event.pointerId
    if (!inFlight.current.accepts(pointerId)) return

    const contact = contactSize(event)
    const current = inFlight.current.get(pointerId)
    const isPalm = inFlight.current.isPalm(pointerId)

    // A palm read as a pen on the first frame: the contact rectangle is often zero until the
    // browser has a second sample. Watch the next few frames and convert the stroke the
    // moment the area gives it away, rather than leaving a pen line across the board.
    if (!isPalm && current && inFlight.current.framesOf(pointerId) < LATE_PALM_FRAMES) {
      const grew = event.pointerType === 'touch' && contact >= palmThreshold
      const manyFingers = event.pointerType === 'touch' && touchCount(event) >= MULTI_TOUCH_PALM
      if (grew || manyFingers) {
        adoptPalm(pointerId)
        const width = palmEraseWidth(contact)
        const [px, py] = pointOf(event)
        setCue({ x: event.clientX, y: event.clientY, size: width })
        inFlight.current.drop(pointerId)
        repaint()
        beginErase(pointerId, px, py, width)
        inFlight.current.countFrame(pointerId)
        return
      }
    }

    // While a palm is erasing, the width follows the contact: a hand does not keep one size
    // as it moves. Each sample records the width it was taken at, so a repaint reproduces
    // the erase exactly. The stroke's own width stays the widest contact ever seen, which
    // is only the fallback for a reader that understands one width — an older build, or ink
    // saved before per-point widths. Rendering uses the per-point widths, so nothing
    // overflows as the hand shrinks and nothing comes back.
    let sampleWidth: number | null = null
    if (inFlight.current.isPalm(pointerId)) {
      const width = palmEraseWidth(contact)
      const active = inFlight.current.get(pointerId)
      if (active) active.width = Math.max(active.width, width)
      sampleWidth = width
      setCue({ x: event.clientX, y: event.clientY, size: width })
    } else if (tool === 'eraser') {
      setCue({ x: event.clientX, y: event.clientY, size: eraserSize })
    }

    inFlight.current.countFrame(pointerId)
    const stroke = inFlight.current.get(pointerId)
    if (!stroke) return
    const [x, y] = pointOf(event)
    appendStrokePoint(stroke, x, y, sampleWidth ?? stroke.width)

    const canvas = canvasRef.current
    const ctx = canvas?.getContext('2d')
    if (!canvas || !ctx) return
    // Only this finger's last segment: the other fingers have their own strokes.
    drawStroke(ctx, lastStrokeSegment(stroke), canvas.width, canvas.height, dprRef.current)
    notePaintRef.current()
  }

  const onUp = (event: ReactPointerEvent<HTMLCanvasElement>): void => {
    const pointerId = event.pointerId
    const current = inFlight.current.end(pointerId)
    // A swipe whose hand never changed size is committed at that one width and without the
    // per-point array, so a steady palm is saved exactly like any other stroke.
    if (current) onCommit(settleStrokeWidths(current))

    // The ring belongs to whichever pointer is erasing. Only that pointer clears it, so
    // lifting one finger does not blank the cue for a palm still on the screen.
    if (!inFlight.current.palmActive) setPalmMode(false)
    setCue(null)
  }

  /**
   * A pointer left the board.
   *
   * The stroke itself is not ended: with capture held the pointer still reports moves, and
   * the ring is only cleared when nothing is in flight at all.
   */
  const onLeave = (event: ReactPointerEvent<HTMLCanvasElement>): void => {
    if (!inFlight.current.get(event.pointerId)) setCue(null)
  }

  const changeBackground = (next: 'paper' | 'blackboard'): void => {
    if (onBackgroundChange) onBackgroundChange(next)
    else setLocalBackground(next)
  }

  /** Export the current board, with its paper colour, as a standalone PNG. */
  const exportBoard = async (): Promise<void> => {
    const source = canvasRef.current
    if (!source) return
    setBoardMenu(null)
    try {
      const out = document.createElement('canvas')
      out.width = source.width
      out.height = source.height
      const ctx = out.getContext('2d')
      if (!ctx) throw new Error('无法创建白板导出画布')
      ctx.fillStyle = background === 'blackboard' ? '#111827' : '#fdfdfb'
      ctx.fillRect(0, 0, out.width, out.height)
      ctx.drawImage(source, 0, 0)
      const base64 = out.toDataURL('image/png').split(',')[1] ?? ''
      const result = await platform().saveSlideSnapshot({
        pngBase64: base64,
        format: 'png',
        title: '白板板书',
        pageIndex: 0,
        pageCount: 1
      })
      if (result.saved) setBoardNotice('板书已保存' + (result.path ? '：' + result.path : ''))
    } catch (error) {
      setBoardNotice(error instanceof Error ? error.message : String(error))
    }
  }

  useEffect(() => {
    if (!boardNotice) return
    const timer = window.setTimeout(() => setBoardNotice(null), 3000)
    return () => window.clearTimeout(timer)
  }, [boardNotice])

  return (
    <>
      {/* The blind. Its height is the one thing the drag changes, and the canvas measures
          against it rather than against the window: every stroke is stored as a fraction of
          the canvas, so a canvas taller than the paper would stretch the ink. */}
      <div
        className="whiteboard"
        data-testid="whiteboard"
        data-background={background}
        data-closing={closing ? 'true' : undefined}
        style={{ height }}
        onContextMenu={(event) => {
          event.preventDefault()
          event.stopPropagation()
          setBoardMenu({ x: event.clientX, y: event.clientY })
        }}
      >
        <div
          className="whiteboard-paper"
          style={{ background: background === 'blackboard' ? '#111827' : '#fdfdfb' }}
        >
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
      {boardMenu ? (
        <>
          <div
            className="stage-menu-catcher"
            role="presentation"
            onClick={() => setBoardMenu(null)}
            onContextMenu={(event) => {
              event.preventDefault()
              setBoardMenu(null)
            }}
          />
          <div
            className="stage-menu"
            data-testid="whiteboard-menu"
            role="menu"
            style={{ left: Math.min(boardMenu.x, window.innerWidth - 180), top: Math.min(boardMenu.y, window.innerHeight - 130) }}
          >
            <button type="button" role="menuitem" data-testid="whiteboard-export" onClick={() => void exportBoard()}>
              导出板书（PNG）
            </button>
            <button
              type="button"
              role="menuitem"
              data-testid="whiteboard-toggle-background"
              onClick={() => {
                changeBackground(background === 'paper' ? 'blackboard' : 'paper')
                setBoardMenu(null)
              }}
            >
              {background === 'paper' ? '切换为黑板' : '切换为白板'}
            </button>
          </div>
        </>
      ) : null}
      {boardNotice ? (
        <div className="preview-notice" role="status" data-testid="whiteboard-notice">
          {boardNotice}
        </div>
      ) : null}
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
