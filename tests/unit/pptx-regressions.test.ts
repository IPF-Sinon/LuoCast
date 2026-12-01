// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { scaleElementTree } from '../../src/renderer/src/lib/pptx/parser'
import { resolveGeometry } from '../../src/renderer/src/lib/pptx/fill'
import type { GroupElement, ShapeElement, SlideElement } from '../../src/renderer/src/lib/pptx/types'
import { loadTheme, parseSlide } from '../../src/renderer/src/lib/pptx/parser'
import { openZipVfs } from '../helpers/zip-vfs'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { strToU8, zipSync } from 'fflate'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { PptxElement } from '../../src/renderer/src/components/PptxElement'
import type { ArrowDirection } from '../../src/renderer/src/lib/pptx/types'

const W = 'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"'
const A = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"'

/** Every element in a tree, depth first. */
function flatten(els: SlideElement[], out: SlideElement[] = []): SlideElement[] {
  for (const el of els) {
    out.push(el)
    if (el.type === 'group') flatten(el.children, out)
  }
  return out
}

/**
 * Three regressions found after the first round of pptx fixes.
 *
 * All three were introduced by that round, and all three are the kind of fault that
 * only shows up on a real deck: a group that flies off the canvas, a two-headed arrow
 * drawn with one head, and annotations lost on a cancelled exit.
 */

function shape(id: string, x: number, y: number, w: number, h: number): ShapeElement {
  return {
    type: 'shape',
    id,
    rect: { x, y, width: w, height: h },
    geometry: { kind: 'rect' },
    fill: { kind: 'solid', color: '#fff' }
  }
}

function group(
  id: string,
  rect: { x: number; y: number; width: number; height: number },
  children: SlideElement[]
): GroupElement {
  return { type: 'group', id, rect, children }
}

describe('1. a nested group is offset once, not once per level', () => {
  /**
   * The bug: translateElement recursed, so a descendant two groups deep had the
   * parent chOff subtracted twice, and the scale then multiplied that error.
   *
   * Modelled on page 22, where chOff was large and the scale 635x: the diagram left
   * the canvas entirely. Page 21 collapsed its right-hand figure onto (0, 0).
   */

  it('moves a descendant by one offset, not two', () => {
    const tree = group('outer', { x: 0, y: 0, width: 200, height: 200 }, [
      group('inner', { x: 100, y: 100, width: 50, height: 50 }, [shape('leaf', 10, 10, 5, 5)])
    ])

    const scaled = scaleElementTree(tree, 2, 2) as GroupElement
    const inner = scaled.children[0] as GroupElement
    const leaf = inner.children[0]

    expect(leaf.rect).toEqual({ x: 20, y: 20, width: 10, height: 10 })
  })

  it('keeps a deep chain inside its parent box', () => {
    let node: SlideElement = shape('leaf', 5, 5, 10, 10)
    for (let i = 0; i < 5; i++) {
      node = group('g' + i, { x: 0, y: 0, width: 100, height: 100 }, [node])
    }
    const scaled = scaleElementTree(node, 1.5, 1.5)

    let cursor: SlideElement = scaled
    while (cursor.type === 'group') cursor = cursor.children[0]
    expect(cursor.rect.x).toBeCloseTo(7.5, 5)
    expect(cursor.rect.y).toBeCloseTo(7.5, 5)
  })
})

describe('2. each arrow preset points the way it says', () => {
  /**
   * Every name containing arrow used to become one right-pointing outline, so the
   * yellow leftRightArrow on pages 21 and 22 rendered with a single head.
   */
  const rect = { width: 100, height: 50 }

  function directionOf(preset: string): string {
    const geometry = resolveGeometry(preset, rect)
    if (geometry.kind !== 'arrow') throw new Error(preset + ' is not an arrow')
    return geometry.direction
  }

  it('gives leftRightArrow its own direction', () => {
    expect(directionOf('leftRightArrow')).toBe('leftRight')
  })

  it('gets the four single-headed directions right', () => {
    expect(directionOf('rightArrow')).toBe('right')
    expect(directionOf('leftArrow')).toBe('left')
    expect(directionOf('upArrow')).toBe('up')
    expect(directionOf('downArrow')).toBe('down')
  })

  it('handles the two-axis presets', () => {
    expect(directionOf('upDownArrow')).toBe('upDown')
    expect(directionOf('quadArrow')).toBe('quad')
  })

  it('is not fooled by case, since prstGeom@prst is lower case in the XML', () => {
    expect(directionOf('leftrightarrow')).toBe('leftRight')
    expect(directionOf('LEFTRIGHTARROW')).toBe('leftRight')
  })

  it('still renders an unmodelled arrow rather than dropping it', () => {
    expect(directionOf('someFutureArrow')).toBe('right')
  })
})
describe('1. the double offset through the real parser', () => {
  /**
   * The unit tests above can only prove scaleElementTree is right; the bug was in
   * parseGroup's offset step. This builds a deck with a nested group whose chOff is
   * non-zero and asserts where the innermost shape lands after a large scale.
   *
   * Page 22 in miniature: chOff (100,100), a 635x factor. With the recursion the
   * shape ended up at a negative coordinate far outside the slide.
   */
  it('keeps the innermost shape inside the group box when chOff is not zero', async () => {
    const emu = (px: number): number => Math.round(px * 9525)
    const slideXml =
      '<p:sld ' + W + ' ' + A + '><p:cSld><p:spTree>' +
      // Outer group: a 200x200 box whose child space starts at (100,100) and is
      // only 20x20, so the scale is 10x.
      '<p:grpSp><p:nvGrpSpPr><p:cNvPr id="10" name="outer"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>' +
      '<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="' + emu(200) + '" cy="' + emu(200) + '"/>' +
      '<a:chOff x="' + emu(100) + '" y="' + emu(100) + '"/><a:chExt cx="' + emu(20) + '" cy="' + emu(20) + '"/></a:xfrm></p:grpSpPr>' +
      // Inner group sits at (110,110) in the outer child space, is 10x10, and holds
      // a 2x2 shape at (1,1) in its own space.
      '<p:grpSp><p:nvGrpSpPr><p:cNvPr id="11" name="inner"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>' +
      '<p:grpSpPr><a:xfrm><a:off x="' + emu(110) + '" y="' + emu(110) + '"/><a:ext cx="' + emu(10) + '" cy="' + emu(10) + '"/>' +
      '<a:chOff x="0" y="0"/><a:chExt cx="' + emu(10) + '" cy="' + emu(10) + '"/></a:xfrm></p:grpSpPr>' +
      '<p:sp><p:nvSpPr><p:cNvPr id="12" name="deep"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>' +
      '<p:spPr><a:xfrm><a:off x="' + emu(1) + '" y="' + emu(1) + '"/><a:ext cx="' + emu(2) + '" cy="' + emu(2) + '"/></a:xfrm>' +
      '<a:prstGeom prst="rect"/><a:solidFill><a:srgbClr val="FF0000"/></a:solidFill></p:spPr></p:sp>' +
      '</p:grpSp></p:grpSp>' +
      '</p:spTree></p:cSld></p:sld>'

    const files: Record<string, Uint8Array> = {
      '[Content_Types].xml': strToU8(
        '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>'
      ),
      'ppt/slides/slide1.xml': strToU8(slideXml)
    }
    const scratch = join(process.cwd(), '.cache', 'test-scratch', 'pptx-regressions')
    mkdirSync(scratch, { recursive: true })
    const path = join(scratch, 'nested.pptx')
    writeFileSync(path, Buffer.from(zipSync(files)))

    const vfs = openZipVfs(path)
    try {
      const readText = async (part: string): Promise<string | null> => vfs.readText(part)
      const theme = await loadTheme({ readText, themePaths: [] })
      const slide = await parseSlide(
        {
          deckId: 'x',
          theme,
          readText,
          pptxUrl: (id: string, part: string) => 'http://pptx.localhost/' + id + '/' + part,
          slideSize: { width: 960, height: 540 }
        },
        'ppt/slides/slide1.xml',
        0
      )

      const all = flatten(slide!.elements)
      const deep = all.find((el) => el.id === '12')!

      // The inner group sits at (110,110) in a space starting at (100,100), so one
      // offset puts it at (10,10) — scaled 10x, (100,100). Its own child space starts
      // at (0,0), so the 2x2 shape at (1,1) is untouched by any offset and becomes
      // 20x20 at (10,10).
      expect(deep.rect.width).toBeCloseTo(20, 1)
      expect(deep.rect.height).toBeCloseTo(20, 1)
      expect(deep.rect.x).toBeCloseTo(10, 1)
      expect(deep.rect.y).toBeCloseTo(10, 1)

      // The regression: recursing subtracted the outer chOff from this shape as well,
      // landing it at (1 - 100) * 10 = -990 — off the slide, which is exactly what
      // happened to the diagrams on pages 21 and 22.
      expect(deep.rect.x).toBeGreaterThanOrEqual(0)
      expect(deep.rect.y).toBeGreaterThanOrEqual(0)
    } finally {
      vfs.close()
    }
  })
})
describe('2. the rendered outline matches the direction', () => {
  /**
   * Asserted against real rendered markup, not the mapping table: knowing that
   * leftRightArrow maps to 'leftRight' says nothing about whether the clip path for
   * it actually has two heads.
   */
  function clipOf(direction: ArrowDirection): string {
    const el = createElement(PptxElement, {
      element: {
        type: 'shape' as const,
        id: 'a',
        rect: { x: 0, y: 0, width: 100, height: 50 },
        geometry: { kind: 'arrow' as const, direction },
        fill: { kind: 'solid' as const, color: '#fc0' }
      },
      visible: true,
      showAll: true
    })
    const html = renderToStaticMarkup(el)
    const match = /clip-path:\s*([^;"]+)/.exec(html)
    if (!match) throw new Error('no clip path rendered for ' + direction)
    return match[1]
  }

  /** Count the points in a polygon() value. */
  function pointCount(clip: string): number {
    return (clip.match(/%/g) ?? []).length / 2
  }

  it('draws a two-headed arrow with more points than a one-headed one', () => {
    // A single head is 7 points; a head at each end is 10.
    expect(pointCount(clipOf('right'))).toBe(7)
    expect(pointCount(clipOf('leftRight'))).toBe(10)
  })

  it('puts the leftRightArrow heads on both the left and right edges', () => {
    const clip = clipOf('leftRight')
    // The apex of each head sits on the vertical centre line, at x=0 and x=100.
    expect(clip).toContain('0% 50%')
    expect(clip).toContain('100% 50%')
  })

  it('keeps the single right arrow exactly as it was', () => {
    // Regression guard: fixing the other directions must not change this one.
    expect(clipOf('right')).toBe(
      'polygon(0% 25%, 60% 25%, 60% 0%, 100% 50%, 60% 100%, 60% 75%, 0% 75%)'
    )
  })

  it('mirrors left against right', () => {
    const right = clipOf('right')
    const left = clipOf('left')
    expect(left).not.toBe(right)
    // Both are 7 points, and each apex is on the opposite edge.
    expect(pointCount(left)).toBe(pointCount(right))
    expect(left).toContain('0% 50%')
    expect(right).toContain('100% 50%')
  })

  it('draws the vertical arrows along the vertical axis', () => {
    // A down arrow's apex is at the bottom centre; an up arrow's at the top centre.
    expect(clipOf('down')).toContain('50% 100%')
    expect(clipOf('up')).toContain('50% 0%')
  })
})
