/**
 * One frame of a slide, ready to save.
 *
 * The snapshot is taken from the live DOM rather than from the deck: what the presenter
 * is looking at includes the step they stopped on, the elements they dragged, the ink
 * they drew, and whatever the renderer decided to draw for this window size. Re-parsing
 * the file would reproduce none of that.
 *
 * The order below is the substance of the module:
 *
 *   1. lock the page facts, and abort if the page changes while the clone is made;
 *   2. clone the slide, writing computed style onto every element and turning canvases
 *      into pictures;
 *   3. inline every picture the clone still points at, as a data URL;
 *   4. serialise into an SVG foreignObject and rasterise it at a scale inside the budget;
 *   5. replay the ink onto a transparent canvas and draw it over the result.
 *
 * A caller then hands `pngBase64` to the save command, which owns the dialog, the file
 * name, the extension and the byte-level checks. Nothing here writes to disk.
 */

import type { InkStroke } from '@shared/types'
import {
  fetchAsDataUrl,
  inlineElementAssets,
  type FetchLike,
  type ReadAsDataUrl
} from './assets'
import {
  buildSnapshotSvg,
  defaultCanvasDataUrl,
  prepareSnapshotClone,
  type PreparedClone
} from './dom'
import {
  compositeInk,
  defaultCreateInkSurface,
  replayInk,
  type CreateInkSurface
} from './ink'
import { lockSnapshotState, snapshotStateDrift, type SnapshotState } from './lock'
import {
  canvasPngBase64,
  fitSnapshotScale,
  pngByteLength,
  svgToCanvas,
  SNAPSHOT_MAX_BYTES,
  SNAPSHOT_MIN_SCALE,
  SNAPSHOT_PREFERRED_SCALE,
  type RasterTargets
} from './raster'
import { collectFontFamilies, defaultStyleReader, fontFaceCss, type StyleReader } from './style'

export * from './lock'
export * from './raster'
export { styleTextFor, INLINE_PROPERTIES, fontFaceCss, collectFontFamilies, splitFamilies } from './style'
export { buildSnapshotSvg, escapeXml, prepareSnapshotClone, SNAPSHOT_CHROME_SELECTORS } from './dom'
export { replayInk, compositeInk } from './ink'
export { encodeBase64, decodeBase64, utf8Bytes } from './base64'

export interface CaptureSlideSnapshotOptions {
  /** The element holding one slide: the frame, not the window around it. */
  root: HTMLElement
  /** The live ink canvas. Excluded from the clone and replayed instead. */
  inkLayer?: HTMLCanvasElement | null
  /** The page facts, read before anything asynchronous starts. */
  state: SnapshotState
  /** Preferred pixel scale; reduced automatically to fit the budget. */
  scale?: number
  signal?: AbortSignal
  fetchImpl?: FetchLike
  readAsDataUrl?: ReadAsDataUrl
  readStyle?: StyleReader
  targets?: RasterTargets
  createInkSurface?: CreateInkSurface
}

export interface SlideSnapshot {
  /** The facts this picture is a photograph of. */
  state: ReturnType<typeof lockSnapshotState>
  /** PNG bytes as standard base64, no data URL prefix. */
  pngBase64: string
  /** Decoded size, checked against the budget before the caller is handed it. */
  byteLength: number
  /** Pixel size of the picture. */
  width: number
  height: number
  /** CSS size of the slide it was drawn from. */
  cssWidth: number
  cssHeight: number
  /** Font families the slide used, for the caller's diagnostics. */
  fonts: string[]
  /** Everything that could not be carried over, in plain language. */
  warnings: string[]
}

/** Take the picture. Throws with an actionable message when it cannot be taken. */
export async function captureSlideSnapshot(
  options: CaptureSlideSnapshotOptions
): Promise<SlideSnapshot> {
  const state = lockSnapshotState(options.state)
  const box = options.root.getBoundingClientRect()
  if (box.width < 1 || box.height < 1) {
    throw new Error('这一页还没有绘制完成，稍等一下再分享。')
  }
  abortIfCancelled(options.signal)

  const readStyle = options.readStyle ?? defaultStyleReader
  const targets = options.targets ?? {}
  const canvasDataUrl =
    targets.readCanvas ?? defaultCanvasDataUrl

  const prepared: PreparedClone = prepareSnapshotClone(options.root, {
    inkLayer: options.inkLayer ?? null,
    readStyle,
    canvasDataUrl
  })

  // Once the clone exists the picture is decided; if the presenter turned the page
  // between reading the state and cloning, the clone is of a page the caption would
  // misname. Cancelling is the honest outcome.
  const drift = snapshotStateDrift(state, options.state)
  if (drift.length > 0) {
    throw new Error('分享期间页面发生了变化（' + drift.join('、') + '），已取消本次快照。')
  }

  const fonts = collectFontFamilies(options.root, readStyle)
  const warnings = [...prepared.notes]
  const totalBytes = { value: 0 }
  const resolve = async (url: string): Promise<string | null> => {
    abortIfCancelled(options.signal)
    return fetchAsDataUrl(url, {
      fetchImpl: options.fetchImpl,
      readAsDataUrl: options.readAsDataUrl,
      signal: options.signal,
      totalBytes
    })
  }
  warnings.push(...(await inlineElementAssets(prepared.clone, { resolve })))
  abortIfCancelled(options.signal)

  const cssWidth = box.width
  const cssHeight = box.height
  const svg = buildSnapshotSvg(prepared.clone, {
    cssWidth,
    cssHeight,
    fontCss: fontFaceCss(fonts)
  })

  let scale = fitSnapshotScale(cssWidth, cssHeight, options.scale ?? SNAPSHOT_PREFERRED_SCALE)
  let canvas: HTMLCanvasElement | null = null
  let pngBase64 = ''
  let byteLength = 0

  // A dense slide can exceed the byte budget even at a scale that fits the pixel budget.
  // Retrying smaller is the one adjustment that keeps the snapshot possible; the
  // alternative is refusing a slide that has a lot of ink on it.
  for (let attempt = 0; attempt < 3; attempt += 1) {
    abortIfCancelled(options.signal)
    canvas = await svgToCanvas(svg, cssWidth, cssHeight, scale, targets)
    paintInk(canvas, state.strokes, cssWidth, options)
    pngBase64 = canvasPngBase64(canvas, targets)
    byteLength = pngByteLength(pngBase64)
    if (byteLength <= SNAPSHOT_MAX_BYTES) break
    if (attempt === 2) {
      throw new Error(
        '这张快照有 ' + byteLength + ' 字节，超过 ' + SNAPSHOT_MAX_BYTES + ' 字节上限，无法保存。'
      )
    }
    scale = Math.max(SNAPSHOT_MIN_SCALE, Math.round(scale * 0.7 * 100) / 100)
  }

  if (!canvas) throw new Error('快照没有生成出图片')
  abortIfCancelled(options.signal)

  return {
    state,
    pngBase64,
    byteLength,
    width: canvas.width,
    height: canvas.height,
    cssWidth,
    cssHeight,
    fonts,
    warnings
  }
}

/** Replay and composite the annotations of the locked page. */
function paintInk(
  canvas: HTMLCanvasElement,
  strokes: readonly InkStroke[],
  cssWidth: number,
  options: CaptureSlideSnapshotOptions
): void {
  const create = options.createInkSurface ?? defaultCreateInkSurface
  const dpr = cssWidth > 0 ? canvas.width / cssWidth : 1
  const ink = replayInk(strokes, canvas.width, canvas.height, dpr, create)
  if (ink) compositeInk(canvas, ink)
}

/** `data:` URL for the finished picture, for a preview before saving. */
export function snapshotDataUrl(snapshot: Pick<SlideSnapshot, 'pngBase64'>): string {
  return 'data:image/png;base64,' + snapshot.pngBase64
}

function abortIfCancelled(signal?: AbortSignal): void {
  if (signal?.aborted) throw new Error('分享已取消。')
}
