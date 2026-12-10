import { useEffect, useRef, useState, type ReactElement } from 'react'
import { drawStroke, paintStrokes, type StrokeTool } from '../lib/stroke-canvas'
import type { InkStroke } from '@shared/types'

/**
 * Pen and eraser on the pages of a Word document.
 *
 * The reader draws one continuous column of pages, so a single full-screen overlay would
 * put strokes in the wrong place as soon as the reader scrolled. Each page already carries
 * its own surface in the DOM (data-docx-page-surface with data-docx-page-index), so ink is
 * attached to the page it was drawn on: one canvas per page, in that page's own
 * coordinates, and the stored strokes are per page exactly like slides.
 */
export interface DocxPageInkProps {
  host: HTMLElement | null
  strokesOf: (page: number) => readonly InkStroke[]
  tool: StrokeTool
  color: string
  widthPx: number
  drawing: boolean
  onCommit: (page: number, stroke: InkStroke) => void
  onStrokeStart: () => void
}

interface PageLayer {
  canvas: HTMLCanvasElement
  page: number
  width: number
  height: number
}

const dprOf = (): number => Math.min(2, window.devicePixelRatio || 1)

export function DocxPageInk(props: DocxPageInkProps): ReactElement | null {
  const { host } = props
  const layers = useRef(new Map<Element, PageLayer>())
  const live = useRef<{ layer: PageLayer; pointerId: number; points: number[] } | null>(null)
  const latest = useRef(props)
  latest.current = props
  /**
   * The eraser's ring, in viewport coordinates.
   *
   * The other ink surfaces show one, sized to what the eraser actually removes. Without
   * it the eraser was invisible: nothing on screen said which tool was active or how much
   * one press would take.
   */
  const [cue, setCue] = useState<{ x: number; y: number; size: number } | null>(null)

  useEffect(() => {
    if (!host) return
    let queued = false

    const prepare = (surface: HTMLElement): PageLayer | null => {
      // The page number lives on the page's WRAPPER; the surface is a child of it. Reading
      // it from the surface returned undefined, so no canvas was ever created and the pen
      // did nothing but select text.
      const raw = surface.closest<HTMLElement>('[data-docx-page-index]')?.dataset.docxPageIndex
      const page = raw === undefined ? NaN : Number(raw)
      if (!Number.isFinite(page)) return null
      const width = surface.clientWidth
      const height = surface.clientHeight
      if (width < 4 || height < 4) return layers.current.get(surface) ?? null
      let layer = layers.current.get(surface)
      if (!layer) {
        if (getComputedStyle(surface).position === 'static') surface.style.position = 'relative'
        const canvas = document.createElement('canvas')
        canvas.className = 'docx-ink-canvas'
        canvas.dataset.docxInkPage = String(page)
        canvas.style.position = 'absolute'
        canvas.style.inset = '0'
        canvas.style.width = '100%'
        canvas.style.height = '100%'
        // Pointer ownership follows the current tool from the start. Pages mount lazily as
        // the reader scrolls, and a canvas created after the last tool change used to stay
        // inert: you could not draw on a page that had just scrolled into view.
        canvas.style.pointerEvents = latest.current.drawing ? 'auto' : 'none'
        // The eraser draws its own ring, so the browser cursor must not compete with it:
        // a crosshair sat in the middle of the ring and read as "still the pen".
        canvas.style.cursor = latest.current.drawing
          ? latest.current.tool === 'eraser'
            ? 'none'
            : 'crosshair'
          : ''
        canvas.style.touchAction = 'none'
        surface.append(canvas)
        layer = { canvas, page, width: 0, height: 0 }
        layers.current.set(surface, layer)
      }
      if (layer.width !== width || layer.height !== height) {
        layer.width = width
        layer.height = height
        layer.canvas.width = Math.max(1, Math.round(width * dprOf()))
        layer.canvas.height = Math.max(1, Math.round(height * dprOf()))
      }
      layer.page = page
      return layer
    }

    const repaint = (layer: PageLayer): void => {
      paintStrokes(layer.canvas, [...latest.current.strokesOf(layer.page)], dprOf())
    }

    const scan = (): void => {
      queued = false
      const surfaces = host.querySelectorAll<HTMLElement>('[data-docx-page-surface]')
      const seen = new Set<Element>()
      for (const surface of Array.from(surfaces)) {
        seen.add(surface)
        const layer = prepare(surface)
        if (layer) {
          layer.canvas.style.pointerEvents = latest.current.drawing ? 'auto' : 'none'
          layer.canvas.style.cursor = latest.current.drawing
            ? latest.current.tool === 'eraser'
              ? 'none'
              : 'crosshair'
            : ''
          repaint(layer)
        }
      }
      for (const element of [...layers.current.keys()]) {
        if (!seen.has(element)) layers.current.delete(element)
      }
    }
    const schedule = (): void => {
      if (queued) return
      queued = true
      // rAF where it exists (a real webview), a task where it does not (jsdom tests).
      if (typeof requestAnimationFrame === 'function') requestAnimationFrame(scan)
      else setTimeout(scan, 0)
    }

    scan()
    const observer = new MutationObserver(schedule)
    observer.observe(host, { childList: true, subtree: true })
    window.addEventListener('resize', schedule)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', schedule)
      for (const [element, layer] of layers.current) {
        layer.canvas.remove()
        layers.current.delete(element)
      }
    }
  }, [host])

  useEffect(() => {
    for (const layer of layers.current.values()) {
      paintStrokes(layer.canvas, [...props.strokesOf(layer.page)], dprOf())
      layer.canvas.style.pointerEvents = props.drawing ? 'auto' : 'none'
      layer.canvas.style.cursor = props.drawing ? (props.tool === 'eraser' ? 'none' : 'crosshair') : ''
    }
  }, [props.strokesOf, props.drawing, props.tool, host])

  useEffect(() => {
    if (!host) return
    const point = (layer: PageLayer, event: PointerEvent): { x: number; y: number } => {
      const rect = layer.canvas.getBoundingClientRect()
      return {
        x: (event.clientX - rect.left) / Math.max(1, rect.width),
        y: (event.clientY - rect.top) / Math.max(1, rect.height)
      }
    }
    const down = (event: PointerEvent): void => {
      if (!latest.current.drawing || event.button !== 0 || live.current) return
      const target = event.target
      if (!(target instanceof HTMLCanvasElement)) return
      if (!target.classList.contains('docx-ink-canvas')) return
      const entry = [...layers.current.values()].find((layer) => layer.canvas === target)
      if (!entry) return
      event.preventDefault()
      if (latest.current.tool === 'eraser') {
        setCue({ x: event.clientX, y: event.clientY, size: latest.current.widthPx })
      }
      latest.current.onStrokeStart()
      const p = point(entry, event)
      live.current = { layer: entry, pointerId: event.pointerId, points: [p.x, p.y] }
      // Optional: jsdom and older webviews have no capture, and the stroke still works.
      target.setPointerCapture?.(event.pointerId)
      const ctx = target.getContext('2d')
      if (ctx) {
        drawStroke(ctx, { tool: latest.current.tool, color: latest.current.color, width: latest.current.widthPx, points: [p.x, p.y, p.x, p.y] }, target.width, target.height, dprOf())
      }
    }
    const move = (event: PointerEvent): void => {
      const active = live.current
      if (!active || active.pointerId !== event.pointerId) return
      if (latest.current.tool === 'eraser') {
        setCue({ x: event.clientX, y: event.clientY, size: latest.current.widthPx })
      }
      const p = point(active.layer, event)
      active.points.push(p.x, p.y)
      const ctx = active.layer.canvas.getContext('2d')
      if (!ctx) return
      drawStroke(ctx, { tool: latest.current.tool, color: latest.current.color, width: latest.current.widthPx, points: active.points.slice(-4) }, active.layer.canvas.width, active.layer.canvas.height, dprOf())
    }
    const up = (event: PointerEvent): void => {
      const active = live.current
      if (!active || active.pointerId !== event.pointerId) return
      live.current = null
      setCue(null)
      if (active.layer.canvas.hasPointerCapture?.(event.pointerId)) {
        active.layer.canvas.releasePointerCapture(event.pointerId)
      }
      const stroke: InkStroke = {
        tool: latest.current.tool,
        color: latest.current.color,
        width: latest.current.widthPx,
        points: active.points
      }
      latest.current.onCommit(active.layer.page, stroke)
    }
    const cancel = (event: PointerEvent): void => {
      const active = live.current
      if (!active || active.pointerId !== event.pointerId) return
      live.current = null
      setCue(null)
      paintStrokes(active.layer.canvas, [...latest.current.strokesOf(active.layer.page)], dprOf())
    }
    host.addEventListener('pointerdown', down, true)
    host.addEventListener('pointermove', move, true)
    host.addEventListener('pointerup', up, true)
    host.addEventListener('pointercancel', cancel, true)
    return () => {
      host.removeEventListener('pointerdown', down, true)
      host.removeEventListener('pointermove', move, true)
      host.removeEventListener('pointerup', up, true)
      host.removeEventListener('pointercancel', cancel, true)
    }
  }, [host])

  return cue ? (
    <span
      className="eraser-cursor"
      data-testid="docx-eraser-cursor"
      data-mode="eraser"
      style={{ left: cue.x, top: cue.y, width: cue.size, height: cue.size }}
      aria-hidden="true"
    />
  ) : null
}
