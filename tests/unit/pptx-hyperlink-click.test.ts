// @vitest-environment jsdom
import { createElement } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { PptxElement } from '../../src/renderer/src/components/PptxElement'
import type { ShapeElement, SlideElement } from '../../src/renderer/src/lib/pptx/types'

/**
 * Clicking a linked shape: the "back" arrow and the numbered tabs.
 *
 * Two behaviours here are the whole point and both are easy to get wrong:
 *
 * A link must not fire while an ink tool is active. The presenter is drawing; a stroke
 * that begins on a button would otherwise jump the page instead of laying down ink.
 *
 * A link must not let its click through to the stage. The stage advances the slide on
 * click, so a link that did not stop the event would both navigate and turn the page,
 * landing one page past wherever the link pointed.
 */
function shape(overrides: Partial<ShapeElement> = {}): ShapeElement {
  return {
    type: 'shape',
    id: 's1',
    name: 'button',
    rect: { x: 0, y: 0, width: 100, height: 40 },
    geometry: { kind: 'rect' },
    fill: { kind: 'solid', color: '#cccccc' },
    ...overrides
  }
}

/** Mount one element into a detached container and return the node plus a cleanup. */
function mount(
  element: SlideElement,
  props: Record<string, unknown> = {}
): { node: HTMLElement; unmount: () => void } {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  act(() => {
    root.render(createElement(PptxElement, { element, visible: true, showAll: true, ...props }))
  })
  return {
    node: container.firstElementChild as HTMLElement,
    unmount: () => {
      act(() => root.unmount())
      container.remove()
    }
  }
}

/** A click event that records whether it was stopped. */
function clickEvent(): MouseEvent & { stopped: boolean } {
  const event = new MouseEvent('click', { bubbles: true, cancelable: true })
  const original = event.stopPropagation.bind(event)
  const tracker = event as MouseEvent & { stopped: boolean }
  tracker.stopped = false
  event.stopPropagation = () => {
    tracker.stopped = true
    original()
  }
  return tracker
}

describe('a click on a linked shape', () => {
  it('navigates to the slide the link names', () => {
    const onNavigateSlide = vi.fn()
    const { node, unmount } = mount(shape({ hyperlink: { slideIndex: 3 } }), { onNavigateSlide })
    act(() => {
      node.dispatchEvent(clickEvent())
    })
    expect(onNavigateSlide).toHaveBeenCalledWith(3)
    unmount()
  })

  it('follows a built-in action', () => {
    const onNavigateAction = vi.fn()
    const { node, unmount } = mount(shape({ hyperlink: { action: 'next' } }), {
      onNavigateAction
    })
    act(() => {
      node.dispatchEvent(clickEvent())
    })
    expect(onNavigateAction).toHaveBeenCalledWith('next')
    unmount()
  })

  it('opens an external address', () => {
    const onOpenUrl = vi.fn()
    const { node, unmount } = mount(shape({ hyperlink: { url: 'https://example.com/a' } }), {
      onOpenUrl
    })
    act(() => {
      node.dispatchEvent(clickEvent())
    })
    expect(onOpenUrl).toHaveBeenCalledWith('https://example.com/a')
    unmount()
  })

  it('stops the click reaching the stage', () => {
    // Without this the stage advances too, and the presenter lands one page past the link.
    const onNavigateSlide = vi.fn()
    const { node, unmount } = mount(shape({ hyperlink: { slideIndex: 1 } }), {
      onNavigateSlide
    })
    const event = clickEvent()
    act(() => {
      node.dispatchEvent(event)
    })
    expect(event.stopped).toBe(true)
    unmount()
  })
})

describe('while an ink tool is active', () => {
  it('does not navigate', () => {
    // A stroke that starts on a button must be a stroke.
    const onNavigateSlide = vi.fn()
    const { node, unmount } = mount(shape({ hyperlink: { slideIndex: 2 } }), {
      onNavigateSlide,
      inkActive: true
    })
    act(() => {
      node.dispatchEvent(clickEvent())
    })
    expect(onNavigateSlide).not.toHaveBeenCalled()
    unmount()
  })

  it('is not clickable at all, so the event passes through to the canvas', () => {
    // Not merely "the handler ignores it": no handler, no stopPropagation, so the pointer
    // event reaches the ink layer underneath exactly as if the link were not there.
    const { node, unmount } = mount(shape({ hyperlink: { slideIndex: 2 } }), {
      onNavigateSlide: vi.fn(),
      inkActive: true
    })
    const event = clickEvent()
    act(() => {
      node.dispatchEvent(event)
    })
    expect(event.stopped).toBe(false)
    unmount()
  })

  it('shows no pointer cursor', () => {
    const { node, unmount } = mount(shape({ hyperlink: { slideIndex: 2 } }), {
      onNavigateSlide: vi.fn(),
      inkActive: true
    })
    expect(node.style.cursor).not.toBe('pointer')
    unmount()
  })
})

describe('an element with nothing to do', () => {
  it('does not navigate when it has no hyperlink', () => {
    const onNavigateSlide = vi.fn()
    const { node, unmount } = mount(shape(), { onNavigateSlide })
    act(() => {
      node.dispatchEvent(clickEvent())
    })
    expect(onNavigateSlide).not.toHaveBeenCalled()
    unmount()
  })

  it('shows no pointer cursor', () => {
    const { node, unmount } = mount(shape(), { onNavigateSlide: vi.fn() })
    expect(node.style.cursor).not.toBe('pointer')
    unmount()
  })

  it('does not look clickable where navigation is not offered', () => {
    // A thumbnail has no onNavigateSlide. The link cannot act there, so it must not
    // advertise itself: a pointer cursor over an inert shape is a broken promise.
    const { node, unmount } = mount(shape({ hyperlink: { slideIndex: 2 } }))
    expect(node.style.cursor).not.toBe('pointer')
    unmount()
  })
})

describe('the pointer cursor', () => {
  it('appears on a linked shape in presentation mode', () => {
    const { node, unmount } = mount(shape({ hyperlink: { slideIndex: 1 } }), {
      onNavigateSlide: vi.fn()
    })
    expect(node.style.cursor).toBe('pointer')
    unmount()
  })
})

describe('a group', () => {
  it('passes the navigation handlers down to its children', () => {
    // The back button on some masters is grouped with its artwork, so a link on a child
    // has to work even though the click lands inside a group.
    const onNavigateSlide = vi.fn()
    const group: SlideElement = {
      type: 'group',
      id: 'g1',
      rect: { x: 0, y: 0, width: 200, height: 100 },
      children: [shape({ hyperlink: { slideIndex: 4 } })]
    }
    const { node, unmount } = mount(group, { onNavigateSlide })
    const child = node.querySelector('[data-shape-id="s1"]') as HTMLElement
    act(() => {
      child.dispatchEvent(clickEvent())
    })
    expect(onNavigateSlide).toHaveBeenCalledWith(4)
    unmount()
  })
})
