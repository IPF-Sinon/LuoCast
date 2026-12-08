/**
 * Drawing the serialised slide into pixels.
 *
 * The budgets here are the renderer half of the same three numbers Rust enforces. They
 * are checked here as well so a slide that would be refused is refused before the user
 * has picked a file name, and so the picture is rendered at a scale that fits rather than
 * scaled down after the fact (which is where text turns to mush).
 */

import { encodeBase64, utf8Bytes } from './base64'
import { defaultCanvasDataUrl } from './dom'

/** Longest edge of a saved picture. A 4K projector is 3840. */
export const SNAPSHOT_MAX_LONG_SIDE = 4096

/** Total pixels. 4096x4096 would be 16.8 MP, so this is the tighter of the two. */
export const SNAPSHOT_MAX_PIXELS = 16_000_000

/** Bytes of the finished PNG. Rust enforces the same ceiling. */
export const SNAPSHOT_MAX_BYTES = 32 * 1024 * 1024

/** Rendering at 2x keeps text crisp on a projector and on a printout. */
export const SNAPSHOT_PREFERRED_SCALE = 2

/** Below this a slide is illegible; shrinking further is the wrong answer. */
export const SNAPSHOT_MIN_SCALE = 0.2

export interface SnapshotLimits {
  maxLongSide: number
  maxPixels: number
}

export const DEFAULT_SNAPSHOT_LIMITS: SnapshotLimits = {
  maxLongSide: SNAPSHOT_MAX_LONG_SIDE,
  maxPixels: SNAPSHOT_MAX_PIXELS
}

export interface RasterTargets {
  createCanvas?: (width: number, height: number) => HTMLCanvasElement
  loadImage?: (src: string) => Promise<HTMLImageElement>
  readCanvas?: (canvas: HTMLCanvasElement) => string
}

export const defaultCreateCanvas = (width: number, height: number): HTMLCanvasElement => {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  return canvas
}

export const defaultLoadImage = (src: string): Promise<HTMLImageElement> =>
  new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image()
    image.onload = () => resolve(image)
    image.onerror = () => reject(new Error('快照的 SVG 无法作为图片载入'))
    image.src = src
  })

/**
 * The largest scale that still fits both limits.
 *
 * Floored to two decimals so the canvas size is reproducible: a capture that rounded up
 * could exceed the pixel budget by one row, and the byte-exactness of a shared file is
 * worth more than the last fraction of a percent of resolution.
 */
export function fitSnapshotScale(
  cssWidth: number,
  cssHeight: number,
  preferred: number = SNAPSHOT_PREFERRED_SCALE,
  limits: SnapshotLimits = DEFAULT_SNAPSHOT_LIMITS
): number {
  if (!(cssWidth > 0) || !(cssHeight > 0)) throw new Error('这一页还没有绘制完成，稍等一下再分享。')
  const longest = Math.max(cssWidth, cssHeight)
  const bySide = limits.maxLongSide / longest
  const byPixels = Math.sqrt(limits.maxPixels / (cssWidth * cssHeight))
  const scale = Math.floor(Math.min(preferred, bySide, byPixels) * 100) / 100
  if (!Number.isFinite(scale) || scale <= 0) throw new Error('这一页的尺寸无法生成快照。')
  return Math.max(SNAPSHOT_MIN_SCALE, Math.min(scale, 4))
}

/** Bytes a base64 payload stands for, without decoding it. */
export function pngByteLength(base64: string): number {
  const clean = base64.trim()
  const padding = clean.endsWith('==') ? 2 : clean.endsWith('=') ? 1 : 0
  return Math.floor(clean.length / 4) * 3 - padding
}

/** The base64 part of a canvas data URL, with the shape checked rather than assumed. */
export function base64OfPngDataUrl(dataUrl: string): string {
  const prefix = 'data:image/png;base64,'
  if (!dataUrl.startsWith(prefix)) throw new Error('画布没有返回 PNG 数据')
  return dataUrl.slice(prefix.length)
}

/** Draw the SVG document into a canvas at the given scale. */
export async function svgToCanvas(
  svg: string,
  cssWidth: number,
  cssHeight: number,
  scale: number,
  targets: RasterTargets = {}
): Promise<HTMLCanvasElement> {
  const createCanvas = targets.createCanvas ?? defaultCreateCanvas
  const loadImage = targets.loadImage ?? defaultLoadImage
  const width = Math.max(1, Math.round(cssWidth * scale))
  const height = Math.max(1, Math.round(cssHeight * scale))
  const canvas = createCanvas(width, height)
  const context = canvas.getContext('2d')
  if (!context) throw new Error('这台机器无法创建绘图上下文')
  // A data URL rather than a blob URL: a canvas drawn from a blob document is tainted in
  // some webviews, and a tainted canvas cannot produce a PNG at all.
  const image = await loadImage('data:image/svg+xml;base64,' + encodeBase64(utf8Bytes(svg)))
  context.clearRect(0, 0, width, height)
  context.drawImage(image, 0, 0, width, height)
  return canvas
}

/** Read a canvas as base64 PNG. */
export function canvasPngBase64(
  canvas: HTMLCanvasElement,
  targets: RasterTargets = {}
): string {
  const read = targets.readCanvas ?? defaultCanvasDataUrl
  return base64OfPngDataUrl(read(canvas))
}
