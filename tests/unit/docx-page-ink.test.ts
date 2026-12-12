// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it, vi } from 'vitest'
import { DocxPageInk } from '../../src/renderer/src/components/DocxPageInk'
import type { InkStroke } from '../../src/shared/types'

/**
 * A stroke must be recorded against the page it was drawn on.
 *
 * The reader renders pages with a surface and a page index; ink is attached per page. If
 * the page index were read wrong, a scroll would show the same stroke on a different page.
 */
/**
 * The real markup: the page index is on a wrapper, and the surface is a child of it.
 * Putting both on one element would hide the bug that made the pen inert.
 */
function surface(host: HTMLElement, index: number): HTMLDivElement {
  const wrapper = document.createElement('div')
  wrapper.setAttribute('data-docx-page-wrapper', 'true')
  wrapper.dataset.docxPageIndex = String(index)
  const page = document.createElement('div')
  page.setAttribute('data-docx-page-surface', 'true')
  Object.defineProperty(page, 'clientWidth', { value: 600, configurable: true })
  Object.defineProperty(page, 'clientHeight', { value: 800, configurable: true })
  wrapper.append(page)
  host.append(wrapper)
  return page
}

/**
 * Wait until a condition holds, inside act so the update it awaits is flushed.
 *
 * A fixed sleep is a race with the machine: 20 ms is plenty when the suite runs alone and
 * not enough when it runs beside fifty other files, which is how this case used to fail
 * without anything being wrong.
 */
async function until(check: () => boolean, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (check()) return
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10))
    })
  }
  throw new Error('condition not met within ' + timeoutMs + ' ms')
}

function pointer(target: Element, type: string, init: { x: number; y: number; id?: number }): void {
  const event = new window.Event(type, { bubbles: true })
  Object.defineProperty(event, 'pointerId', { value: init.id ?? 1 })
  Object.defineProperty(event, 'button', { value: 0 })
  Object.defineProperty(event, 'clientX', { value: init.x })
  Object.defineProperty(event, 'clientY', { value: init.y })
  target.dispatchEvent(event)
}

describe('ink on a Word page', () => {
  it('attaches one canvas to each page and commits to that page number', async () => {
    const wrapper = document.createElement('div')
    const host = document.createElement('div')
    wrapper.append(host)
    document.body.append(wrapper)
    surface(host, 0)
    surface(host, 3)

    const commit = vi.fn((page: number, stroke: InkStroke): void => {
      void page
      void stroke
    })
    const root = createRoot(wrapper)
    await act(async () => {
      root.render(
        createElement(DocxPageInk, {
          host,
          strokesOf: () => [],
          tool: 'pen',
          color: '#f00',
          widthPx: 2,
          drawing: true,
          onCommit: commit,
          onStrokeStart: () => undefined
        })
      )
    })
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20))
    })

    const canvases = host.querySelectorAll('canvas.docx-ink-canvas')
    expect(canvases.length).toBe(2)
    expect((canvases[1] as HTMLCanvasElement).dataset.docxInkPage).toBe('3')
    // jsdom has no layout, so give the page canvas the rect a browser would report; the
    // stroke is normalised against it.
    for (const canvas of Array.from(canvases)) {
      canvas.getBoundingClientRect = () =>
        ({ left: 0, top: 0, width: 600, height: 800, right: 600, bottom: 800, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect
    }

    // Draw on the second page's canvas.
    await act(async () => {
      pointer(canvases[1], 'pointerdown', { x: 10, y: 10 })
      pointer(canvases[1], 'pointermove', { x: 40, y: 30 })
      pointer(canvases[1], 'pointerup', { x: 40, y: 30 })
    })

    expect(commit).toHaveBeenCalledTimes(1)
    const [page, stroke] = commit.mock.calls[0] as [number, InkStroke]
    expect(page).toBe(3)
    expect(stroke.points.length).toBeGreaterThanOrEqual(4)
    // Normalised to the page, so 40/600 and 30/800 land between 0 and 1.
    expect(stroke.points.every((v: number) => v >= 0 && v <= 1)).toBe(true)
  })

  it('gives a page that mounts later the pointer ownership of the current tool', async () => {
    // The reader mounts pages as it scrolls. A page created after the last tool change
    // used to stay inert, so the pen worked on the first pages and stopped further down.
    const wrapper = document.createElement('div')
    const host = document.createElement('div')
    wrapper.append(host)
    document.body.append(wrapper)

    const root = createRoot(wrapper)
    const props = {
      host,
      strokesOf: () => [],
      tool: 'pen' as const,
      color: '#f00',
      widthPx: 2,
      drawing: false,
      onCommit: () => undefined,
      onStrokeStart: () => undefined
    }
    await act(async () => {
      root.render(createElement(DocxPageInk, props))
    })

    // A page that appears while the pointer tool is active must not take strokes.
    const idlePage = surface(host, 1)
    await until(() => !!idlePage.querySelector('canvas.docx-ink-canvas'))
    const idleCanvas = idlePage.querySelector('canvas.docx-ink-canvas') as HTMLCanvasElement
    expect(idleCanvas.style.pointerEvents).toBe('none')

    // Switch to the pen, then scroll a new page in: it must be drawable immediately.
    await act(async () => {
      root.render(createElement(DocxPageInk, { ...props, drawing: true }))
    })
    const freshPage = surface(host, 2)
    await until(() => !!freshPage.querySelector('canvas.docx-ink-canvas'))
    const freshCanvas = freshPage.querySelector('canvas.docx-ink-canvas') as HTMLCanvasElement
    expect(freshCanvas.style.pointerEvents).toBe('auto')
  })

  it('shows an eraser ring at the eraser size while erasing', async () => {
    // Without it the eraser was invisible: nothing said which tool was active or how much
    // one press would remove.
    const wrapper = document.createElement('div')
    const host = document.createElement('div')
    wrapper.append(host)
    document.body.append(wrapper)
    const page = surface(host, 0)

    const root = createRoot(wrapper)
    await act(async () => {
      root.render(
        createElement(DocxPageInk, {
          host,
          strokesOf: () => [],
          tool: 'eraser',
          color: '#f00',
          widthPx: 24,
          drawing: true,
          onCommit: () => undefined,
          onStrokeStart: () => undefined
        })
      )
    })
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20))
    })

    const canvas = page.querySelector('canvas.docx-ink-canvas') as HTMLCanvasElement
    canvas.getBoundingClientRect = () =>
      ({ left: 0, top: 0, width: 600, height: 800, right: 600, bottom: 800, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect

    await act(async () => {
      pointer(canvas, 'pointerdown', { x: 100, y: 120 })
    })
    const ring = wrapper.querySelector('[data-testid="docx-eraser-cursor"]') as HTMLElement
    expect(ring).not.toBeNull()
    expect(ring.style.width).toBe('24px')

    await act(async () => {
      pointer(canvas, 'pointerup', { x: 100, y: 120 })
    })
    expect(wrapper.querySelector('[data-testid="docx-eraser-cursor"]')).toBeNull()
  })

  it('erases at the configured eraser size, not the pen width', async () => {
    // The Word reader used to pass only the pen width, so an 18px eraser removed a 2px
    // hairline. The committed stroke must carry the eraser's own diameter.
    const wrapper = document.createElement('div')
    const host = document.createElement('div')
    wrapper.append(host)
    document.body.append(wrapper)
    const page = surface(host, 0)

    const commit = vi.fn((p: number, s: InkStroke): void => {
      void p
      void s
    })
    const root = createRoot(wrapper)
    await act(async () => {
      root.render(
        createElement(DocxPageInk, {
          host,
          strokesOf: () => [],
          tool: 'eraser',
          color: '#f00',
          widthPx: 2,
          eraserSize: 18,
          palmThreshold: 28,
          drawing: true,
          onCommit: commit,
          onStrokeStart: () => undefined
        })
      )
    })
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20))
    })

    const canvas = page.querySelector('canvas.docx-ink-canvas') as HTMLCanvasElement
    canvas.getBoundingClientRect = () =>
      ({ left: 0, top: 0, width: 600, height: 800, right: 600, bottom: 800, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect

    await act(async () => {
      pointer(canvas, 'pointerdown', { x: 100, y: 120 })
      pointer(canvas, 'pointerup', { x: 100, y: 120 })
    })

    const [, stroke] = commit.mock.calls[0] as [number, InkStroke]
    expect(stroke.tool).toBe('eraser')
    expect(stroke.width).toBe(18)
  })
})
