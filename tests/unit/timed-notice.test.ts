// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useTimedNotice } from '../../src/renderer/src/lib/timed-notice'

interface Api {
  notice: string | null
  showNotice: (text: string | null, holdMs?: number) => void
  dismissNotice: () => void
}

describe('a notice that can clear itself', () => {
  let host: HTMLDivElement | null = null
  let root: ReturnType<typeof createRoot> | null = null
  let api: Api

  function mount(): void {
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    function Probe(): React.JSX.Element {
      api = useTimedNotice()
      return createElement('div', null, api.notice ?? '')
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

  it('clears a success notice after its hold', () => {
    vi.useFakeTimers()
    mount()
    act(() => api.showNotice('本页已保存', 3000))
    expect(host!.textContent).toBe('本页已保存')
    act(() => vi.advanceTimersByTime(2999))
    expect(host!.textContent).toBe('本页已保存')
    act(() => vi.advanceTimersByTime(1))
    expect(host!.textContent).toBe('')
  })

  it('keeps a message shown without a hold until dismissed', () => {
    vi.useFakeTimers()
    mount()
    act(() => api.showNotice('无法启动 WPS'))
    act(() => vi.advanceTimersByTime(60000))
    expect(host!.textContent).toBe('无法启动 WPS')
    act(() => api.dismissNotice())
    expect(host!.textContent).toBe('')
  })

  it('restarts the clock when a second save replaces the first', () => {
    vi.useFakeTimers()
    mount()
    act(() => api.showNotice('第一次', 3000))
    act(() => vi.advanceTimersByTime(2000))
    act(() => api.showNotice('第二次', 3000))
    act(() => vi.advanceTimersByTime(2999))
    expect(host!.textContent).toBe('第二次')
    act(() => vi.advanceTimersByTime(1))
    expect(host!.textContent).toBe('')
  })

  it('drops the timer when the component unmounts', () => {
    vi.useFakeTimers()
    mount()
    act(() => api.showNotice('本页已保存', 3000))
    act(() => root!.unmount())
    root = null
    // No pending timer should remain that would call setState after unmount.
    expect(vi.getTimerCount()).toBe(0)
  })
})
