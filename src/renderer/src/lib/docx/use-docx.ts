/**
 * Subscribe a component to a prepared document.
 *
 * Preparing and pagination are memoised per deck, so several components asking for
 * the same document share one parse and one engine session; this hook only adds the
 * React state that makes a component re-render when the work finishes, or when the
 * live viewer corrects the page count after its final measurement.
 */

import { useEffect, useState } from 'react'
import { platform } from '../../platform/api'
import {
  isFullDocxRequested,
  pendingFullDocx,
  preparedDocx,
  prepareDocx,
  subscribeDocx,
  type PreparedDocx
} from './registry'

/**
 * The prepared document for a deck, or null while it is still being prepared.
 *
 * The enabled flag exists so a caller can hold the hook unconditionally, as hooks
 * require, without preparing a document for a deck that is not one.
 */
export function useDocx(deckId: string, enabled: boolean): PreparedDocx | null {
  const [prepared, setPrepared] = useState<PreparedDocx | null>(() =>
    enabled && deckId ? preparedDocx(deckId) : null
  )

  useEffect(() => {
    if (!enabled || !deckId) {
      setPrepared(null)
      return
    }
    const already = preparedDocx(deckId)
    if (already) setPrepared(already)

    let cancelled = false
    const unsubscribe = subscribeDocx(deckId, () => {
      if (!cancelled) setPrepared(preparedDocx(deckId))
    })
    if (!already || already.preview) {
      void prepareDocx(deckId, platform()).then((value) => {
        if (!cancelled) setPrepared(value)
      })
    }
    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [deckId, enabled])

  return prepared
}

/**
 * State of the complete document while the first-pages preview is on screen.
 *
 * The complete document is parsed in the background but deliberately not swapped
 * in until the reader reaches the end of the preview or asks for it: replacing the
 * viewer with every page is a long main-thread pagination pass.
 */
export function useDocxFullState(
  deckId: string,
  enabled: boolean
): { pending: PreparedDocx | null; requested: boolean } {
  const [state, setState] = useState<{ pending: PreparedDocx | null; requested: boolean }>(() => ({
    pending: enabled && deckId ? pendingFullDocx(deckId) : null,
    requested: enabled && deckId ? isFullDocxRequested(deckId) : false
  }))

  useEffect(() => {
    if (!enabled || !deckId) {
      setState({ pending: null, requested: false })
      return
    }
    const read = (): void => {
      setState({
        pending: pendingFullDocx(deckId),
        requested: isFullDocxRequested(deckId)
      })
    }
    read()
    return subscribeDocx(deckId, read)
  }, [deckId, enabled])

  return state
}
