import { useCallback, useEffect, useRef, useState } from 'react'

/**
 * A short message that can clear itself.
 *
 * A saved page's notice used to stay until the user found its ×, sitting over the page
 * forever. Success messages now fade after a few seconds; anything the user must read or
 * act on (an error, the portable-data notice) is shown without a timer and stays. A new
 * message replaces the old one and restarts the clock; unmounting drops the timer.
 */
export function useTimedNotice(): {
  notice: string | null
  showNotice: (text: string | null, holdMs?: number) => void
  dismissNotice: () => void
} {
  const [notice, setNotice] = useState<string | null>(null)
  const timer = useRef<number | null>(null)

  const clear = useCallback((): void => {
    if (timer.current !== null) {
      window.clearTimeout(timer.current)
      timer.current = null
    }
  }, [])

  const showNotice = useCallback(
    (text: string | null, holdMs = 0): void => {
      clear()
      setNotice(text)
      if (text && holdMs > 0) {
        timer.current = window.setTimeout(() => {
          timer.current = null
          setNotice(null)
        }, holdMs)
      }
    },
    [clear]
  )

  const dismissNotice = useCallback((): void => {
    clear()
    setNotice(null)
  }, [clear])

  useEffect(() => clear, [clear])

  return { notice, showNotice, dismissNotice }
}
