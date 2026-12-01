// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PptxElement } from '../../src/renderer/src/components/PptxElement'
import type { GroupElement, PictureElement, ShapeElement, SlideElement } from '../../src/renderer/src/lib/pptx/types'

/**
 * Two rendering faults found on a real deck.
 *
 * 1. A cropped picture was offset with percentage margins. A percentage margin — including
 *    margin-top — resolves against the containing block's WIDTH (CSS 2.1 section 8.3), so
 *    every vertical crop offset was applied against the wrong axis.
 * 2. A flip was applied as a CSS scale on the element box, which mirrored the glyphs too.
 *    PowerPoint's flipH/flipV mirror geometry, never text.
 */

function textShape(id: string, flipH = false, flipV = false): ShapeElement {
  return {
    type: 'shape',
    id,
    rect: { x: 0, y: 0, width: 100, height: 50 },
    geometry: { kind: 'rect' },
    fill: { kind: 'none' },
    flipH,
    flipV,
    text: {
      paragraphs: [{ runs: [{ text: 'X?', size: 20 }], align: 'left', level: 0 }],
      inset: { left: 0, right: 0, top: 0, bottom: 0 },
      anchor: 'top',
      wrap: true
    }
  }
}

function group(
  id: string,
  flipH: boolean,
  children: SlideElement[],
  flipV = false
): GroupElement {
  return { type: 'group', id, rect: { x: 0, y: 0, width: 200, height: 200 }, flipH, flipV, children }
}

function render(el: SlideElement): string {
  return renderToStaticMarkup(createElement(PptxElement, { element: el, visible: true, showAll: true }))
}

/** The transform on the .pptx-text container, or 'none' when it has none. */
function textTransform(html: string): string {
  const block = /class="pptx-text"[^>]*style="([^"]*)"/.exec(html)
  if (!block) throw new Error('no text block rendered')
  const transform = /transform:([^;]*)/.exec(block[1])
  return transform ? transform[1] : 'none'
}

describe('2. text inside a flipped group is not mirrored', () => {
  /**
   * Page 22 of the real deck has a flipped group containing text, and the question mark
   * inside it came out as the Arabic question mark — the glyph itself was reflected.
   */

  it('leaves unflipped text alone', () => {
    expect(textTransform(render(textShape('a')))).toBe('none')
  })

  it('counter-flips text inside a flipped group', () => {
    const html = render(group('g', true, [textShape('b')]))
    expect(textTransform(html)).toBe('scaleX(-1)')
  })

  it('counter-flips a vertically flipped group too', () => {
    const html = render(group('g', false, [textShape('c')], true))
    expect(textTransform(html)).toBe('scaleY(-1)')
  })

  it('counter-flips both axes at once', () => {
    // One flip per axis, both on the group: the text must be counter-flipped on both.
    const html = render(group('g', true, [textShape('d')], true))
    const transform = textTransform(html)
    expect(transform).toContain('scaleX(-1)')
    expect(transform).toContain('scaleY(-1)')
  })

  it('puts the transform origin at the centre so the text does not move', () => {
    // Any other origin would translate the glyphs as well as unmirror them.
    const html = render(group('g', true, [textShape('e')]))
    expect(html).toMatch(/transform-origin:center center/)
  })

  it('applies the counter-flip to the text container, not to each run', () => {
    // Per-run transforms would let every glyph land independently; the box is what has
    // to be reflected.
    const html = render(group('g', true, [textShape('f')]))
    const runs = html.match(/<span style="[^"]*"/g) ?? []
    for (const run of runs) expect(run).not.toContain('scaleX')
  })
})

describe('2b. nested flips cancel by XOR', () => {
  /**
   * A flip belongs to the whole subtree: two reflections are no reflection at all.
   * Counted by hand — one flip mirrors, two cancel, three mirror again.
   */

  it('one flipped group mirrors its text', () => {
    expect(textTransform(render(group('g', true, [textShape('a')])))).toBe('scaleX(-1)')
  })

  it('two flipped groups cancel, so the text is not counter-flipped', () => {
    // The glyphs were mirrored twice and are already the right way round; adding a
    // counter-flip here would mirror them.
    const html = render(group('g1', true, [group('g2', true, [textShape('b')])]))
    expect(textTransform(html)).toBe('none')
  })

  it('three flipped groups mirror again', () => {
    const html = render(
      group('g1', true, [group('g2', true, [group('g3', true, [textShape('c')])])])
    )
    expect(textTransform(html)).toBe('scaleX(-1)')
  })

  it('counts only the flipped layers', () => {
    // Two groups, one flipped: the text is still mirrored once.
    const html = render(group('g1', true, [group('g2', false, [textShape('d')])]))
    expect(textTransform(html)).toBe('scaleX(-1)')
  })

  it('combines the axes independently', () => {
    // flipH on the outer group and flipV on the inner one: one mirror per axis.
    const html = render(group('g1', true, [group('g2', false, [textShape('e')], true)]))
    const transform = textTransform(html)
    expect(transform).toContain('scaleX(-1)')
    expect(transform).toContain('scaleY(-1)')
  })

  it('still flips the geometry of the shape itself', () => {
    // Only the text is unmirrored. A line or a shape must still be drawn flipped, which
    // is what baseStyle does on the element box.
    const html = render(group('g', true, [textShape('f')]))
    expect(html).toMatch(/scaleX\(-1\)/)
    // The group box keeps its own flip, independent of the text counter-flip.
    expect(html.split('scaleX(-1)').length - 1).toBeGreaterThanOrEqual(2)
  })
})

describe('1. a cropped picture is positioned with top/left, not margins', () => {
  /**
   * Asserted against rendered markup and against the source. jsdom performs no layout, so
   * it cannot show that the offset lands in the right place — but it can show which
   * property carries the offset, and that is exactly what was wrong.
   */
  const root = resolve(__dirname, '../..')
  const source = readFileSync(resolve(root, 'src/renderer/src/components/PptxElement.tsx'), 'utf8')
  const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')

  function picture(crop?: { left: number; top: number; right: number; bottom: number }): PictureElement {
    return {
      type: 'picture',
      id: 'p',
      rect: { x: 0, y: 0, width: 200, height: 100 },
      src: 'http://pptx.localhost/d/media/a.png',
      crop
    }
  }

  it('uses absolute left/top for the crop offset', () => {
    const html = render(picture({ left: 0.1, top: 0.2, right: 0.1, bottom: 0.2 }))
    expect(html).toMatch(/position:absolute/)
    expect(html).toMatch(/left:-/)
    expect(html).toMatch(/top:-/)
  })

  it('never positions the crop with a margin', () => {
    // The bug: margin-top percentage resolves against the containing block's WIDTH.
    // Scoped to renderPicture, because marginTop legitimately appears in the paragraph
    // styles for space-before and space-after.
    const body = /function renderPicture[\s\S]*?\n}/.exec(code)
    expect(body).not.toBeNull()
    expect(body![0]).not.toMatch(/marginTop/)
    expect(body![0]).not.toMatch(/marginLeft/)
    expect(body![0]).not.toMatch(/margin/)
  })

  it('scales the image by the reciprocal of the kept fraction', () => {
    // Cropping 20% off each side leaves 60%, so the image is drawn at 1/0.6 = 166.67%.
    const html = render(picture({ left: 0.2, top: 0.2, right: 0.2, bottom: 0.2 }))
    expect(html).toMatch(/width:166\.66/)
    expect(html).toMatch(/height:166\.66/)
  })

  it('offsets by the trimmed edge scaled to the drawn size', () => {
    // left = -0.2 * 1.6667 * 100 = -33.33%
    const html = render(picture({ left: 0.2, top: 0.2, right: 0.2, bottom: 0.2 }))
    expect(html).toMatch(/left:-33\.33/)
    expect(html).toMatch(/top:-33\.33/)
  })

  it('keeps a vertical-only crop purely vertical', () => {
    // This is the page 26 case: top and bottom trimmed, left and right untouched. Before
    // the fix the vertical offset was computed against the width and the figure drifted.
    const html = render(picture({ left: 0, top: 0.25, right: 0, bottom: 0.25 }))
    // Untouched horizontally, so no horizontal offset at all.
    expect(html).toMatch(/left:0%/)
    // Trimmed 25% off the top of a 50% kept band, scaled 2x: -0.25 * 2 * 100 = -50%.
    expect(html).toMatch(/top:-50%/)
  })

  it('stretches an uncropped picture with no offset at all', () => {
    // The no-crop path must stay simple: no wrapper, no positioning, objectFit fill.
    const html = render(picture(undefined))
    expect(html).toContain('object-fit:fill')
    expect(html).not.toContain('position:absolute;display:block;object-fit:fill;left')
    expect(html).not.toContain('overflow:hidden')
  })

  it('treats an all-zero crop as no crop', () => {
    // A srcRect of 0/0/0/0 is what PowerPoint writes for an untouched picture.
    const html = render(picture({ left: 0, top: 0, right: 0, bottom: 0 }))
    expect(html).not.toContain('overflow:hidden')
  })

  it('clamps a crop that would leave nothing to draw', () => {
    // left + right = 1 leaves zero width; the reciprocal would be infinite.
    const html = render(picture({ left: 0.5, top: 0, right: 0.5, bottom: 0 }))
    expect(html).not.toContain('Infinity')
    expect(html).not.toContain('NaN')
  })
})
