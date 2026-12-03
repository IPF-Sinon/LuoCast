import { useCallback, useEffect, useRef, useState } from 'react'
import type { PointerEvent as ReactPointerEvent } from 'react'

/** The board's height limits, in CSS units, as the roll bar clamps them. */
export const BOARD_MIN_VH = 22
export const BOARD_BOTTOM_GAP_PX = 76

/**
 * The board's height for a drag, clamped to the two limits the roll allows.
 *
 * Exported because the clamp is the part with an off-by-one worth pinning: the top limit is
 * a fraction of the viewport and the bottom limit is a fixed gap from its foot, so they have
 * to be compared in the same unit. A percentage would be wrong for the floor: 22vh of a
 * 400px window is 88px, which is less than the roll bar itself.
 */
export function clampBoardHeight(desiredPx: number, viewportPx: number): number {
  const floor = (viewportPx * BOARD_MIN_VH) / 100
  const ceiling = Math.max(floor, viewportPx - BOARD_BOTTOM_GAP_PX)
  return Math.round(Math.min(Math.max(desiredPx, floor), ceiling))
}

interface BoardRollProps {
  /** Current height in CSS pixels. */
  height: number
  /** The window height the clamp is measured against. */
  viewportHeight: number
  onResize: (height: number) => void
  /** A single click on the handle, or the handle being released without a drag. */
  onCollapse: () => void
}

/**
 * The roll bar under the board: drag it to change the height, tap the handle to roll up.
 *
 * The two gestures share one element because that is how a real blind behaves, and it means
 * the presenter does not have to find two targets. A drag and a tap are told apart by
 * distance: a few pixels of movement is a drag, none at all is a tap.
 */
export function BoardRoll({ height, viewportHeight, onResize, onCollapse }: BoardRollProps) {
  const dragRef = useRef<{
    startY: number
    startHeight: number
    moved: boolean
    /** Whether the press began on the handle, recorded before capture retargets events. */
    onHandle: boolean
  } | null>(null)
  const [dragging, setDragging] = useState(false)

  const onPointerDown = useCallback((event: ReactPointerEvent<HTMLDivElement>): void => {
    // Where the press landed is recorded now, because it is the only moment it is knowable.
    //
    // The bar captures the pointer immediately below, and capture retargets every later
    // pointer event to the capturing element: by the time the finger lifts, event.target is
    // the bar no matter what it started on. Asking the release "did this land on the
    // handle?" therefore always answered no, and tapping the ^ did nothing at all — the
    // button was there, looked pressable, and was inert.
    const onHandle = (event.target as HTMLElement).closest('[data-testid="board-handle"]') !== null
    event.currentTarget.setPointerCapture(event.pointerId)
    dragRef.current = { startY: event.clientY, startHeight: height, moved: false, onHandle }
    setDragging(true)
  }, [height])

  const onPointerMove = useCallback((event: ReactPointerEvent<HTMLDivElement>): void => {
    const drag = dragRef.current
    if (!drag) return
    const delta = event.clientY - drag.startY
    // 3px of slop: a finger is not still while it taps, and without this every tap would
    // also nudge the height.
    if (Math.abs(delta) > 3) drag.moved = true
    if (!drag.moved) return
    onResize(clampBoardHeight(drag.startHeight + delta, viewportHeight))
  }, [onResize, viewportHeight])

  const finish = useCallback((): void => {
    const drag = dragRef.current
    dragRef.current = null
    setDragging(false)
    if (!drag) return
    // A press on the handle that never moved is the collapse gesture. The answer comes from
    // where the press landed, not from the release: see onPointerDown.
    if (!drag.moved && drag.onHandle) onCollapse()
  }, [onCollapse])

  // Escape rolls the board up as well: a presenter who has finished with the board should
  // not have to aim at a 22px handle to get back to the slide.
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onCollapse()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onCollapse])

  return (
    <div
      className="board-roll"
      data-testid="board-roll"
      data-dragging={dragging}
      role="separator"
      aria-orientation="horizontal"
      aria-label="拖动调整白板高度"
      aria-valuenow={height}
      aria-valuemin={Math.round((viewportHeight * BOARD_MIN_VH) / 100)}
      aria-valuemax={Math.round(Math.max(0, viewportHeight - BOARD_BOTTOM_GAP_PX))}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={finish}
      onPointerCancel={finish}
    >
      <button
        type="button"
        className="board-handle"
        data-testid="board-handle"
        aria-label="收起白板"
        // The press is handled by the bar's pointer events, so this must not also fire a
        // click: that would collapse on a drag that ended over the handle.
        onClick={(event) => event.preventDefault()}
      >
        <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true">
          <path
            d="M5 11l4-4 4 4"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </button>
    </div>
  )
}
