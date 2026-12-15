// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  BOARD_ANIMATION_MS,
  useBoardVisibility
} from '../../src/renderer/src/lib/board-visibility'

interface Api {
  boardOpen: boolean
  boardClosing: boolean
  openBoard: () => void
  closeBoard: () => void
  toggleBoard: () => void
}

describe('the whiteboard roll animation state', () => {
  let host: HTMLDivElement | null = null
  let root: ReturnType<typeof createRoot> | null = null
  let api: Api

  function mount(): void {
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    function Probe(): React.JSX.Element {
      api = useBoardVisibility()
      return createElement('div', null, api.boardOpen ? 'open' : api.boardClosing ? 'closing' : 'closed')
    }
    act(() => {
      root!.render(createElement(Probe))
    })
  }

  afterEach(() => {
    if (root) act(() => root!.unmount())
    root = null
    host?.remove()
    host = null
    vi.useRealTimers()
  })

  it('keeps the board mounted while the roll-up plays, then closes it', () => {
    vi.useFakeTimers()
    mount()
    act(() => api.openBoard())
    expect(host!.textContent).toBe('open')
    act(() => api.closeBoard())
    expect(api.boardClosing).toBe(true)
    expect(api.boardOpen).toBe(true)
    act(() => vi.advanceTimersByTime(BOARD_ANIMATION_MS - 1))
    expect(api.boardOpen).toBe(true)
    act(() => vi.advanceTimersByTime(1))
    expect(api.boardOpen).toBe(false)
    expect(api.boardClosing).toBe(false)
  })

  it('reverses a closing board when toggled again', () => {
    vi.useFakeTimers()
    mount()
    act(() => api.openBoard())
    act(() => api.closeBoard())
    expect(api.boardClosing).toBe(true)
    act(() => api.toggleBoard())
    expect(api.boardClosing).toBe(false)
    expect(api.boardOpen).toBe(true)
    act(() => vi.advanceTimersByTime(BOARD_ANIMATION_MS))
    expect(api.boardOpen).toBe(true)
  })

  it('toggles from closed to open immediately', () => {
    vi.useFakeTimers()
    mount()
    act(() => api.toggleBoard())
    expect(api.boardOpen).toBe(true)
    expect(api.boardClosing).toBe(false)
  })
})
