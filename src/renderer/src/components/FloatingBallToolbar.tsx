import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { PointerEvent as ReactPointerEvent, ReactNode } from 'react'
import {
  Board,
  EnterFullscreen,
  Eraser,
  ExitFullscreen,
  Pen,
  Pointer,
  Trash,
  Undo
} from './icons'
import appIcon from '../assets/app-icon.png'
import { arcPositions } from '../lib/fab-arc'
import { EraserPopover, PenPopover } from './InkPopover'
import type { PlayTool } from './PlayToolbar'

/** Where the ball sits once it has been dragged, in CSS pixels from the window corner. */
export interface FabPosition {
  x: number
  y: number
}

/** Diameter of the expanded ball. */
const BALL = 48
/** Gap kept between the ball and the window edge it snapped to. */
const EDGE_GAP = 20
/** Movement under this is a click, not a drag. */
const DRAG_THRESHOLD = 4
/**
 * How far from the ball's centre the arc buttons sit.
 *
 * Seven 38px buttons across a half circle need a chord of at least 38px between neighbours.
 * At 74px that chord is 38.3px — touching, and overlapping the moment the arc shortens near a
 * window edge. At 90 it is 46.6px, which still leaves the whole cluster inside a short window.
 */
const ARC_RADIUS = 90
/** Clearance kept between the outermost arc button and the window edge. */
const ARC_EDGE_PAD = 28
/** How long the click that ends a drag is swallowed for. */
const DRAG_CLICK_MS = 400

export interface FloatingBallToolbarProps {
  tool: PlayTool
  boardOpen: boolean
  canUndo: boolean
  penColor: string
  penWidth: number
  eraserSize: number
  /** Shares the bar toolbar's auto-hide, so the ball fades with the rest of the chrome. */
  visible: boolean
  /** False while a stroke is being drawn: the ball gets out of the way of the pen. */
  expanded: boolean
  popover: 'pen' | 'eraser' | null
  /** Saved position from the settings layer; null means the default corner. */
  position: FabPosition | null
  onPosition: (position: FabPosition) => void
  onToggle: () => void
  onTool: (tool: PlayTool) => void
  onPopover: (kind: 'pen' | 'eraser' | null) => void
  onColor: (color: string) => void
  onWidth: (width: number) => void
  onEraserSize: (size: number) => void
  onUndo: () => void
  onClear: () => void
  onToggleBoard: () => void
  onEnd: () => void
  /** True while the window is fullscreen, so the action can read as a toggle. */
  fullscreen: boolean
  /** Enter or leave fullscreen. */
  onToggleFullscreen: () => void
}

function clamp(value: number, low: number, high: number): number {
  return Math.min(Math.max(low, value), Math.max(low, high))
}

/**
 * Default spot: bottom right, in the outer margin.
 *
 * Bottom right because that is the corner a right-handed presenter's thumb reaches
 * without crossing the page, and 96px up so it clears the page indicator and the
 * end-show button of the bar toolbar.
 */
function defaultPosition(): FabPosition {
  if (typeof window === 'undefined') return { x: EDGE_GAP, y: EDGE_GAP }
  return {
    x: Math.max(EDGE_GAP, window.innerWidth - BALL - EDGE_GAP),
    y: Math.max(EDGE_GAP, window.innerHeight - BALL - 96)
  }
}

/**
 * Keep the ball inside the window, and let the reader put it where they want.
 *
 * It used to snap to the nearer side edge on load, on every drag release and on every
 * window resize, so a ball dragged to the middle of the slide jumped to the edge the
 * moment it was let go. Where the ball sits is a preference, and a preference that
 * undoes itself is not one. Only the position is clamped now: it cannot be dragged out
 * of reach, and it is pulled back in when the window shrinks.
 */
function clampToWindow(position: FabPosition): FabPosition {
  if (typeof window === 'undefined') return position
  const maxX = Math.max(EDGE_GAP, window.innerWidth - BALL - EDGE_GAP)
  const maxY = Math.max(EDGE_GAP, window.innerHeight - BALL - EDGE_GAP)
  return {
    x: clamp(position.x, EDGE_GAP, maxX),
    y: clamp(position.y, EDGE_GAP, maxY)
  }
}

/**
 * Floating ball toolbar.
 *
 * A document read in a continuous column has text right up to both edges, so the
 * familiar bottom bar covers something the reader is trying to read. The ball is a
 * frosted circle that lives in a margin, expands into the same controls on demand,
 * and collapses the moment a stroke starts. At rest it draws small and translucent,
 * so even where it overlaps the page it does not hide a line of text; it only takes
 * its full 48px when the pointer is on it.
 */
export function FloatingBallToolbar(props: FloatingBallToolbarProps) {
  const {
    tool,
    boardOpen,
    canUndo,
    penColor,
    penWidth,
    eraserSize,
    visible,
    expanded,
    popover,
    fullscreen
  } = props

  const rootRef = useRef<HTMLDivElement | null>(null)
  const [position, setPosition] = useState<FabPosition>(() => clampToWindow(props.position ?? defaultPosition()))
  const positionRef = useRef(position)
  const [dragging, setDragging] = useState(false)
  const dragRef = useRef<{ dx: number; dy: number; moved: boolean; pointerId: number } | null>(null)
  /** Where the ball sits relative to the usable window, so a resize keeps its proportion. */
  const ratioRef = useRef<{ x: number; y: number }>({ x: 1, y: 0.8 })
  const ratioFrom = (next: FabPosition): { x: number; y: number } => {
    if (typeof window === 'undefined') return { x: 0, y: 0 }
    const usableX = Math.max(1, window.innerWidth - BALL - EDGE_GAP * 2)
    const usableY = Math.max(1, window.innerHeight - BALL - EDGE_GAP * 2)
    return {
      x: clamp((next.x - EDGE_GAP) / usableX, 0, 1),
      y: clamp((next.y - EDGE_GAP) / usableY, 0, 1)
    }
  }
  const positionFromRatio = (): FabPosition => {
    if (typeof window === 'undefined') return defaultPosition()
    return {
      x: EDGE_GAP + ratioRef.current.x * Math.max(1, window.innerWidth - BALL - EDGE_GAP * 2),
      y: EDGE_GAP + ratioRef.current.y * Math.max(1, window.innerHeight - BALL - EDGE_GAP * 2)
    }
  }
  /** True right after a drag, so the click that ends it does not also expand the ball. */
  const suppressClick = useRef(false)
  const suppressTimer = useRef<number | null>(null)

  const moveTo = useCallback((next: FabPosition): void => {
    positionRef.current = next
    setPosition(next)
  }, [])

  // Follow the saved position whenever the settings layer hands a new one over.
  const saved = props.position
  useEffect(() => {
    const next = clampToWindow(saved ?? defaultPosition())
    ratioRef.current = ratioFrom(next)
    moveTo(next)
  }, [saved, moveTo])

  // Keep the ball at the same proportion of the window when it is resized.
  useEffect(() => {
    const onResize = (): void => {
      const next = clampToWindow(positionFromRatio())
      moveTo(next)
      props.onPosition(next)
    }
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [moveTo, props])

  useEffect(() => {
    return () => {
      if (suppressTimer.current !== null) window.clearTimeout(suppressTimer.current)
    }
  }, [])

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0) return
    const root = rootRef.current
    if (!root) return
    const rect = root.getBoundingClientRect()
    dragRef.current = { dx: event.clientX - rect.left, dy: event.clientY - rect.top, moved: false, pointerId: event.pointerId }
    event.currentTarget.setPointerCapture(event.pointerId)
  }

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    const x = clamp(event.clientX - drag.dx, -BALL / 2, window.innerWidth - BALL / 2)
    const y = clamp(event.clientY - drag.dy, -BALL / 2, window.innerHeight - BALL / 2)
    if (!drag.moved && Math.hypot(x - positionRef.current.x, y - positionRef.current.y) < DRAG_THRESHOLD) return
    drag.moved = true
    setDragging(true)
    moveTo({ x, y })
  }

  const onPointerUp = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    dragRef.current = null
    event.currentTarget.releasePointerCapture(event.pointerId)
    setDragging(false)
    if (!drag.moved) return
    // The press that ended the drag must not also toggle the menu.
    suppressClick.current = true
    if (suppressTimer.current !== null) window.clearTimeout(suppressTimer.current)
    suppressTimer.current = window.setTimeout(() => {
      suppressClick.current = false
      suppressTimer.current = null
    }, DRAG_CLICK_MS)
    const settled = clampToWindow(positionRef.current)
    ratioRef.current = ratioFrom(settled)
    moveTo(settled)
    props.onPosition(settled)
  }

  /**
   * Selecting a tool also opens its panel; selecting it again closes the panel but
   * keeps the tool, exactly as the bottom bar behaves.
   */
  const pickTool = (id: PlayTool): void => {
    const panel = id === 'pen' ? 'pen' : id === 'eraser' ? 'eraser' : null
    const sameTool = tool === id
    props.onTool(id)
    // First click on a tool selects it and nothing else. Opening the colour panel on that
    // same click put a popover in front of the slide before the presenter had asked for it,
    // and made switching tools feel like two actions instead of one.
    //
    // A second click on the tool that is already selected is a request for its settings, and
    // clicking it a third time closes them.
    if (panel === null || !sameTool) {
      props.onPopover(null)
      return
    }
    props.onPopover(popover === panel ? null : panel)
  }

  const tools: Array<{ id: PlayTool; label: string; icon: ReactNode; testId: string }> = [
    { id: 'pointer', label: '指针', icon: <Pointer size={18} />, testId: 'fab-tool-pointer' },
    { id: 'pen', label: '画笔', icon: <Pen size={18} />, testId: 'fab-tool-pen' },
    { id: 'eraser', label: '橡皮', icon: <Eraser size={18} />, testId: 'fab-tool-eraser' }
  ]


  /**
   * Everything the ball can do, as data rather than markup.
   *
   * The buttons are placed on an arc, so their order matters and their count decides the
   * spacing. A list makes both obvious; the previous hand-written sequence of buttons and
   * separators could not be positioned without counting elements.
   */
  const actions: Array<{
    id: string
    label: string
    icon: ReactNode
    testId: string
    active?: boolean
    disabled?: boolean
    onClick: () => void
  }> = [
    ...tools.map((item) => ({
      id: item.id,
      label: item.label,
      icon: item.icon,
      testId: item.testId,
      active: tool === item.id,
      onClick: () => pickTool(item.id)
    })),
    {
      id: 'undo',
      label: '撤销（Ctrl+Z）',
      icon: <Undo size={18} />,
      testId: 'fab-undo',
      disabled: !canUndo,
      onClick: props.onUndo
    },
    {
      id: 'clear',
      label: '清空（可撤销）',
      icon: <Trash size={18} />,
      testId: 'fab-clear',
      onClick: props.onClear
    },
    {
      id: 'board',
      label: '白板（D）',
      icon: <Board size={18} />,
      testId: 'fab-board',
      active: boardOpen,
      onClick: props.onToggleBoard
    },
    {
      // A toggle rather than "end show": in a floating-ball layout the presenter is
      // usually already where they want to be, and dropping out of the show entirely was
      // the one action that could not be undone without reopening the file.
      id: 'end',
      label: fullscreen ? '退出全屏' : '全屏',
      icon: fullscreen ? <ExitFullscreen size={18} /> : <EnterFullscreen size={18} />,
      testId: 'fab-fullscreen',
      onClick: () => props.onToggleFullscreen()
    }
  ]

  // Which side the menu grows towards. Derived from the saved position rather than
  // from the DOM, so the first render already agrees with the last snap.
  const side = position.x + BALL / 2 < (typeof window === 'undefined' ? 0 : window.innerWidth / 2) ? 'left' : 'right'

  /**
   * Where the buttons sit, given how much room the ball has above and below it.
   *
   * The ball can be dragged anywhere, including to within a few pixels of the top or bottom
   * edge. The arc is trimmed to whatever vertical space exists rather than running off the
   * window: a shorter fan is usable, a button under the screen edge is not.
   */
  const compact = useMemo(() => {
    if (typeof window === 'undefined') return false
    const centreY = position.y + BALL / 2
    const roomUp = Math.max(0, centreY - ARC_EDGE_PAD)
    const roomDown = Math.max(0, window.innerHeight - centreY - ARC_EDGE_PAD)
    // Near an edge the usable arc becomes too short for seven buttons at a safe chord.
    // Fall back to the compact grid rather than stacking buttons on top of one another.
    return Math.min(roomUp, roomDown) < ARC_RADIUS * 1.15
  }, [actions.length, position.y])

  const arc = useMemo(() => {
    const viewportHeight = typeof window === 'undefined' ? 720 : window.innerHeight
    const centreY = position.y + BALL / 2
    return arcPositions({
      count: actions.length,
      side,
      radius: ARC_RADIUS,
      // Half a button of clearance at each end, so the outermost button is not flush with
      // the edge even when the room is exactly the radius.
      roomUp: Math.max(0, centreY - ARC_EDGE_PAD),
      roomDown: Math.max(0, viewportHeight - centreY - ARC_EDGE_PAD)
    })
  }, [actions.length, side, position.y])

  return (
    <div
      className="fab-root"
      ref={rootRef}
      data-testid="fab-toolbar"
      data-visible={visible}
      data-expanded={expanded}
      data-side={side}
      data-dragging={dragging}
      data-compact={compact ? (position.y < (typeof window === 'undefined' ? 720 : window.innerHeight) / 2 ? 'down' : 'up') : undefined}
      style={{ left: position.x, top: position.y }}
      onContextMenu={(event) => event.preventDefault()}
    >
      {/* The arc stays up while a settings panel is open. Hiding it made picking a tool
          look like the whole ball had folded away, and a second click on the same tool —
          the way to reach its colour or width — appeared to close everything. The panel is
          placed beyond the arc radius, so both can be on screen. */}
      {expanded ? (
        <div className={compact ? 'fab-menu fab-menu-compact' : 'fab-menu'} data-testid="fab-menu" data-compact={compact} role="menu">
          {actions.map((item, index) => {
            const { x, y } = arc[index]
            return (
              <button
                key={item.id}
                type="button"
                role="menuitem"
                className="fab-item fab-item-arc"
                data-active={item.active}
                title={item.label}
                aria-label={item.label}
                aria-pressed={item.active}
                data-testid={item.testId}
                disabled={item.disabled}
                style={{
                  // Centred on the arc point, then offset by the item's own half size.
                  transform: compact
                    ? undefined
                    : 'translate(-50%, -50%) translate(' + x + 'px, ' + y + 'px)',
                  // Stagger so the buttons appear in order rather than all at once.
                  animationDelay: index * 20 + 'ms'
                }}
                onClick={item.onClick}
              >
                {item.icon}
              </button>
            )
          })}
        </div>
      ) : null}

      <div
        className="fab-ball"
        role="button"
        tabIndex={0}
        aria-label={expanded ? '收起工具' : '展开工具'}
        aria-expanded={expanded}
        data-testid="fab-ball"
        // The ring around the ball says a tool is active; the icon alone cannot.
        data-active={tool !== 'pointer'}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onLostPointerCapture={onPointerUp}
        onContextMenu={(event) => event.preventDefault()}
        onClick={() => {
          if (suppressClick.current) return
          props.onToggle()
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            props.onToggle()
          }
        }}
      >
        <img className="fab-ball-icon" src={appIcon} alt="" draggable={false} aria-hidden="true" />
      </div>

      <PenPopover
        open={popover === 'pen'}
        color={penColor}
        width={penWidth}
        onColor={props.onColor}
        onWidth={props.onWidth}
        onClose={() => props.onPopover(null)}
      />
      <EraserPopover
        open={popover === 'eraser'}
        size={eraserSize}
        onSize={props.onEraserSize}
        onClose={() => props.onPopover(null)}
      />
    </div>
  )
}
