// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

/**
 * The broken-image fallback.
 *
 * A TIFF is transcoded to PNG before it reaches the renderer, so the common case is
 * handled server-side. This covers the remainder: an EMF, a WMF, or a part that is simply
 * corrupt still fails to load, and Chromium's own broken-image icon on a slide reads as a
 * defect rather than as a missing asset.
 *
 * Asserted against the source rather than a rendered tree because the component is
 * exported only as a renderer over a parsed element; the meaningful contract is that both
 * picture paths carry the handler, and that the handler hides the element.
 */
const root = resolve(__dirname, '../..')
const source = readFileSync(resolve(root, 'src/renderer/src/components/PptxElement.tsx'), 'utf8')

/** The body of a top-level function, by brace matching from its declaration. */
function functionBody(name: string): string {
  const at = source.indexOf('function ' + name)
  if (at < 0) throw new Error('function not found: ' + name)
  const open = source.indexOf('{', at)
  let depth = 1
  for (let i = open + 1; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1
    else if (source[i] === '}') {
      depth -= 1
      if (depth === 0) return source.slice(open + 1, i)
    }
  }
  throw new Error('unbalanced body for ' + name)
}

describe('a picture the webview cannot decode', () => {
  it('has a handler that hides the element', () => {
    const body = functionBody('hideBrokenImage')
    // Hiding rather than swapping in a placeholder: the slide already has the shape
    // behind the image, so an empty box is closer to the original than an icon.
    expect(body).toMatch(/style\.display\s*=\s*'none'/)
  })

  it('marks the element so a hidden image is distinguishable from one that never drew', () => {
    expect(functionBody('hideBrokenImage')).toMatch(/data-broken/)
  })

  it('is attached to both picture paths', () => {
    // renderPicture returns two different <img> elements: the plain fill and the
    // cropped one. A handler on only one of them leaves half the deck showing icons,
    // which is exactly the kind of gap a single-path test would miss.
    const body = functionBody('renderPicture')
    const handlers = body.match(/onError=\{hideBrokenImage\}/g) ?? []
    expect(handlers).toHaveLength(2)
  })

  it('leaves the crop and flip geometry untouched', () => {
    // The handler is an addition, not a rewrite: the two paths must still be two paths,
    // because a single shared element would have to re-derive the crop offsets.
    const body = functionBody('renderPicture')
    expect(body).toMatch(/objectFit: 'fill'/)
    expect(body).toMatch(/keepX/)
    expect(body).toMatch(/left: -crop\.left \* wScale \* 100 \+ '%'/)
  })
})
