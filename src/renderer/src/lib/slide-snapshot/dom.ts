/**
 * Cloning the slide the presenter is looking at.
 *
 * One lock-step walk of the live tree and its clone does all the structural work at once:
 * computed style on every element, canvases turned into images (their pixels do not clone),
 * and the ink overlay's own chrome dropped. A single pass is what keeps the two trees
 * aligned — removing nodes first and then matching by index silently offsets every later
 * index, which shows up as one element styled like its neighbour.
 */

import { styleTextFor, type StyleReader, defaultStyleReader } from './style'

/**
 * The ink overlay's own chrome inside the slide frame.
 *
 * The ink canvas is excluded from the picture because its content is replayed separately,
 * with the eraser applied to the ink only. The eraser and palm cursors are interface, not
 * content: they sit wherever the pointer happens to be.
 */
export const SNAPSHOT_CHROME_SELECTORS: readonly string[] = [
  'canvas.ink-layer',
  '.ink-layer',
  '.eraser-cursor',
  '.palm-cursor',
  '[data-snapshot-exclude]',
  '[data-snapshot-ignore]'
]

/** Elements that are never part of a still picture. */
const DROP_TAGS = new Set(['SCRIPT', 'NOSCRIPT', 'IFRAME', 'AUDIO'])

export interface PrepareCloneOptions {
  /** The live ink canvas, when it does not carry the ink-layer class. */
  inkLayer?: HTMLElement | null
  readStyle?: StyleReader
  /** Data URL for a live canvas; the default reads it with canvas.toDataURL. */
  canvasDataUrl?: (canvas: HTMLCanvasElement) => string
}

export interface PreparedClone {
  clone: HTMLElement
  /** Elements that received a style attribute. */
  styled: number
  /** Canvases replaced by pictures. */
  canvases: number
  /** Nodes dropped as interface rather than content. */
  removed: number
  notes: string[]
}

export const defaultCanvasDataUrl = (canvas: HTMLCanvasElement): string =>
  canvas.toDataURL('image/png')

/**
 * Clone `root` into a tree that carries its own appearance.
 *
 * The result is not in the document: the caller serialises it into an SVG foreignObject.
 */
export function prepareSnapshotClone(
  root: HTMLElement,
  options: PrepareCloneOptions = {}
): PreparedClone {
  const readStyle = options.readStyle ?? defaultStyleReader
  const canvasDataUrl = options.canvasDataUrl ?? defaultCanvasDataUrl
  const clone = root.cloneNode(true) as HTMLElement
  const notes: string[] = []
  let styled = 0
  let canvases = 0
  let removed = 0

  const isChrome = (element: Element): boolean => {
    if (options.inkLayer && element === options.inkLayer) return true
    return SNAPSHOT_CHROME_SELECTORS.some((selector) => element.matches(selector))
  }

  const visit = (source: Element, target: Element): void => {
    const tag = source.tagName

    if (tag === 'CANVAS') {
      // A canvas's pixels do not survive cloneNode, and toDataURL is the only way to
      // take them with us. The element is replaced rather than annotated so the reader
      // of the file sees a picture.
      try {
        const picture = target.ownerDocument.createElement('img')
        picture.setAttribute('src', canvasDataUrl(source as HTMLCanvasElement))
        picture.setAttribute('style', styleTextFor(readStyle(source)))
        // Identity and classes travel with the picture: a slide's own id-scoped CSS
        // and the caller's own debugging both keep working.
        const className = source.getAttribute('class')
        if (className) picture.setAttribute('class', className)
        const id = source.getAttribute('id')
        if (id) picture.setAttribute('id', id)
        target.replaceWith(picture)
        canvases += 1
      } catch (error) {
        notes.push('画布没能转成图片（' + describe(error) + '）')
        target.remove()
        removed += 1
      }
      return
    }

    if (tag === 'VIDEO') {
      const poster = source.getAttribute('poster')
      if (poster) {
        const picture = target.ownerDocument.createElement('img')
        picture.setAttribute('src', poster)
        picture.setAttribute('style', styleTextFor(readStyle(source)))
        target.replaceWith(picture)
      } else {
        target.remove()
        removed += 1
      }
      return
    }

    target.setAttribute('style', styleTextFor(readStyle(source)))
    styled += 1

    const sourceChildren = Array.from(source.children)
    const targetChildren = Array.from(target.children)
    const count = Math.min(sourceChildren.length, targetChildren.length)
    for (let i = 0; i < count; i += 1) {
      const sourceChild = sourceChildren[i]
      const targetChild = targetChildren[i]
      if (!sourceChild || !targetChild) continue
      if (isChrome(sourceChild) || DROP_TAGS.has(sourceChild.tagName)) {
        targetChild.remove()
        removed += 1
        continue
      }
      visit(sourceChild, targetChild)
    }
  }

  visit(root, clone)
  return { clone, styled, canvases, removed, notes }
}

/** Escape text for XML character data and attribute values. */
export function escapeXml(text: string): string {
  let cleaned = ''
  for (const character of text) {
    const code = character.codePointAt(0) ?? 0
    // XML 1.0 has no representation for most control characters; an unserialisable
    // slide would throw inside XMLSerializer and lose the whole snapshot.
    if (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) continue
    cleaned += character
  }
  return cleaned
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

export interface SnapshotSvgOptions {
  cssWidth: number
  cssHeight: number
  /** `@font-face` rules naming the local fonts the slide used. */
  fontCss?: string
  /** Painted under everything, so a transparent slide does not come out black. */
  background?: string
}

/**
 * Wrap the clone in the SVG the rasteriser can draw.
 *
 * foreignObject is the only way a browser will render HTML into a canvas, and the SVG has
 * to be a data URL because a canvas drawn from an external document is tainted and
 * toDataURL then throws. Every picture is already a data URL by this point, so nothing
 * external is left to taint it.
 */
export function buildSnapshotSvg(clone: Element, options: SnapshotSvgOptions): string {
  const width = round(options.cssWidth)
  const height = round(options.cssHeight)
  const background = options.background ?? '#ffffff'
  const document = clone.ownerDocument
  // The namespace is left to the serialiser. Setting xmlns by hand produced the
  // declaration twice — the element's own namespace plus the attribute — and duplicate
  // attributes make the document ill-formed, which an SVG image data URL refuses
  // outright: the saved picture would be blank with no error anywhere.
  const wrapper = document.createElement('div')
  wrapper.setAttribute(
    'style',
    'margin:0;padding:0;width:' +
      width +
      'px;height:' +
      height +
      'px;overflow:hidden;background:' +
      background
  )
  if (options.fontCss) {
    const style = document.createElement('style')
    style.textContent = options.fontCss
    wrapper.appendChild(style)
  }
  wrapper.appendChild(clone)
  const xhtml = new XMLSerializer().serializeToString(wrapper)
  return (
    '<svg xmlns="http://www.w3.org/2000/svg" width="' +
    width +
    '" height="' +
    height +
    '" viewBox="0 0 ' +
    width +
    ' ' +
    height +
    '">' +
    '<foreignObject x="0" y="0" width="100%" height="100%">' +
    xhtml +
    '</foreignObject></svg>'
  )
}

function round(value: number): number {
  return Math.round(value * 100) / 100
}

function describe(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error)
}
