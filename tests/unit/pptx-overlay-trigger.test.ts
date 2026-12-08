// @vitest-environment jsdom
import { act, createElement, useEffect, useRef } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it, vi } from 'vitest'
import type { ParsedPresentation } from '@extend-ai/react-pptx'
import { PptxSlideView } from '../../src/renderer/src/components/PptxSlideView'
import { PptxTransition } from '../../src/renderer/src/components/PptxTransition'
import type { SlideModel } from '../../src/renderer/src/lib/pptx/types'
import { readSource } from '../helpers/source'

const { buildAdapter, drawSlide, viewerNodes, vendorNavigations } = vi.hoisted(() => ({
  buildAdapter: vi.fn(),
  drawSlide: vi.fn(),
  /**
   * Extra nodes the fake viewer draws, as {id} pairs.
   *
   * Null means "the default markup", so the older tests keep the DOM they assert on.
   * When set, each entry becomes a shape carrying data-rpv-node-id and, like the real
   * library, its own click listener that calls preventDefault() and navigates itself.
   */
  viewerNodes: { current: null as null | string[] },
  vendorNavigations: { current: 0 }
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
      target.innerHTML = viewerNodes.current
        ? viewerNodes.current.map((id) => '<div data-rpv-node-id="' + id + '">link</div>').join('')
        : '<div data-rpv-node-id="2"><span style="font-size: 20pt; vertical-align: super">15</span></div>' +
          '<div data-rpv-node-id="3">Answer</div>'
      // The real viewer binds its own listener on a linked shape and cancels the event
      // there, which is why the host has to route the click in the capture phase.
      for (const shape of Array.from(target.querySelectorAll<HTMLElement>('[data-rpv-node-id]'))) {
        shape.addEventListener('click', (event) => {
          event.preventDefault()
          vendorNavigations.current += 1
        })
      }
      // Bound the old feedback loop so a regression fails an assertion instead of hanging.
      if (drawSlide.mock.calls.length < 5) rendered.current(slideIndex, target)
      changed.current(slideIndex)
      if (viewerNodes.current) return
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

/** A parsed presentation whose slide 0 carries the four kinds of link a deck uses. */
function linkedPresentation(): ParsedPresentation {
  return {
    document: {
      slides: [
        {
          sourcePart: 'ppt/slides/slide1.xml',
          nodes: [
            {
              id: '3',
              clickAction: {
                external: false,
                target: 'ppt/slides/slide52.xml',
                action: 'ppaction://hlinksldjump'
              }
            },
            {
              id: '4',
              clickAction: {
                external: false,
                target: 'ppt/slides/slide54.xml',
                action: 'ppaction://hlinksldjump'
              }
            },
            {
              id: '9',
              clickAction: { external: true, target: 'https://example.com/lesson' },
              hyperlink: 'https://example.com/lesson'
            },
            {
              id: '10',
              clickAction: { action: 'ppaction://hlinkshowjump?jump=nextslide' }
            }
          ]
        },
        { sourcePart: 'ppt/slides/slide52.xml', nodes: [] },
        { sourcePart: 'ppt/slides/slide54.xml', nodes: [] }
      ]
    }
  } as unknown as ParsedPresentation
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
      // 0.6.5 scales a superscript at the source (two thirds of the run size), so the host
      // overlay must leave the run's size alone. It used to shrink 20pt to 13.6pt here,
      // which after the upgrade would halve the same script twice.
      expect(container.querySelector('span')?.style.fontSize).toBe('20pt')
      await render(56)
      expect(container.querySelector('span')?.style.fontSize).toBe('20pt')
      expect(onNavigateSlide).not.toHaveBeenCalled()
      container.querySelector<HTMLElement>('[role="link"]')?.click()
      expect(onNavigateSlide).toHaveBeenCalledExactlyOnceWith(2)
      expect(drawSlide.mock.calls).toEqual([[0], [56]])
      expect(buildAdapter).toHaveBeenCalledTimes(1)
    })
  })

  it('routes a link click to the host before the viewer navigates itself', async () => {
    await withRoot(async (container, root) => {
      // Playback builds its SlideModel with an empty element list; the links live in the
      // parsed deck. Reading slide.elements left every link inert.
      viewerNodes.current = ['3', '4', '9', '10']
      vendorNavigations.current = 0
      const onNavigateSlide = vi.fn()
      const onOpenUrl = vi.fn()
      const onNavigateAction = vi.fn()
      await act(() => root.render(createElement(PptxSlideView, {
        slide: makeSlide(0),
        presentation: linkedPresentation(),
        step: 0,
        onNavigateSlide,
        onOpenUrl,
        onNavigateAction
      })))

      const shape = (id: string) => container.querySelector<HTMLElement>('[data-rpv-node-id="' + id + '"]')!
      shape('3').click()
      shape('4').click()
      shape('9').click()
      shape('10').click()

      // Slide 52 and 54 are indices 1 and 2 of the deck, not their file names.
      expect(onNavigateSlide.mock.calls).toEqual([[1], [2]])
      expect(onOpenUrl).toHaveBeenCalledExactlyOnceWith('https://example.com/lesson')
      expect(onNavigateAction).toHaveBeenCalledExactlyOnceWith('next')
      // The library's own listener must never run: it would move the slide without
      // advancing the host's click steps.
      expect(vendorNavigations.current).toBe(0)
      viewerNodes.current = null
    })
  })

  it('leaves a click alone while an ink tool owns the pointer', async () => {
    await withRoot(async (container, root) => {
      viewerNodes.current = ['3']
      vendorNavigations.current = 0
      const onNavigateSlide = vi.fn()
      await act(() => root.render(createElement(PptxSlideView, {
        slide: makeSlide(0), presentation: linkedPresentation(), step: 0, inkActive: true, onNavigateSlide
      })))
      container.querySelector<HTMLElement>('[data-rpv-node-id="3"]')?.click()
      expect(onNavigateSlide).not.toHaveBeenCalled()
      expect(vendorNavigations.current).toBe(1)
      viewerNodes.current = null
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

describe('the slide can be clicked in the presentation stage', () => {
  // Both transition layers were pointer-events: none, so nothing inside the slide ever
  // received a click. Every in-deck link — the numbered tabs, the corner "back" button —
  // and every click trigger was silently dead, and no event routing could fix it because
  // the event never reached the document.
  const css = readSource('src/renderer/src/styles/pptx.css')

  /** The declarations of the rule whose selector is exactly `selector`. */
  function ruleBody(selector: string): string {
    const at = css.indexOf(selector + ' {')
    if (at < 0) throw new Error('selector not found: ' + selector)
    const open = css.indexOf('{', at)
    const close = css.indexOf('}', open)
    return css.slice(open + 1, close)
  }

  it('does not make the layer holding the live slide inert', () => {
    expect(ruleBody('.transition-layer')).not.toMatch(/pointer-events\s*:\s*none/)
    expect(ruleBody('.transition-in')).not.toMatch(/pointer-events\s*:\s*none/)
  })

  it('keeps the outgoing copy inert, because it sits on top while it animates', () => {
    expect(ruleBody('.transition-out')).toMatch(/pointer-events\s*:\s*none/)
  })
})
