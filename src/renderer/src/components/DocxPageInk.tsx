import { useEffect, useRef, useState, type ReactElement } from 'react'
import {
  appendStrokePoint,
  drawStroke,
  lastStrokeSegment,
  paintStrokes,
  settleStrokeWidths,
  type StrokeTool
} from '../lib/stroke-canvas'
import {
  PALM_DEFAULT,
  PointerStrokes,
  contactSize,
  isPalmContact,
  palmEraseWidth
} from '../lib/palm'
import type { InkStroke } from '@shared/types'
import { EraserCue as EraserCueMark } from './EraserCue'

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
  /** The configured eraser diameter, so erasing matches the show's eraser. */
  eraserSize?: number
  /** Contact size at which a touch counts as a palm. */
  palmThreshold?: number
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

  /**
   * Pointer handling, using the same tracker and the same palm rules as the slide layer.
   *
   * The Word reader used to run its own simplified version: one stroke slot, no palm
   * detection, no multi-touch policy, and the pen width used as the eraser width. The
   * result was a tool that erased a hairline under an 18px ring and broke when a hand
   * rested on the screen. It now shares lib/palm with the show, and only the coordinate
   * resolver differs — one page canvas here, the whole slide there.
   */
  const strokes = useRef(new PointerStrokes())
  /**
   * Which page each pointer started on.
   *
   * Remembered rather than recovered from pointer capture: a webview without
   * setPointerCapture — and every jsdom test — would otherwise lose the stroke on release,
   * because the canvas could not be found again.
   */
  const pointerLayer = useRef(new Map<number, PageLayer>())
  const [palmMode, setPalmMode] = useState(false)
  const latestRef = latest

  useEffect(() => {
    if (!host) return
    const eraserOf = (): number => latestRef.current.eraserSize ?? 24
    const thresholdOf = (): number => latestRef.current.palmThreshold ?? PALM_DEFAULT

    const layerFor = (target: EventTarget | null): PageLayer | null => {
      if (!(target instanceof HTMLCanvasElement)) return null
      if (!target.classList.contains('docx-ink-canvas')) return null
      for (const layer of layers.current.values()) if (layer.canvas === target) return layer
      return null
    }

    /**
     * The subset of a DOM pointer event the palm rules read.
     *
     * lib/palm is typed against React's synthetic event, whose pointerType is the closed
     * union; a DOM event widens it to string. The fields it actually reads are identical,
     * so this adapts rather than duplicating the palm logic.
     */
    const palmView = (event: PointerEvent): {
      pointerType: 'pen' | 'mouse' | 'touch'
      buttons: number
      width: number
      height: number
    } => ({
      pointerType: event.pointerType === 'pen' || event.pointerType === 'touch' ? event.pointerType : 'mouse',
      buttons: event.buttons,
      width: event.width,
      height: event.height
    })

    const point = (layer: PageLayer, event: PointerEvent): [number, number] => {
      const rect = layer.canvas.getBoundingClientRect()
      return [
        (event.clientX - rect.left) / Math.max(1, rect.width),
        (event.clientY - rect.top) / Math.max(1, rect.height)
      ]
    }

    const repaint = (layer: PageLayer): void => {
      paintStrokes(layer.canvas, [...latestRef.current.strokesOf(layer.page)], dprOf())
    }

    const drawOn = (layer: PageLayer, stroke: InkStroke): void => {
      const ctx = layer.canvas.getContext('2d')
      if (ctx) drawStroke(ctx, stroke, layer.canvas.width, layer.canvas.height, dprOf())
    }

    const beginErase = (layer: PageLayer, pointerId: number, x: number, y: number, width: number): void => {
      const stroke: InkStroke = { tool: 'eraser', color: latestRef.current.color, width, points: [x, y] }
      strokes.current.begin(pointerId, stroke)
      drawOn(layer, stroke)
    }

    const down = (event: PointerEvent): void => {
      const layer = layerFor(event.target)
      if (!layer) return
      const current = latestRef.current
      if (!current.drawing && !isPalmContact(palmView(event), thresholdOf())) return
      if (!strokes.current.accepts(event.pointerId)) return
      event.preventDefault()
      event.stopPropagation()
      layer.canvas.setPointerCapture?.(event.pointerId)
      pointerLayer.current.set(event.pointerId, layer)
      const [x, y] = point(layer, event)
      current.onStrokeStart()

      if (isPalmContact(palmView(event), thresholdOf())) {
        const width = palmEraseWidth(contactSize(palmView(event)))
        strokes.current.claimPalm(event.pointerId)
        setPalmMode(true)
        setCue({ x: event.clientX, y: event.clientY, size: width })
        beginErase(layer, event.pointerId, x, y, width)
        return
      }

      const width = current.tool === 'eraser' ? eraserOf() : current.widthPx
      const stroke: InkStroke = { tool: current.tool, color: current.color, width, points: [x, y] }
      strokes.current.begin(event.pointerId, stroke)
      drawOn(layer, stroke)
      if (current.tool === 'eraser') {
        setCue({ x: event.clientX, y: event.clientY, size: eraserOf() })
      }
    }

    const move = (event: PointerEvent): void => {
      if (!strokes.current.accepts(event.pointerId)) return
      const stroke = strokes.current.get(event.pointerId)
      if (!stroke) return
      const layer = pointerLayer.current.get(event.pointerId) ?? layerFor(event.target)
      if (!layer) return
      event.preventDefault()

      const palmNow = strokes.current.isPalm(event.pointerId)
      // Each sample keeps the width it was actually drawn at.
      //
      // This used to raise the whole stroke to the largest contact ever seen, so a hand
      // that rolled off the panel kept erasing at the widest size it had been — the
      // reported overflow. The shared helper records the width per point, which is what a
      // repaint replays.
      const sampleWidth = palmNow
        ? palmEraseWidth(contactSize(palmView(event)))
        : latestRef.current.tool === 'eraser'
          ? eraserOf()
          : latestRef.current.widthPx
      if (palmNow) setCue({ x: event.clientX, y: event.clientY, size: sampleWidth })
      else if (latestRef.current.tool === 'eraser') setCue({ x: event.clientX, y: event.clientY, size: sampleWidth })

      const [x, y] = point(layer, event)
      strokes.current.countFrame(event.pointerId)
      appendStrokePoint(stroke, x, y, sampleWidth)
      drawOn(layer, lastStrokeSegment(stroke))
    }

    const up = (event: PointerEvent): void => {
      const stroke = strokes.current.get(event.pointerId)
      if (!stroke) return
      const layer = pointerLayer.current.get(event.pointerId)
      pointerLayer.current.delete(event.pointerId)
      // end() also releases the palm claim, so the next contact is treated normally.
      strokes.current.end(event.pointerId)
      setCue(null)
      if (palmMode) setPalmMode(false)
      if (layer) {
        if (layer.canvas.hasPointerCapture?.(event.pointerId)) {
          layer.canvas.releasePointerCapture(event.pointerId)
        }
        // Committed the same way the slide and the board commit: one width when the swipe
        // never changed size, a per-point array when it did.
        latestRef.current.onCommit(layer.page, settleStrokeWidths(stroke))
      }
    }

    const cancel = (event: PointerEvent): void => {
      const stroke = strokes.current.get(event.pointerId)
      if (!stroke) return
      const layer = pointerLayer.current.get(event.pointerId)
      pointerLayer.current.delete(event.pointerId)
      strokes.current.end(event.pointerId)
      setCue(null)
      if (layer) repaint(layer)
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

  return cue ? <EraserCueMark cue={cue} palm={palmMode} testId="docx-eraser-cursor" /> : null
}
