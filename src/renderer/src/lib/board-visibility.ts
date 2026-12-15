import { useCallback, useEffect, useRef, useState } from 'react'

/** Matches .whiteboard's clip-path transition in reader.css (the roll is a reveal, not a resize). */
export const BOARD_ANIMATION_MS = 220

export interface BoardVisibility {
  boardOpen: boolean
  boardClosing: boolean
  openBoard: () => void
  closeBoard: () => void
  toggleBoard: () => void
}

/**
 * Open/close state for the whiteboard's roll animation.
 *
 * Closing used to set the open flag false at once, unmounting the blind before its
 * height transition (already in the stylesheet) could run. Instead the board stays
 * mounted with closing true for the length of the roll-up, then is unmounted. Opening
 * again during the animation reverses it.
 */
export function useBoardVisibility(): BoardVisibility {
  const [boardOpen, setBoardOpen] = useState(false)
  const [boardClosing, setBoardClosing] = useState(false)
  const timer = useRef<number | null>(null)

  const clearTimer = useCallback((): void => {
    if (timer.current !== null) {
      window.clearTimeout(timer.current)
      timer.current = null
    }
  }, [])

  useEffect(() => clearTimer, [clearTimer])

  const openBoard = useCallback((): void => {
    clearTimer()
    setBoardClosing(false)
    setBoardOpen(true)
  }, [clearTimer])

  const closeBoard = useCallback((): void => {
    if (timer.current !== null) return
    setBoardClosing(true)
    timer.current = window.setTimeout(() => {
      timer.current = null
      setBoardClosing(false)
      setBoardOpen(false)
    }, BOARD_ANIMATION_MS)
  }, [])

  const toggleBoard = useCallback((): void => {
    if (boardOpen && !boardClosing) closeBoard()
    else if (boardClosing) {
      clearTimer()
      setBoardClosing(false)
    } else openBoard()
  }, [boardOpen, boardClosing, closeBoard, openBoard, clearTimer])

  return { boardOpen, boardClosing, openBoard, closeBoard, toggleBoard }
}
