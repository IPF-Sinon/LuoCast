// @vitest-environment jsdom
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { BoardRoll } from '../../src/renderer/src/components/BoardRoll'

/**
 * The roll bar's two gestures: drag to resize, tap the handle to roll up.
 *
 * They share one element, so telling them apart is the whole difficulty — and the tap is
 * the one that broke. The bar captures the pointer on press, and capture retargets every
 * later pointer event to the capturing element. The handle therefore stops appearing in
 * event.target, and a handler that asks "did this land on the handle?" answers no for the
 * release even though the press did land on it. The press is where the answer lives.
 *
 * jsdom implements neither pointer capture nor pointer events, so both are stubbed here.
 * The stubs are deliberately faithful to the one behaviour under test: capture redirects
 * the target of later events, which is what made this bug invisible in a manual test on a
 * mouse that happened to report the handle.
 */
beforeAll(() => {
  const proto = window.Element.prototype as unknown as Record<string, unknown>
  if (typeof proto.setPointerCapture !== 'function') {
    proto.setPointerCapture = function (): void {}
  }
  if (typeof proto.releasePointerCapture !== 'function') {
    proto.releasePointerCapture = function (): void {}
  }
  if (typeof proto.hasPointerCapture !== 'function') {
    proto.hasPointerCapture = function (): boolean {
      return false
    }
  }
})

interface Mounted {
  bar: HTMLElement
  handle: HTMLElement
  unmount: () => void
}

function mount(props: Record<string, unknown> = {}): Mounted {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  act(() => {
    root.render(
      createElement(BoardRoll, {
        height: 600,
        viewportHeight: 900,
        onResize: () => {},
        onCollapse: () => {},
        ...props
      })
    )
  })
  return {
    bar: container.querySelector('[data-testid="board-roll"]') as HTMLElement,
    handle: container.querySelector('[data-testid="board-handle"]') as HTMLElement,
    unmount: () => {
      act(() => root.unmount())
      container.remove()
    }
  }
}

/**
 * Dispatch a pointer event from a chosen element.
 *
 * The target is the element the event is dispatched on, which is how capture is simulated:
 * a press on the handle goes to the handle, and the release goes to the bar.
 */
function fire(target: HTMLElement, type: string, clientY: number): void {
  act(() => {
    target.dispatchEvent(
      new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, clientY })
    )
  })
}

describe('tapping the handle', () => {
  it('collapses the board', () => {
    const onCollapse = vi.fn()
    const { bar, handle, unmount } = mount({ onCollapse })
    fire(handle, 'pointerdown', 500)
    fire(bar, 'pointerup', 500)
    expect(onCollapse).toHaveBeenCalledTimes(1)
    unmount()
  })

  it('collapses even though capture retargeted the release to the bar', () => {
    // This is the shape of the original bug: the press starts on the handle, capture then
    // sends the release to the bar, and only the press still knows where it began.
    const onCollapse = vi.fn()
    const { bar, handle, unmount } = mount({ onCollapse })
    fire(handle, 'pointerdown', 500)
    fire(bar, 'pointerup', 500)
    expect(onCollapse).toHaveBeenCalledTimes(1)
    unmount()
  })

  it('does not collapse when the press was on the bar', () => {
    const onCollapse = vi.fn()
    const { bar, unmount } = mount({ onCollapse })
    fire(bar, 'pointerdown', 500)
    fire(bar, 'pointerup', 500)
    expect(onCollapse).not.toHaveBeenCalled()
    unmount()
  })
})

describe('dragging the bar', () => {
  it('resizes instead of collapsing', () => {
    const onCollapse = vi.fn()
    const onResize = vi.fn()
    const { bar, handle, unmount } = mount({ onCollapse, onResize })
    fire(handle, 'pointerdown', 500)
    fire(bar, 'pointermove', 560)
    fire(bar, 'pointerup', 560)
    expect(onCollapse).not.toHaveBeenCalled()
    expect(onResize).toHaveBeenCalled()
    unmount()
  })

  it('ignores a wobble smaller than the slop', () => {
    // A finger is never quite still. Without the slop every tap would also nudge the height.
    const onCollapse = vi.fn()
    const onResize = vi.fn()
    const { bar, handle, unmount } = mount({ onCollapse, onResize })
    fire(handle, 'pointerdown', 500)
    fire(bar, 'pointermove', 502)
    fire(bar, 'pointerup', 502)
    expect(onResize).not.toHaveBeenCalled()
    expect(onCollapse).toHaveBeenCalledTimes(1)
    unmount()
  })
})

describe('escape', () => {
  it('collapses the board', () => {
    const onCollapse = vi.fn()
    const { unmount } = mount({ onCollapse })
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    })
    expect(onCollapse).toHaveBeenCalledTimes(1)
    unmount()
  })
})
