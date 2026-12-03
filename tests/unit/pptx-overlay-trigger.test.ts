// @vitest-environment jsdom
import { act, createElement, useEffect, useRef } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it, vi } from 'vitest'
import type { ParsedPresentation } from '@extend-ai/react-pptx'
import { PptxSlideView } from '../../src/renderer/src/components/PptxSlideView'
import { PptxTransition } from '../../src/renderer/src/components/PptxTransition'
import type { SlideModel } from '../../src/renderer/src/lib/pptx/types'

const { buildAdapter, drawSlide } = vi.hoisted(() => ({
  buildAdapter: vi.fn(),
  drawSlide: vi.fn()
}))

vi.mock('@extend-ai/react-pptx', () => ({
  ReactPptxViewer: function Viewer({ fonts, slideIndex, onSlideRendered, onSlideChange, source }: {
    fonts: unknown
    slideIndex: number
    onSlideChange: (index: number) => void
    onSlideRendered: (index: number, element: HTMLElement) => void
    source: ParsedPresentation
  }) {
    const viewport = useRef<HTMLDivElement>(null)
    const rendered = useRef(onSlideRendered)
    const changed = useRef(onSlideChange)
    useEffect(() => {
      rendered.current = onSlideRendered
      changed.current = onSlideChange
    }, [onSlideRendered, onSlideChange])
    // In 0.6.2, a new fonts reference rebuilds the adapter and paints again.
    useEffect(() => {
      buildAdapter(source)
    }, [fonts, source])
    useEffect(() => {
      drawSlide(slideIndex)
      const target = viewport.current!
      target.innerHTML = '<div data-rpv-node-id="2"><span style="font-size: 20pt; vertical-align: super">15</span></div>' +
        '<div data-rpv-node-id="3">Answer</div>'
      // Bound the old feedback loop so a regression fails an assertion instead of hanging.
      if (drawSlide.mock.calls.length < 5) rendered.current(slideIndex, target)
      changed.current(slideIndex)
      const link = document.createElement('div')
      link.setAttribute('role', 'link')
      link.textContent = 'Back'
      link.onclick = (event) => {
        event.preventDefault()
        changed.current(2)
      }
      target.append(link)
    }, [fonts, slideIndex, source])
    return createElement('div', { ref: viewport })
  }
}))

const presentation = {} as ParsedPresentation
const makeSlide = (index: number): SlideModel => ({
  index,
  size: { width: 1280, height: 720 },
  elements: [],
  steps: [],
  triggers: {},
  hasComplexObjects: false
})

async function withRoot(test: (container: HTMLDivElement, root: ReturnType<typeof createRoot>) => Promise<void>) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  buildAdapter.mockClear()
  drawSlide.mockClear()
  const container = document.createElement('div')
  const root = createRoot(container)
  try {
    await test(container, root)
  } finally {
    await act(() => root.unmount())
    vi.unstubAllGlobals()
  }
}

describe('PPTX viewer integration', () => {
  it('updates the overlay on opening and changing slides without rebuilding the adapter', async () => {
    await withRoot(async (container, root) => {
      const onNavigateSlide = vi.fn()
      async function render(index: number) {
        await act(() => root.render(createElement(PptxSlideView, {
          slide: makeSlide(index), presentation, step: 0, onNavigateSlide
        })))
      }

      await render(0)
      expect(container.querySelector('span')?.style.fontSize).toBe('13.6pt')
      await render(56)
      expect(container.querySelector('span')?.style.fontSize).toBe('13.6pt')
      expect(onNavigateSlide).not.toHaveBeenCalled()
      container.querySelector<HTMLElement>('[role="link"]')?.click()
      expect(onNavigateSlide).toHaveBeenCalledExactlyOnceWith(2)
      expect(drawSlide.mock.calls).toEqual([[0], [56]])
      expect(buildAdapter).toHaveBeenCalledTimes(1)
    })
  })

  it('renders the active fullscreen slide and only hides shapes waiting for an entrance', async () => {
    await withRoot(async (container, root) => {
      const timing = [{
        steps: [{ index: 1, effects: [{ targetId: '3', kind: 'enter' as const, preset: 'fade' as const, delay: 0, duration: 300 }] }],
        triggers: {}
      }]
      const slide = makeSlide(0)
      async function render(step: number) {
        await act(() => root.render(createElement(PptxTransition, {
          slide, presentation, timing, step, transition: undefined, enabled: true, slideKey: '0'
        })))
      }

      await render(0)
      const incoming = container.querySelector('[data-testid="transition-in"]')
      const title = incoming?.querySelector<HTMLElement>('[data-rpv-node-id="2"]')
      const answer = incoming?.querySelector<HTMLElement>('[data-rpv-node-id="3"]')
      expect(title?.textContent).toBe('15')
      expect(title?.style.visibility).toBe('')
      expect(answer?.style.visibility).toBe('hidden')
      await render(1)
      expect(title?.style.visibility).toBe('')
      expect(answer?.style.visibility).toBe('')
      expect(answer?.style.animationName).toBe('pptx-fade')
      expect(buildAdapter).toHaveBeenCalledExactlyOnceWith(presentation)
    })
  })
})
