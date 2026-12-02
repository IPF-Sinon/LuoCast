// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { readSource } from '../helpers/source'
import { parseTextBody } from '../../src/renderer/src/lib/pptx/text'
import { scaleElementTree } from '../../src/renderer/src/lib/pptx/parser'
import { resolveBorder, resolveStyleColors } from '../../src/renderer/src/lib/pptx/fill'
import { parseTheme } from '../../src/renderer/src/lib/pptx/theme'
import { parseXml } from '../../src/renderer/src/lib/pptx/xml'
import type { GroupElement, ShapeElement, SlideElement } from '../../src/renderer/src/lib/pptx/types'
import { loadTheme, parseSlide } from '../../src/renderer/src/lib/pptx/parser'
import { openZipVfs } from '../helpers/zip-vfs'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { strToU8, zipSync } from 'fflate'

/**
 * The five rendering faults found on a real 62 page biology deck.
 *
 * Each of these was invisible in a unit test and obvious on the screen, which is why
 * they are pinned here one root cause at a time.
 */
const theme = parseTheme('')
const W = 'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"'
const A = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"'
const R = 'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"'

/** Every element in a tree, depth first. */
function flatten(els: SlideElement[], out: SlideElement[] = []): SlideElement[] {
  for (const el of els) {
    out.push(el)
    if (el.type === 'group') flatten(el.children, out)
  }
  return out
}

function root(xml: string): Element {
  const doc = parseXml(xml)
  if (!doc) throw new Error('fixture XML did not parse')
  return doc.documentElement
}

describe('1.5a fixed line spacing carries its unit', () => {
  /**
   * <a:lnSpc><a:spcPts val="3000"/> is 30pt absolute.
   *
   * Handing React the bare number 30 makes it a multiple of the font size, so a
   * paragraph renders at 3000% and runs out of its box. That is what moved the red
   * answer cross off the line it belongs to on page 14.
   */
  const txBody = root(
    '<p:txBody ' + W + ' ' + A + '><a:bodyPr/>' +
    '<a:p><a:pPr><a:lnSpc><a:spcPts val="3000"/></a:lnSpc></a:pPr>' +
    '<a:r><a:rPr sz="2800"/><a:t>正文</a:t></a:r></a:p></p:txBody>'
  )

  it('emits a px string, never a bare number', () => {
    const body = parseTextBody(txBody, theme)!
    const lineHeight = body.paragraphs[0].lineHeight
    // 3000 hundredths of a point is 30pt, which is 40px at 96 DPI.
    expect(lineHeight).toBe('40.00px')
    expect(typeof lineHeight).toBe('string')
  })

  it('is not the number the browser would read as a multiplier', () => {
    const body = parseTextBody(txBody, theme)!
    // The regression in one assertion: 30 would mean 30x, not 30px.
    expect(body.paragraphs[0].lineHeight).not.toBe(30)
    expect(body.paragraphs[0].lineHeight).not.toBe(40)
  })

  it('keeps spcPct a unitless multiple, because that is what it means', () => {
    const pct = root(
      '<p:txBody ' + W + ' ' + A + '><a:bodyPr/>' +
      '<a:p><a:pPr><a:lnSpc><a:spcPct val="150000"/></a:lnSpc></a:pPr>' +
      '<a:r><a:t>1.5 倍行距</a:t></a:r></a:p></p:txBody>'
    )
    const lineHeight = parseTextBody(pct, theme)!.paragraphs[0].lineHeight
    expect(typeof lineHeight).toBe('number')
    // 150% of PowerPoint's single spacing. The factor is 1.12, so this is 1.68 — it was
    // 1.56 at the previous 1.04, which fitted the dense pages but sat half a line short on
    // page 59. See SPC_PCT_TO_LINE_HEIGHT for the trade-off; the point of this test is that
    // the value is a bare multiple rather than a length, not the number itself.
    expect(lineHeight).toBeCloseTo(1.68, 3)
  })
})

describe('1.5b the font stack keeps both scripts', () => {
  /**
   * A deck that declares latin="Times New Roman" ea="楷体" wants Times for the
   * Latin letters and 楷体 for the Chinese ones in the same paragraph. Taking only
   * one of the two changed every advance width, so the line broke in the wrong
   * place and the text ran past its box.
   */
  function fontOf(rPrXml: string): string | undefined {
    const txBody = root(
      '<p:txBody ' + W + ' ' + A + '><a:bodyPr/>' +
      '<a:p><a:r>' + rPrXml + '<a:t>文本</a:t></a:r></a:p></p:txBody>'
    )
    return parseTextBody(txBody, theme)!.paragraphs[0].runs[0].fontFamily
  }

  it('names the Latin face first and the East Asian face second', () => {
    const family = fontOf('<a:rPr><a:latin typeface="Times New Roman"/><a:ea typeface="楷体"/></a:rPr>')!
    expect(family).toContain('"Times New Roman"')
    expect(family).toContain('"楷体"')
    // Order is the whole point: CSS tries each character against the list in turn.
    expect(family.indexOf('Times New Roman')).toBeLessThan(family.indexOf('楷体'))
  })

  it('still ends with a CJK fallback so Chinese never renders in a Latin face', () => {
    const family = fontOf('<a:rPr><a:latin typeface="Times New Roman"/><a:ea typeface="楷体"/></a:rPr>')!
    expect(family).toContain('Microsoft YaHei')
  })

  it('uses the East Asian face alone when only that is declared', () => {
    const family = fontOf('<a:rPr><a:ea typeface="宋体"/></a:rPr>')!
    expect(family).toContain('"宋体"')
    expect(family).toContain('Microsoft YaHei')
  })

  it('follows a theme reference for each attribute separately', () => {
    const family = fontOf('<a:rPr><a:latin typeface="+mn-lt"/><a:ea typeface="+mn-ea"/></a:rPr>')!
    expect(family).toContain(theme.fonts.minorLatin)
    expect(family).toContain(theme.fonts.minorEastAsian)
  })
})

describe('1.2 nested groups scale all the way down', () => {
  /**
   * Page 22 of the real deck has fifteen levels of p:grpSp whose chExt is far smaller
   * than the group box. Only the top level was scaled, so the descendants stayed at
   * 0.002px: in the model, invisible on screen.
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

  function group(id: string, rect: { x: number; y: number; width: number; height: number }, children: SlideElement[]): GroupElement {
    return { type: 'group', id, rect, children }
  }

  it('scales the innermost shape, not just the outer group', () => {
    // Two levels: the outer group is 100x100, the inner one 10x10, and the shape
    // inside the inner group is 1x1 at its origin.
    const tree = group('outer', { x: 0, y: 0, width: 100, height: 100 }, [
      group('inner', { x: 0, y: 0, width: 10, height: 10 }, [shape('deep', 1, 2, 3, 4)])
    ])

    const scaled = scaleElementTree(tree, 10, 10) as GroupElement
    const inner = scaled.children[0] as GroupElement
    const deep = inner.children[0]

    // Every level is multiplied, so the shape that was 1x1 is now 10x10 rather than
    // staying at 1x1 inside a group that grew around it.
    expect(deep.rect).toEqual({ x: 10, y: 20, width: 30, height: 40 })
    expect(inner.rect.width).toBe(100)
    expect(scaled.rect.width).toBe(1000)
  })

  it('keeps a deep chain visible instead of collapsing it to nothing', () => {
    // Five levels, each 10x smaller than its parent: the 635x case in miniature.
    let node: SlideElement = shape('leaf', 1, 1, 1, 1)
    for (let i = 0; i < 5; i++) {
      node = group('g' + i, { x: 0, y: 0, width: 10, height: 10 }, [node])
    }
    const scaled = scaleElementTree(node, 100, 100)

    // Walk to the leaf and confirm it grew by the full factor rather than staying put.
    let cursor: SlideElement = scaled
    while (cursor.type === 'group') cursor = cursor.children[0]
    expect(cursor.rect.width).toBe(100)
    expect(cursor.rect.width).toBeGreaterThan(1)
  })

  it('does not scale twice at the top level', () => {
    const single = shape('only', 5, 5, 10, 10)
    const scaled = scaleElementTree(single, 2, 3)
    expect(scaled.rect).toEqual({ x: 10, y: 15, width: 20, height: 30 })
  })
})

describe('1.3 the style reference supplies the theme colour', () => {
  /**
   * <p:style><a:lnRef idx="1"><a:schemeClr val="accent1"/></a:lnRef></p:style>
   * names the line colour without repeating it in a:ln. Reading only a:ln dropped
   * all 17 connectors on page 22.
   */
  const styled = root(
    '<p:cxnSp ' + W + ' ' + A + '><p:style>' +
    '<a:lnRef idx="1"><a:schemeClr val="accent1"/></a:lnRef>' +
    '<a:fillRef idx="0"><a:schemeClr val="accent1"/></a:fillRef>' +
    '</p:style></p:cxnSp>'
  )

  it('reads the stroke colour from lnRef', () => {
    const colors = resolveStyleColors(childStyle(styled), theme)
    expect(colors.stroke).toBe(theme.colors.accent1)
  })

  it('treats idx="0" as no fill', () => {
    const colors = resolveStyleColors(childStyle(styled), theme)
    expect(colors.fill).toBeUndefined()
  })

  it('gives a connector a border from its style alone', () => {
    // The shape has no a:ln at all; without the fallback there is no line to draw.
    const border = resolveBorder(root('<p:spPr ' + W + ' ' + A + '/>'), theme, undefined, theme.colors.accent1)
    expect(border).toBeDefined()
    expect(border!.width).toBe(1)
    expect(border!.paint).toEqual({ kind: 'solid', color: theme.colors.accent1 })
  })

  it('still honours an explicit noFill over the style colour', () => {
    const noLine = root('<p:spPr ' + W + ' ' + A + '><a:ln><a:noFill/></a:ln></p:spPr>')
    expect(resolveBorder(noLine, theme, undefined, theme.colors.accent1)).toBeUndefined()
  })

  it('lets an explicit a:ln colour beat the style colour', () => {
    const explicit = root(
      '<p:spPr ' + W + ' ' + A + '><a:ln w="25400"><a:solidFill><a:srgbClr val="FF0000"/></a:solidFill></a:ln></p:spPr>'
    )
    const border = resolveBorder(explicit, theme, undefined, theme.colors.accent1)
    expect(border!.paint).toEqual({ kind: 'solid', color: '#ff0000' })
  })

  it('reads arrowheads and ignores type="none"', () => {
    const withArrows = root(
      '<p:spPr ' + W + ' ' + A + '><a:ln w="12700">' +
      '<a:solidFill><a:srgbClr val="0000FF"/></a:solidFill>' +
      '<a:headEnd type="oval"/><a:tailEnd type="triangle"/></a:ln></p:spPr>'
    )
    const border = resolveBorder(withArrows, theme)
    expect(border!.head).toBe('oval')
    expect(border!.tail).toBe('triangle')

    const none = root(
      '<p:spPr ' + W + ' ' + A + '><a:ln><a:solidFill><a:srgbClr val="000000"/></a:solidFill>' +
      '<a:tailEnd type="none"/></a:ln></p:spPr>'
    )
    expect(resolveBorder(none, theme)!.tail).toBeUndefined()
  })

  /** The p:style element of the fixture above. */
  function childStyle(el: Element): Element | null {
    const list = el.childNodes
    for (let i = 0; i < list.length; i++) {
      const node = list[i] as Element
      if (node.nodeType === 1 && (node.localName || '').endsWith('style')) return node
    }
    return null
  }
})

describe('1.4 and 1.1 are CSS and markup rules, asserted against the source', () => {
  /**
   * These two cannot be observed in jsdom: it computes no layout, so a clipping
   * element and an overflowing one both measure 0x0. They are asserted against the
   * source with comments stripped, so the test cannot pass on its own prose.
   */
  const css = readSource('src/renderer/src/styles/pptx.css')
  const cssCode = css.replace(/\/\*[\s\S]*?\*\//g, '')
  const component = readSource('src/renderer/src/components/PptxElement.tsx')
  const componentCode = component.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')

  it('never clips a text box, because PowerPoint grows it instead', () => {
    const block = /\.pptx-text\s*\{([^}]*)\}/.exec(cssCode)
    expect(block).not.toBeNull()
    expect(block![1]).toMatch(/overflow:\s*visible/)
    expect(block![1]).not.toMatch(/overflow:\s*hidden/)
  })

  it('does not hardcode white-space on a paragraph or a run', () => {
    // wrap="none" is used by 35 pages; pre-wrap anywhere overrode it.
    const para = /\.pptx-para\s*\{([^}]*)\}/.exec(cssCode)
    expect(para).not.toBeNull()
    expect(para![1]).toMatch(/white-space:\s*inherit/)
    expect(para![1]).not.toMatch(/white-space:\s*pre-wrap/)
    expect(componentCode).not.toMatch(/whiteSpace:\s*'pre-wrap'/)
  })

  it('lets the text body decide wrapping from a:bodyPr@wrap', () => {
    expect(componentCode).toMatch(/whiteSpace:\s*body\.wrap\s*\?\s*'pre-wrap'\s*:\s*'pre'/)
  })

  it('stretches a picture instead of cropping it to cover', () => {
    // <a:stretch><a:fillRect/> is what an uncropped picture means.
    expect(componentCode).not.toMatch(/objectFit:\s*'cover'/)
    expect(componentCode).toMatch(/objectFit:\s*'fill'/)
  })

  it('positions a crop by an offset rather than a symmetric clip', () => {
    // clipPath with transformOrigin:center moved a left-only crop down and right.
    //
    // The offset was originally a pair of percentage margins. That was wrong for the
    // vertical axis — a percentage margin resolves against the containing block's WIDTH
    // (CSS 2.1 §8.3) — so it is now absolute left/top, whose percentages each resolve
    // against the matching axis. See pptx-crop-flip.test.ts for the positioning itself.
    expect(componentCode).not.toMatch(/transformOrigin:\s*'center'[^\n]*crop/)
    expect(componentCode).toMatch(/left:\s*-crop\.left/)
    expect(componentCode).toMatch(/top:\s*-crop\.top/)
    expect(componentCode).not.toMatch(/marginTop:\s*-crop/)
  })
})
describe('the five fixes through the real slide parser', () => {
  /**
   * One synthetic slide carrying every shape the fixes touch.
   *
   * The unit tests above prove each piece in isolation; this proves the pieces are
   * actually wired into parseSlide. The fixture deck has no connectors, pictures or
   * nested groups, so without this nothing would catch a parser that stopped
   * calling them.
   */
  it('scales a nested group, colours a styled connector, and keeps a crop', async () => {
    const emu = (px: number): number => Math.round(px * 9525)
    const slideXml =
      '<p:sld ' + W + ' ' + A + '><p:cSld><p:spTree>' +
      // Outer group: a 200px box over a 10px child extent, so the scale is 20x.
      '<p:grpSp><p:nvGrpSpPr><p:cNvPr id="10" name="outer"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>' +
      '<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="' + emu(200) + '" cy="' + emu(200) + '"/>' +
      '<a:chOff x="0" y="0"/><a:chExt cx="' + emu(10) + '" cy="' + emu(10) + '"/></a:xfrm></p:grpSpPr>' +
      // Inner group, itself 5px, holding a 2px shape.
      '<p:grpSp><p:nvGrpSpPr><p:cNvPr id="11" name="inner"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>' +
      '<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="' + emu(5) + '" cy="' + emu(5) + '"/>' +
      '<a:chOff x="0" y="0"/><a:chExt cx="' + emu(5) + '" cy="' + emu(5) + '"/></a:xfrm></p:grpSpPr>' +
      '<p:sp><p:nvSpPr><p:cNvPr id="12" name="deep"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>' +
      '<p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="' + emu(2) + '" cy="' + emu(2) + '"/></a:xfrm>' +
      '<a:prstGeom prst="rect"/><a:solidFill><a:srgbClr val="FF0000"/></a:solidFill></p:spPr></p:sp>' +
      '</p:grpSp></p:grpSp>' +
      // A connector with no a:ln at all: its colour is only in p:style.
      '<p:cxnSp><p:nvCxnSpPr><p:cNvPr id="20" name="line"/><p:cNvCxnSpPr/><p:nvPr/></p:nvCxnSpPr>' +
      '<p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="' + emu(100) + '" cy="0"/></a:xfrm>' +
      '<a:prstGeom prst="straightConnector1"/></p:spPr>' +
      '<p:style><a:lnRef idx="1"><a:schemeClr val="accent1"/></a:lnRef>' +
      '<a:fillRef idx="0"><a:schemeClr val="accent1"/></a:fillRef></p:style></p:cxnSp>' +
      // A picture cropped 10% off its left edge only.
      '<p:pic><p:nvPicPr><p:cNvPr id="30" name="pic"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr>' +
      '<p:blipFill><a:blip r:embed="rId9" ' + R + '/>' +
      '<a:srcRect l="10000" t="0" r="0" b="0"/><a:stretch><a:fillRect/></a:stretch></p:blipFill>' +
      '<p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="' + emu(50) + '" cy="' + emu(50) + '"/></a:xfrm>' +
      '<a:prstGeom prst="rect"/></p:spPr></p:pic>' +
      '</p:spTree></p:cSld></p:sld>'

    const files: Record<string, Uint8Array> = {
      '[Content_Types].xml': strToU8(
        '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>'
      ),
      'ppt/slides/slide1.xml': strToU8(slideXml),
      'ppt/slides/_rels/slide1.xml.rels': strToU8(
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/a.png"/>' +
        '</Relationships>'
      )
    }

    const scratch = join(process.cwd(), '.cache', 'test-scratch', 'render-fixes')
    mkdirSync(scratch, { recursive: true })
    const path = join(scratch, 'synthetic.pptx')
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

      // 1.2: the shape two groups deep grew by the full 20x, not by 5/10 of it.
      const deep = all.find((el) => el.id === '12')!
      expect(deep.rect.width).toBeCloseTo(40, 1)
      expect(deep.rect.height).toBeCloseTo(40, 1)

      // 1.3: a connector that states no a:ln still gets accent1 from lnRef.
      const line = all.find((el) => el.id === '20')!
      expect(line.type).toBe('shape')
      const border = line.type === 'shape' ? line.border : undefined
      expect(border).toBeDefined()
      expect(border!.paint).toEqual({ kind: 'solid', color: theme.colors.accent1 })

      // 1.1: the asymmetric crop survives parsing as an asymmetric crop.
      const pic = all.find((el) => el.id === '30')!
      expect(pic.type).toBe('picture')
      const crop = pic.type === 'picture' ? pic.crop : undefined
      expect(crop!.left).toBeCloseTo(0.1, 5)
      expect(crop!.top).toBe(0)
      expect(crop!.right).toBe(0)
      expect(crop!.bottom).toBe(0)
    } finally {
      vfs.close()
    }
  })
})
