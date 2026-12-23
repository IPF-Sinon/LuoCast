import { useCallback, useEffect, useRef, useState } from 'react'
import type { CSSProperties, PointerEvent as ReactPointerEvent, ReactNode } from 'react'
import {
  MAGNIFIER_DEFAULT_ZOOM,
  MAGNIFIER_LIGHTS_OUT_SHADOW,
  centeredMagnifierRect,
  clampMagnifierZoom,
  magnifierFocalPoint,
  moveMagnifierRect,
  resizeMagnifierRect,
  type MagnifierCorner,
  type MagnifierRect
} from '@shared/magnifier-geometry'
import {
  domMagnifierTransform,
  paintBitmapMagnifier,
  type MagnifierSource,
  type MagnifierSourceMode
} from '../lib/magnifier-render'

interface MagnifierOverlayProps {
  /** The canvas holding the rendered page, for the bitmap strategy. */
  canvasRef?: { current: HTMLCanvasElement | null }
  /** The live annotation layer over the slide; it is a sibling of the page canvas. */
  inkCanvasRef?: { current: HTMLCanvasElement | null }
  /** The element the page is laid out in, for the DOM strategy and the focal origin. */
  frameRef?: { current: HTMLDivElement | null }
  /** A natively drawn page (PPTX or DOCX) is live DOM; anything else is a bitmap. */
  isNative?: boolean
  /** Rendered content for the DOM strategy: a second copy of the page. */
  children?: ReactNode
  /** Changes whenever what the page shows changes, so the box repaints on a page turn. */
  repaintKey?: unknown
  /**
   * A surface of the caller's choosing — a slide, a document page, the whiteboard.
   *
   * When present it is authoritative: the box samples `read()` and repaints when
   * `version` changes, rather than measuring the page frame. Absent, the overlay behaves
   * exactly as it always has, which is what keeps the slide and document paths working.
   */
  source?: MagnifierSource
  onClose: () => void
}

const HANDLES: MagnifierCorner[] = ['nw', 'ne', 'sw', 'se']

/**
 * The magnifier: a window onto the page that stays where it is put.
 *
 * It used to follow the pointer as a round lens, which is the wrong shape for the job. A
 * lens that follows the cursor is gone the moment you move the mouse, so reading a formula
 * and then looking at something else meant losing the magnification. This one is placed,
 * dragged, resized and left open, which is how a physical magnifier is actually used: put
 * it down on the thing you want to read.
 *
 * The sampling is unchanged from the lens — see lib/magnifier-render.ts — only the window
 * around it became a rectangle you can hold.
 */
export function MagnifierOverlay(props: MagnifierOverlayProps): ReactNode {
  const { canvasRef, inkCanvasRef, frameRef, isNative, children, repaintKey, source, onClose } = props
  const boxRef = useRef<HTMLDivElement | null>(null)
  const canvasTargetRef = useRef<HTMLCanvasElement | null>(null)
  /** The DOM strategy's ink copy; a canvas can be drawn once into a second surface. */
  const inkDomRef = useRef<HTMLCanvasElement | null>(null)
  const [rect, setRect] = useState<MagnifierRect>(() =>
    centeredMagnifierRect({ width: window.innerWidth, height: window.innerHeight })
  )
  const [zoom, setZoom] = useState(MAGNIFIER_DEFAULT_ZOOM)
  const [lightsOut, setLightsOut] = useState(false)
  const [pageOrigin, setPageOrigin] = useState({ x: 0, y: 0 })

  /**
   * What is being shown. The board is always sampled as pixels; a natively drawn page is
   * amplified as live DOM; a rendered bitmap page is sampled as pixels.
   */
  const mode: MagnifierSourceMode = source ? source.mode : isNative ? 'documentPage' : 'slide'
  const usesDomCopy = Boolean(isNative) && mode !== 'whiteboard'

  /** Which gesture is in flight, if any. Refs, because a drag must not wait for a render. */
  const dragRef = useRef<{ pointerId: number; x: number; y: number } | null>(null)
  const resizeRef = useRef<{ pointerId: number; corner: MagnifierCorner; x: number; y: number } | null>(
    null
  )

  /**
   * Where the page sits, in window coordinates.
   *
   * Both strategies need it, and it changes on a page turn, a view change and a resize, so
   * it is measured rather than assumed. Measuring in an effect rather than during render
   * keeps a layout read out of the render path. A source carries its own box, so there is
   * nothing to measure for one.
   */
  useEffect(() => {
    if (source) return
    const frame = frameRef?.current
    if (!frame) return
    const measure = (): void => {
      const box = frame.getBoundingClientRect()
      setPageOrigin({ x: box.left, y: box.top })
    }
    measure()
    window.addEventListener('resize', measure)
    return () => window.removeEventListener('resize', measure)
  }, [frameRef, repaintKey, source])

  /**
   * Paint the box from whatever surface it samples.
   *
   * The focal point is in the source's own CSS pixels and the box is measured in device
   * pixels, so paintBitmapMagnifier carries both the power and the device ratio. A source
   * is read on every call rather than held: a canvas can be recreated under the overlay.
   */
  const paint = useCallback((): void => {
    if (usesDomCopy) return
    const target = canvasTargetRef.current
    if (!target) return
    const frame = source ? source.read() : null
    const canvas = frame ? frame.canvas : (canvasRef?.current ?? null)
    if (!canvas) return
    if (canvas.getBoundingClientRect().width < 1) return
    const origin = frame ? { x: frame.rect.left, y: frame.rect.top } : pageOrigin
    paintBitmapMagnifier(target, canvas, rect, origin, zoom, frame?.background)
    // The page canvas and the ink layer are siblings; the lens must see both. Paint the
    // ink with the same focal transform after the page, so annotations are not missing.
    const ink = inkCanvasRef?.current
    if (ink && ink.width > 1 && ink.height > 1) {
      const ctx = target.getContext('2d')
      const dpr = Math.min(2, window.devicePixelRatio || 1)
      if (ctx) {
        const focal = magnifierFocalPoint(rect, origin)
        ctx.save()
        ctx.translate(target.width / 2, target.height / 2)
        ctx.scale(zoom * dpr, zoom * dpr)
        ctx.translate(-focal.x, -focal.y)
        ctx.drawImage(
          ink,
          0,
          0,
          ink.width,
          ink.height,
          0,
          0,
          ink.clientWidth || canvas.clientWidth,
          ink.clientHeight || canvas.clientHeight
        )
        ctx.restore()
      }
    }
  }, [usesDomCopy, source, canvasRef, inkCanvasRef, pageOrigin, rect, zoom])

  // Repaint the bitmap box whenever anything it shows could have changed: the box, the
  // power, the page itself, or a source that says its content changed. Without the page in
  // the deps a page turn would leave the box showing the previous page.
  const sourceVersion = source?.version
  useEffect(() => {
    paint()
  }, [paint, repaintKey, sourceVersion])

  // The DOM strategy copies the page as live DOM. The ink layer is a sibling canvas, so
  // draw its current pixels into a matching canvas inside the scaled copy as well.
  useEffect(() => {
    if (!usesDomCopy) return
    const target = inkDomRef.current
    const ink = inkCanvasRef?.current
    if (!target || !ink || ink.width < 1 || ink.height < 1) return
    if (target.width !== ink.width) target.width = ink.width
    if (target.height !== ink.height) target.height = ink.height
    const ctx = target.getContext('2d')
    if (!ctx) return
    ctx.clearRect(0, 0, target.width, target.height)
    ctx.drawImage(ink, 0, 0)
  }, [usesDomCopy, inkCanvasRef, repaintKey, sourceVersion, zoom, rect])

  /**
   * A live surface — the whiteboard — keeps painting while the box is open.
   *
   * A stroke in progress changes the canvas without changing the version (the version
   * moves on a commit), so a box that only repainted on version changes would show the ink
   * from before the stroke. The surface reports a paint counter instead, and the box
   * re-blits only when that counter moves: one drawImage per painted frame, nothing while
   * the board is idle.
   */
  const paintRef = useRef(paint)
  paintRef.current = paint
  useEffect(() => {
    if (!source || source.mode !== 'whiteboard') return
    if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') {
      return
    }
    let handle = 0
    let lastRevision: number | undefined
    const tick = (): void => {
      const frame = source.read()
      if (frame && frame.canvas && frame.revision !== lastRevision) {
        lastRevision = frame.revision
        paintRef.current()
      }
      handle = window.requestAnimationFrame(tick)
    }
    handle = window.requestAnimationFrame(tick)
    return () => window.cancelAnimationFrame(handle)
  }, [source])

  /**
   * Keep the box inside the viewport when the window shrinks.
   *
   * Without this a box dragged to the bottom-right stays off screen after the window is
   * made smaller, and since the handles are at the corners it could no longer be grabbed.
   */
  useEffect(() => {
    const onResize = (): void => {
      setRect((current) =>
        moveMagnifierRect(current, 0, 0, {
          width: window.innerWidth,
          height: window.innerHeight
        })
      )
    }
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  /**
   * The wheel changes the power.
   *
   * Bound to the box, not the window: the box is a placed object now, and stealing the
   * wheel from the document everywhere would break scrolling while it is open. No modifier
   * is required, because unlike the lens this is a control the pointer is deliberately on.
   */
  useEffect(() => {
    const box = boxRef.current
    if (!box) return
    const onWheel = (event: WheelEvent): void => {
      event.preventDefault()
      setZoom((z) => clampMagnifierZoom(z * (event.deltaY < 0 ? 1.12 : 1 / 1.12)))
    }
    box.addEventListener('wheel', onWheel, { passive: false })
    return () => box.removeEventListener('wheel', onWheel)
  }, [])

  const onPointerDown = useCallback((event: ReactPointerEvent<HTMLDivElement>): void => {
    // Only the frame itself starts a move. A pointer down on a handle or the badge must not
    // also drag the box, or resizing would slide it.
    if (event.target !== event.currentTarget) return
    dragRef.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY }
    event.currentTarget.setPointerCapture(event.pointerId)
  }, [])

  const onPointerMove = useCallback((event: ReactPointerEvent<HTMLDivElement>): void => {
    const viewport = { width: window.innerWidth, height: window.innerHeight }
    const drag = dragRef.current
    if (drag && drag.pointerId === event.pointerId) {
      const dx = event.clientX - drag.x
      const dy = event.clientY - drag.y
      dragRef.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY }
      setRect((current) => moveMagnifierRect(current, dx, dy, viewport))
      return
    }
    const resize = resizeRef.current
    if (resize && resize.pointerId === event.pointerId) {
      const dx = event.clientX - resize.x
      const dy = event.clientY - resize.y
      resizeRef.current = {
        pointerId: event.pointerId,
        corner: resize.corner,
        x: event.clientX,
        y: event.clientY
      }
      setRect((current) => resizeMagnifierRect(current, resize.corner, dx, dy, viewport))
    }
  }, [])

  const endGesture = useCallback((event: ReactPointerEvent<HTMLDivElement>): void => {
    if (dragRef.current?.pointerId === event.pointerId) dragRef.current = null
    if (resizeRef.current?.pointerId === event.pointerId) resizeRef.current = null
  }, [])

  const startResize = useCallback(
    (corner: MagnifierCorner) => (event: ReactPointerEvent<HTMLDivElement>) => {
      event.stopPropagation()
      resizeRef.current = { pointerId: event.pointerId, corner, x: event.clientX, y: event.clientY }
      event.currentTarget.setPointerCapture(event.pointerId)
    },
    []
  )

  const accent = 'var(--toolbar-accent, var(--accent))'
  /** The frame's own depth and glow, before any lights-out shade is added to it. */
  const frameGlow =
    '0 18px 48px rgba(0, 0, 0, 0.38), 0 0 22px color-mix(in srgb, ' + accent + ' 45%, transparent)'

  const frameStyle: CSSProperties = {
    position: 'fixed',
    left: rect.x,
    top: rect.y,
    width: rect.width,
    height: rect.height,
    borderRadius: 12,
    border: '2px solid color-mix(in srgb, ' + accent + ' 82%, #ffffff)',
    background: '#fff',
    // The lights-out shade rides on the frame itself, so it follows the box as it moves and
    // there is no second full-screen node to keep in step with it.
    boxShadow: lightsOut ? MAGNIFIER_LIGHTS_OUT_SHADOW + ', ' + frameGlow : frameGlow,
    overflow: 'visible',
    zIndex: 26,
    cursor: 'move',
    touchAction: 'none'
  }

  return (
    <>
      <div
        ref={boxRef}
        className="magnifier-box"
        data-testid="magnifier"
        style={frameStyle}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endGesture}
        onPointerCancel={endGesture}
        role="dialog"
        aria-label="放大镜"
      >
        <div
          style={{
            position: 'absolute',
            inset: 0,
            borderRadius: 10,
            overflow: 'hidden',
            pointerEvents: 'none'
          }}
        >
          {usesDomCopy ? (
            <div style={{ position: 'absolute', inset: 0, overflow: 'hidden' }}>
              <div
                className="magnifier-dom-scale"
                data-testid="magnifier-dom"
                style={{
                  position: 'absolute',
                  left: 0,
                  top: 0,
                  width: 'max-content',
                  transformOrigin: '0 0',
                  transform: domMagnifierTransform(rect, pageOrigin, zoom)
                }}
              >
                {children}
                <canvas
                  ref={inkDomRef}
                  data-testid="magnifier-ink-dom"
                  aria-hidden="true"
                  style={{
                    position: 'absolute',
                    left: 0,
                    top: 0,
                    width: '100%',
                    height: '100%',
                    pointerEvents: 'none'
                  }}
                />
              </div>
            </div>
          ) : (
            <canvas
              ref={canvasTargetRef}
              data-testid="magnifier-canvas"
              style={{ display: 'block', width: '100%', height: '100%' }}
            />
          )}
        </div>

        <span
          data-testid="magnifier-badge"
          style={{
            position: 'absolute',
            right: 8,
            top: 8,
            padding: '1px 7px',
            borderRadius: 9,
            background: 'rgba(18, 22, 30, 0.55)',
            color: '#fff',
            fontSize: 11,
            lineHeight: 1.6,
            fontVariantNumeric: 'tabular-nums',
            backdropFilter: 'blur(8px)',
            pointerEvents: 'none'
          }}
        >
          {zoom.toFixed(1)}×
        </span>

        {HANDLES.map((corner) => (
          <div
            key={corner}
            data-testid={'magnifier-handle-' + corner}
            onPointerDown={startResize(corner)}
            style={{
              position: 'absolute',
              width: 14,
              height: 14,
              borderRadius: '50%',
              background: '#fff',
              border: '2px solid ' + accent,
              boxSizing: 'border-box',
              cursor: corner + '-resize',
              ...handleOffset(corner)
            }}
          />
        ))}
      </div>

      {/* The controls sit just under the box, so they travel with it instead of living in
          a fixed corner the eye has to hunt for. */}
      <div
        data-testid="magnifier-controls"
        style={{
          position: 'fixed',
          left: rect.x + rect.width / 2,
          top: rect.y + rect.height + 10,
          transform: 'translateX(-50%)',
          display: 'flex',
          alignItems: 'center',
          gap: 2,
          padding: '4px 6px',
          borderRadius: 14,
          background: 'color-mix(in srgb, ' + accent + ' 22%, rgba(18, 22, 30, 0.55))',
          border: '1px solid color-mix(in srgb, ' + accent + ' 36%, rgba(255, 255, 255, 0.22))',
          backdropFilter: 'blur(14px) saturate(1.3)',
          boxShadow: '0 8px 24px rgba(0, 0, 0, 0.3)',
          zIndex: 27
        }}
      >
        <button
          type="button"
          data-testid="magnifier-lights"
          aria-pressed={lightsOut}
          onClick={() => setLightsOut((on) => !on)}
          title={lightsOut ? '开灯' : '关灯'}
          style={controlStyle}
        >
          <BulbIcon warm={lightsOut} />
          <span style={{ color: lightsOut ? '#f6c453' : '#fff' }}>
            {lightsOut ? '开灯' : '关灯'}
          </span>
        </button>
        <button
          type="button"
          data-testid="magnifier-close"
          onClick={onClose}
          title="关闭放大镜"
          style={controlStyle}
        >
          <CloseIcon />
          <span style={{ color: '#fff' }}>关闭</span>
        </button>
      </div>
    </>
  )
}

/** Pull each handle onto its corner, half outside the frame so it is easy to grab. */
function handleOffset(corner: MagnifierCorner): CSSProperties {
  const inset = -7
  const vertical = corner === 'nw' || corner === 'ne' ? { top: inset } : { bottom: inset }
  const horizontal = corner === 'nw' || corner === 'sw' ? { left: inset } : { right: inset }
  return { ...vertical, ...horizontal }
}

const controlStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 4,
  height: 26,
  padding: '0 9px',
  border: 0,
  borderRadius: 13,
  background: 'transparent',
  color: '#fff',
  fontSize: 12,
  cursor: 'pointer'
}

function BulbIcon(props: { warm: boolean }): ReactNode {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M9 18h6M10 21h4M12 3a6 6 0 0 0-3.6 10.8c.5.4.8 1 .9 1.6l.1.6h5.2l.1-.6c.1-.6.4-1.2.9-1.6A6 6 0 0 0 12 3Z"
        stroke={props.warm ? '#f6c453' : 'currentColor'}
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function CloseIcon(): ReactNode {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M6 6l12 12M18 6L6 18" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  )
}
