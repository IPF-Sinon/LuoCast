// @vitest-environment jsdom
import { act, createElement, useEffect, useRef } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ParsedPresentation } from '@extend-ai/react-pptx'
import { PptxSlideView } from '../../src/renderer/src/components/PptxSlideView'
import type { SlideModel } from '../../src/renderer/src/lib/pptx/types'
import { normaliseTransform } from '../../src/renderer/src/lib/element-transform'

/**
 * Dragging, resizing and turning shapes during a show.
 *
 * jsdom has no layout and no pointer capture of its own, so both are supplied here. The
 * point of these tests is the CONTRACT around a gesture: which pointer owns it, what a
 * cancellation means, what a page turn in the middle means, and that a drop never turns
 * into a navigation.
 */

const harness = vi.hoisted(() => ({
  /** Re-runs the library's render callback, as a repaint would. */
  redraw: null as null | (() => void),
  /** Recreates the slide nodes, as a real library repaint does. */
  replace: null as null | (() => void),
  /** Node ids the fake viewer paints, in order. */
  nodes: ['7'],
  box: { width: 100, height: 50 }
}))

vi.mock('@extend-ai/react-pptx', () => ({
  ReactPptxViewer: function Viewer(props: {
    slideIndex: number
    onSlideRendered: (index: number, element: HTMLElement) => void
  }) {
    const viewport = useRef<HTMLDivElement>(null)
    const rendered = useRef(props.onSlideRendered)
    rendered.current = props.onSlideRendered
    useEffect(() => {
      const target = viewport.current!
      const paint = (): void => {
        target.innerHTML = harness.nodes
          .map(
            (id) =>
              '<div data-rpv-node-id="' +
              id +
              '" style="position:absolute;left:10%;top:20%;width:100px;height:50px">Title</div>'
          )
          .join('')
        for (const node of Array.from(target.querySelectorAll<HTMLElement>('[data-rpv-node-id]'))) {
          Object.defineProperty(node, 'offsetWidth', { value: harness.box.width, configurable: true })
          Object.defineProperty(node, 'offsetHeight', { value: harness.box.height, configurable: true })
          Object.defineProperty(node, 'offsetLeft', { value: 0, configurable: true })
          Object.defineProperty(node, 'offsetTop', { value: 0, configurable: true })
        }
      }
      paint()
      harness.redraw = () => rendered.current(props.slideIndex, target)
      harness.replace = () => {
        paint()
        rendered.current(props.slideIndex, target)
      }
      rendered.current(props.slideIndex, target)
    }, [props.slideIndex])
    return createElement('div', { ref: viewport, 'data-testid': 'viewport', id: 'viewport' })
  }
}))

const presentation = {
  document: {
    size: { widthEmu: 1280 * (914400 / 96), heightEmu: 720 * (914400 / 96) },
    slides: [{ sourcePart: 'ppt/slides/slide1.xml', nodes: [] }]
  }
} as unknown as ParsedPresentation

const slide = (index: number): SlideModel => ({
  index,
  size: { width: 1280, height: 720 },
  elements: [],
  steps: [],
  triggers: {},
  hasComplexObjects: false
})

/** Give an element the geometry jsdom never computes. */
function stubRect(element: Element, left: number, top: number, width: number, height: number): void {
  element.getBoundingClientRect = () =>
    ({
      left,
      top,
      right: left + width,
      bottom: top + height,
      width,
      height,
      x: left,
      y: top,
      toJSON: () => ({})
    }) as DOMRect
}

const captured: number[] = []
const released: number[] = []

beforeEach(() => {
  // jsdom has no ResizeObserver and the view watches its box for refitting. A no-op is
  // enough: the geometry these tests care about is stubbed explicitly.
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    }
  )
  captured.length = 0
  released.length = 0
  harness.redraw = null
  harness.replace = null
  harness.nodes = ['7']
  // jsdom implements no pointer capture; these stand in and record the calls, because
  // taking the capture is the whole point of the fix.
  Object.defineProperty(Element.prototype, 'setPointerCapture', {
    configurable: true,
    writable: true,
    value: function (this: Element, id: number) {
      captured.push(id)
    }
  })
  Object.defineProperty(Element.prototype, 'releasePointerCapture', {
    configurable: true,
    writable: true,
    value: function (this: Element, id: number) {
      released.push(id)
    }
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

async function withRoot(
  test: (context: {
    container: HTMLDivElement
    root: ReturnType<typeof createRoot>
    stage: HTMLElement
    node: HTMLElement
  }) => Promise<void>,
  overrides: Record<string, unknown> = {}
): Promise<void> {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const container = document.createElement('div')
  const root = createRoot(container)
  document.body.append(container)
  try {
    await act(() =>
      root.render(
        createElement(PptxSlideView, {
          slide: slide(0),
          step: 0,
          presentation,
          sessionKey: 'tab-1:0',
          moveEnabled: true,
          allowElementTransform: false,
          ...overrides
        })
      )
    )
    const stage = container.querySelector<HTMLElement>('.pptx-stage')!
    stubRect(stage, 0, 0, 1280, 720)
    const viewport = container.querySelector<HTMLElement>('#viewport')!
    stubRect(viewport, 0, 0, 1280, 720)
    const node = container.querySelector<HTMLElement>('[data-rpv-node-id="7"]')!
    stubRect(node, 100, 50, 100, 50)
    await test({ container, root, stage, node })
  } finally {
    await act(() => root.unmount())
    container.remove()
  }
}

function pointer(
  target: Element,
  type: string,
  init: {
    pointerId?: number
    clientX?: number
    clientY?: number
    shiftKey?: boolean
    pointerType?: string
  } = {}
): void {
  target.dispatchEvent(
    new PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      pointerId: init.pointerId ?? 1,
      clientX: init.clientX ?? 0,
      clientY: init.clientY ?? 0,
      shiftKey: init.shiftKey ?? false,
      pointerType: init.pointerType ?? 'mouse',
      button: 0,
      buttons: type === 'pointerup' ? 0 : 1,
      isPrimary: true
    })
  )
}

/** Render the same view with different props, as the host would. */
async function rerender(
  root: ReturnType<typeof createRoot>,
  overrides: Record<string, unknown>
): Promise<void> {
  await act(() =>
    root.render(
      createElement(PptxSlideView, {
        slide: slide(0),
        step: 0,
        presentation,
        sessionKey: 'tab-1:0',
        moveEnabled: true,
        allowElementTransform: false,
        ...overrides
      })
    )
  )
}

describe('1. a gesture owns its pointer', () => {
  it('takes the pointer capture when a drag begins', async () => {
    await withRoot(async (_context) => {
      await act(async () => {
        pointer(document.querySelector('[data-rpv-node-id="7"]')!, 'pointerdown', { clientX: 10, clientY: 10 })
      })
      expect(captured).toEqual([1])
    })
  })

  it('ignores a second pointer while the first is dragging', async () => {
    const commit = vi.fn()
    await withRoot(async ({ root, node }) => {
      await rerender(root, { onTransformCommit: commit })
      const moved: string[] = []
      await act(async () => {
        pointer(node, 'pointerdown', { pointerId: 1, clientX: 100, clientY: 100 })
        pointer(node, 'pointermove', { pointerId: 1, clientX: 140, clientY: 100 })
        moved.push(node.dataset.luocastTransform ?? '')
        // A second finger lands elsewhere on the same slide mid-drag.
        pointer(node, 'pointerdown', { pointerId: 2, clientX: 300, clientY: 300 })
        pointer(node, 'pointermove', { pointerId: 2, clientX: 300, clientY: 400 })
      })
      // The first pointer's transform is untouched by the second one.
      expect(node.dataset.luocastTransform).toBe(moved[0])
      await act(async () => {
        pointer(node, 'pointermove', { pointerId: 1, clientX: 160, clientY: 100 })
        pointer(node, 'pointerup', { pointerId: 1, clientX: 160, clientY: 100 })
      })
      expect(commit).toHaveBeenCalledTimes(1)
      expect(commit.mock.calls[0][0]).toBe('7')
      expect(commit.mock.calls[0][2].x).toBe(60)
    })
  })

  it('releases the capture on the way out', async () => {
    await withRoot(async ({ node }) => {
      await act(async () => {
        pointer(node, 'pointerdown', { clientX: 10, clientY: 10 })
        pointer(node, 'pointermove', { clientX: 40, clientY: 10 })
        pointer(node, 'pointerup', { clientX: 40, clientY: 10 })
      })
      expect(released).toEqual([1])
    })
  })
})

describe('2. a cancelled pointer changes nothing', () => {
  it('puts the shape back and does not commit', async () => {
    const commit = vi.fn()
    await withRoot(async ({ root, node }) => {
      await rerender(root, { onTransformCommit: commit })
      await act(async () => {
        pointer(node, 'pointerdown', { clientX: 100, clientY: 100 })
        pointer(node, 'pointermove', { clientX: 250, clientY: 100 })
      })
      expect(node.dataset.luocastTransform).toBeDefined()
      await act(async () => {
        // The browser taking the pointer back: a palm, a scroll, an app switch.
        pointer(node, 'pointercancel', { clientX: 250, clientY: 100 })
      })
      expect(commit).not.toHaveBeenCalled()
      expect(node.dataset.luocastTransform).toBeUndefined()
      expect(node.style.left).toBe('10%')
      expect(node.style.top).toBe('20%')
    })
  })

  it('treats a lost capture as the same cancellation', async () => {
    const commit = vi.fn()
    await withRoot(async ({ root, node, stage }) => {
      await rerender(root, { onTransformCommit: commit })
      await act(async () => {
        pointer(node, 'pointerdown', { clientX: 100, clientY: 100 })
        pointer(node, 'pointermove', { clientX: 200, clientY: 100 })
        stage.dispatchEvent(new PointerEvent('lostpointercapture', { bubbles: true, pointerId: 1 }))
      })
      expect(commit).not.toHaveBeenCalled()
      expect(node.dataset.luocastTransform).toBeUndefined()
    })
  })
})

describe('3. a gesture belongs to its tab:page and its render', () => {
  it('drops a release that arrives after the page turned', async () => {
    const commit = vi.fn()
    await withRoot(async ({ root, node }) => {
      await rerender(root, { onTransformCommit: commit })
      await act(async () => {
        pointer(node, 'pointerdown', { clientX: 100, clientY: 100 })
        pointer(node, 'pointermove', { clientX: 150, clientY: 100 })
      })
      // The presenter turned the page before letting go.
      await rerender(root, { onTransformCommit: commit, sessionKey: 'tab-1:1' })
      await act(async () => {
        pointer(node, 'pointerup', { clientX: 150, clientY: 100 })
      })
      expect(commit).not.toHaveBeenCalled()
    })
  })

  it('drops a release when the shapes were replaced under the pointer', async () => {
    const commit = vi.fn()
    await withRoot(async ({ root, node }) => {
      await rerender(root, { onTransformCommit: commit })
      await act(async () => {
        pointer(node, 'pointerdown', { clientX: 100, clientY: 100 })
        pointer(node, 'pointermove', { clientX: 150, clientY: 100 })
      })
      // The library replaced the shapes, so the element the gesture started on is gone.
      // Detaching is the part that matters: an in-place re-render keeps the node alive and
      // must NOT cancel the drag — that was what made a mouse drag impossible.
      await act(async () => {
        node.remove()
      })
      await act(async () => {
        pointer(node, 'pointerup', { clientX: 150, clientY: 100 })
      })
      expect(commit).not.toHaveBeenCalled()
    })
  })

  it('survives an in-place re-render, which is what a mouse press causes', async () => {
    const commit = vi.fn()
    await withRoot(async ({ root, node }) => {
      await rerender(root, { onTransformCommit: commit })
      await act(async () => {
        pointer(node, 'pointerdown', { clientX: 100, clientY: 100 })
      })
      // Selecting the shape re-renders the component; the library reports another render
      // on the same element. The gesture must still finish and commit.
      await act(async () => {
        harness.redraw?.()
        pointer(node, 'pointermove', { clientX: 150, clientY: 100 })
        pointer(node, 'pointerup', { clientX: 150, clientY: 100 })
      })
      expect(commit).toHaveBeenCalledTimes(1)
    })
  })
})

describe('4. a drop does not become a click', () => {
  it('stops the click in the capture phase and cancels it', async () => {
    await withRoot(async ({ node }) => {
      let clicks = 0
      node.addEventListener('click', () => {
        clicks += 1
      })
      await act(async () => {
        pointer(node, 'pointerdown', { clientX: 100, clientY: 100 })
        pointer(node, 'pointermove', { clientX: 180, clientY: 100 })
        pointer(node, 'pointerup', { clientX: 180, clientY: 100 })
      })
      const event = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 })
      await act(async () => {
        node.dispatchEvent(event)
      })
      expect(clicks).toBe(0)
      expect(event.defaultPrevented).toBe(true)
    })
  })

  it('lets the next, deliberate click through', async () => {
    await withRoot(async ({ node }) => {
      let clicks = 0
      node.addEventListener('click', () => {
        clicks += 1
      })
      await act(async () => {
        pointer(node, 'pointerdown', { clientX: 100, clientY: 100 })
        pointer(node, 'pointermove', { clientX: 180, clientY: 100 })
        pointer(node, 'pointerup', { clientX: 180, clientY: 100 })
      })
      await act(async () => {
        node.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }))
      })
      await act(async () => {
        node.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }))
      })
      expect(clicks).toBe(1)
    })
  })
})

describe('5. the grips only appear when the setting allows them', () => {
  it('draws nothing by default', async () => {
    await withRoot(async ({ container, node }) => {
      await act(async () => {
        pointer(node, 'pointerdown', { clientX: 100, clientY: 100 })
        pointer(node, 'pointerup', { clientX: 100, clientY: 100 })
      })
      expect(container.querySelector('[data-testid="element-transform-overlay"]')).toBeNull()
    })
  })

  it('offers eight resize grips and one rotation grip once a shape is selected', async () => {
    await withRoot(async ({ container, root, node }) => {
      await rerender(root, { allowElementTransform: true })
      await act(async () => {
        pointer(node, 'pointerdown', { clientX: 100, clientY: 100 })
        pointer(node, 'pointerup', { clientX: 100, clientY: 100 })
      })
      const overlay = container.querySelector('[data-testid="element-transform-overlay"]')
      expect(overlay).not.toBeNull()
      const handles = Array.from(overlay!.querySelectorAll<HTMLElement>('[data-transform-handle]'))
      expect(handles.map((handle) => handle.dataset.transformHandle)).toEqual([
        'nw',
        'n',
        'ne',
        'e',
        'se',
        's',
        'sw',
        'w',
        'rotate'
      ])
      // The rotation grip floats above the shape, on a leader, not on the shape itself.
      const rotate = handles[8]
      expect(rotate.style.top).toBe(String(50 - 28) + 'px')
    })
  })
})

describe('6. resize and rotation gestures commit a transform', () => {
  it('scales a shape proportionally from a corner grip', async () => {
    const commit = vi.fn()
    await withRoot(async ({ container, root, node }) => {
      await rerender(root, { allowElementTransform: true, onTransformCommit: commit })
      await act(async () => {
        pointer(node, 'pointerdown', { clientX: 100, clientY: 100 })
        pointer(node, 'pointerup', { clientX: 100, clientY: 100 })
      })
      const grip = container.querySelector<HTMLElement>('[data-transform-handle="se"]')!
      await act(async () => {
        pointer(grip, 'pointerdown', { clientX: 200, clientY: 100 })
        pointer(grip, 'pointermove', { clientX: 250, clientY: 100 })
        pointer(grip, 'pointerup', { clientX: 250, clientY: 100 })
      })
      expect(commit).toHaveBeenCalledTimes(1)
      const after = commit.mock.calls[0][2]
      expect(after.scaleX).toBeCloseTo(1.5, 2)
      expect(after.scaleY).toBeCloseTo(1.5, 2)
    })
  })

  it('snaps a rotation to 15 degrees while shift is held', async () => {
    const commit = vi.fn()
    await withRoot(async ({ container, root, node }) => {
      await rerender(root, { allowElementTransform: true, onTransformCommit: commit })
      await act(async () => {
        pointer(node, 'pointerdown', { clientX: 100, clientY: 100 })
        pointer(node, 'pointerup', { clientX: 100, clientY: 100 })
      })
      const grip = container.querySelector<HTMLElement>('[data-transform-handle="rotate"]')!
      // The shape's centre is at (150, 75) in these stubbed coordinates. The pointer starts
      // due north of it and ends 28 degrees round, which snaps to two steps of 15.
      const radius = 75
      const sweep = (28 * Math.PI) / 180
      await act(async () => {
        pointer(grip, 'pointerdown', { clientX: 150, clientY: 0 })
        pointer(grip, 'pointermove', {
          clientX: 150 + Math.sin(sweep) * radius,
          clientY: 75 - Math.cos(sweep) * radius,
          shiftKey: true
        })
        pointer(grip, 'pointerup', { clientX: 150, clientY: 0 })
      })
      expect(commit).toHaveBeenCalledTimes(1)
      expect(commit.mock.calls[0][2].rotationDeg).toBe(30)
    })
  })
})

describe('7. replaying a page is idempotent', () => {
  it('writes the same transform on every render, never an accumulation', async () => {
    const transforms = { '7': normaliseTransform({ x: 40, y: 10, scaleX: 1.5, rotationDeg: 45 }) }
    await withRoot(async ({ root, node }) => {
      await rerender(root, { elementTransforms: transforms })
      const first = node.dataset.luocastTransform
      expect(first).toBe('40,10,1.5,1,45')
      expect(node.style.getPropertyValue('rotate')).toBe('45deg')
      expect(node.style.getPropertyValue('scale')).toBe('1.5 1')
      // The library repaints; the same map is re-applied.
      await act(async () => {
        harness.redraw?.()
      })
      await rerender(root, { elementTransforms: { '7': { ...transforms['7'] } } })
      expect(node.dataset.luocastTransform).toBe(first)
      expect(node.style.left).toBe('calc(10% + 40px)')
    })
  })

  it('puts a shape back when its transform is removed', async () => {
    await withRoot(async ({ root, node }) => {
      await rerender(root, { elementTransforms: { '7': normaliseTransform({ x: 40, scaleX: 2 }) } })
      expect(node.dataset.luocastTransform).toBeDefined()
      await rerender(root, { elementTransforms: {} })
      expect(node.dataset.luocastTransform).toBeUndefined()
      expect(node.style.getPropertyValue('scale')).toBe('')
      expect(node.style.left).toBe('10%')
    })
  })
})

describe('8. touch drag and pinch', () => {
  it('keeps single-finger touch dragging', async () => {
    const commit = vi.fn()
    await withRoot(async ({ node }) => {
      await act(async () => {
        pointer(node, 'pointerdown', { pointerId: 1, clientX: 100, clientY: 100, pointerType: 'touch' })
        pointer(node, 'pointermove', { pointerId: 1, clientX: 130, clientY: 100, pointerType: 'touch' })
        pointer(node, 'pointerup', { pointerId: 1, clientX: 130, clientY: 100, pointerType: 'touch' })
      })
      expect(commit).toHaveBeenCalledTimes(1)
      expect(commit.mock.calls[0][2].x).toBe(30)
    }, { onTransformCommit: commit })
  })
  it('pinches an element uniformly and commits once', async () => {
    const commit = vi.fn()
    await withRoot(async ({ node }) => {
      await act(async () => {
        pointer(node, 'pointerdown', { pointerId: 1, clientX: 100, clientY: 100, pointerType: 'touch' })
        pointer(node, 'pointerdown', { pointerId: 2, clientX: 140, clientY: 100, pointerType: 'touch' })
        pointer(node, 'pointermove', { pointerId: 1, clientX: 80, clientY: 100, pointerType: 'touch' })
        pointer(node, 'pointermove', { pointerId: 2, clientX: 160, clientY: 100, pointerType: 'touch' })
      })
      expect(node.dataset.luocastTransform).toBe('0,0,2,2,0')
      await act(async () => {
        pointer(node, 'pointerup', { pointerId: 1, clientX: 120, clientY: 100, pointerType: 'touch' })
        pointer(node, 'pointerup', { pointerId: 2, clientX: 160, clientY: 100, pointerType: 'touch' })
      })
      expect(commit).toHaveBeenCalledTimes(1)
      expect(commit.mock.calls[0][0]).toBe('7')
      expect(commit.mock.calls[0][2].scaleX).toBe(2)
      expect(captured).toEqual(expect.arrayContaining([1, 2]))
    }, { touchPinchEnabled: true, onTransformCommit: commit })
  })

  it('keeps a single-finger drag frame when the second finger joins', async () => {
    const commit = vi.fn()
    await withRoot(async ({ node }) => {
      await act(async () => {
        pointer(node, 'pointerdown', { pointerId: 1, clientX: 100, clientY: 100, pointerType: 'touch' })
        pointer(node, 'pointermove', { pointerId: 1, clientX: 120, clientY: 100, pointerType: 'touch' })
        pointer(node, 'pointerdown', { pointerId: 2, clientX: 140, clientY: 100, pointerType: 'touch' })
        pointer(node, 'pointermove', { pointerId: 1, clientX: 80, clientY: 100, pointerType: 'touch' })
        pointer(node, 'pointermove', { pointerId: 2, clientX: 160, clientY: 100, pointerType: 'touch' })
      })
      expect(node.dataset.luocastTransform).toBe('20,0,4,4,0')
      await act(async () => {
        pointer(node, 'pointerup', { pointerId: 1, clientX: 80, clientY: 100, pointerType: 'touch' })
        pointer(node, 'pointerup', { pointerId: 2, clientX: 160, clientY: 100, pointerType: 'touch' })
      })
      expect(commit.mock.calls[0][2].x).toBe(20)
      expect(commit.mock.calls[0][2].scaleX).toBe(4)
    }, { touchPinchEnabled: true, onTransformCommit: commit })
  })

  it('keeps a live pinch frame when the library replaces the nodes', async () => {
    const commit = vi.fn()
    await withRoot(async ({ root }) => {
      await rerender(root, { touchPinchEnabled: true, onTransformCommit: commit })
      const first = document.querySelector<HTMLElement>('[data-rpv-node-id="7"]')!
      await act(async () => {
        pointer(first, 'pointerdown', { pointerId: 1, clientX: 100, clientY: 100, pointerType: 'touch' })
        pointer(first, 'pointerdown', { pointerId: 2, clientX: 140, clientY: 100, pointerType: 'touch' })
        pointer(first, 'pointermove', { pointerId: 1, clientX: 80, clientY: 100, pointerType: 'touch' })
        pointer(first, 'pointermove', { pointerId: 2, clientX: 160, clientY: 100, pointerType: 'touch' })
      })
      expect(first.dataset.luocastTransform).toBe('0,0,2,2,0')
      // The library recreates the shape under the presenter's fingers mid-gesture.
      await act(async () => {
        harness.replace?.()
      })
      const fresh = document.querySelector<HTMLElement>('[data-rpv-node-id="7"]')!
      expect(fresh).not.toBe(first)
      expect(fresh.dataset.luocastTransform).toBe('0,0,2,2,0')
      // The next move must continue on the replacement node, not cancel on the old one.
      await act(async () => {
        pointer(fresh, 'pointermove', { pointerId: 1, clientX: 70, clientY: 100, pointerType: 'touch' })
        pointer(fresh, 'pointermove', { pointerId: 2, clientX: 170, clientY: 100, pointerType: 'touch' })
      })
      expect(fresh.dataset.luocastTransform).toBe('0,0,2.5,2.5,0')
      await act(async () => {
        pointer(fresh, 'pointerup', { pointerId: 1, clientX: 130, clientY: 100, pointerType: 'touch' })
        pointer(fresh, 'pointerup', { pointerId: 2, clientX: 170, clientY: 100, pointerType: 'touch' })
      })
      expect(commit).toHaveBeenCalledTimes(1)
      expect(commit.mock.calls[0][2].scaleX).toBe(2.5)
    }, { touchPinchEnabled: true, onTransformCommit: commit })
  })

  it('drops an in-flight gesture when the next page reuses the node id', async () => {
    const commit = vi.fn()
    await withRoot(async ({ root }) => {
      await rerender(root, { touchPinchEnabled: true, onTransformCommit: commit })
      const first = document.querySelector<HTMLElement>('[data-rpv-node-id="7"]')!
      await act(async () => {
        pointer(first, 'pointerdown', { pointerId: 1, clientX: 100, clientY: 100, pointerType: 'touch' })
        pointer(first, 'pointerdown', { pointerId: 2, clientX: 140, clientY: 100, pointerType: 'touch' })
        pointer(first, 'pointermove', { pointerId: 1, clientX: 80, clientY: 100, pointerType: 'touch' })
        pointer(first, 'pointermove', { pointerId: 2, clientX: 160, clientY: 100, pointerType: 'touch' })
      })
      expect(first.dataset.luocastTransform).toBe('0,0,2,2,0')
      await rerender(root, {
        slide: slide(1),
        sessionKey: 'tab-1:1',
        touchPinchEnabled: true,
        onTransformCommit: commit
      })
      const next = document.querySelector<HTMLElement>('[data-rpv-node-id="7"]')!
      expect(next).not.toBe(first)
      expect(next.dataset.luocastTransform).toBeUndefined()
      expect(next.style.left).toBe('10%')
      await act(async () => {
        pointer(next, 'pointermove', { pointerId: 1, clientX: 130, clientY: 100, pointerType: 'touch' })
        pointer(next, 'pointerup', { pointerId: 1, clientX: 130, clientY: 100, pointerType: 'touch' })
        pointer(next, 'pointerup', { pointerId: 2, clientX: 160, clientY: 100, pointerType: 'touch' })
      })
      expect(next.dataset.luocastTransform).toBeUndefined()
      expect(commit).not.toHaveBeenCalled()
    }, { touchPinchEnabled: true, onTransformCommit: commit })
  })

  it('still lets a mouse drag a shape with pinch enabled', async () => {
    const commit = vi.fn()
    await withRoot(async ({ node }) => {
      await act(async () => {
        pointer(node, 'pointerdown', { pointerId: 1, clientX: 100, clientY: 100 })
        pointer(node, 'pointermove', { pointerId: 1, clientX: 130, clientY: 100 })
        pointer(node, 'pointerup', { pointerId: 1, clientX: 130, clientY: 100 })
      })
      expect(commit).toHaveBeenCalledTimes(1)
      expect(commit.mock.calls[0][2].x).toBe(30)
    }, { touchPinchEnabled: true, onTransformCommit: commit })
  })

  it('restores single-finger touch dragging when pinch is off', async () => {
    const commit = vi.fn()
    await withRoot(async ({ node }) => {
      await act(async () => {
        pointer(node, 'pointerdown', { pointerId: 1, clientX: 100, clientY: 100, pointerType: 'touch' })
        pointer(node, 'pointermove', { pointerId: 1, clientX: 130, clientY: 100, pointerType: 'touch' })
        pointer(node, 'pointerup', { pointerId: 1, clientX: 130, clientY: 100, pointerType: 'touch' })
      })
      expect(commit).toHaveBeenCalledTimes(1)
      expect(commit.mock.calls[0][2].x).toBe(30)
    }, { touchPinchEnabled: false, onTransformCommit: commit })
  })
})
