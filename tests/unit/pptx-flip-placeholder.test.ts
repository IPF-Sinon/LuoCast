// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { loadTheme, parseSlide } from '../../src/renderer/src/lib/pptx/parser'
import type { SlideElement } from '../../src/renderer/src/lib/pptx/types'

/**
 * Two parser root causes, asserted against the parse result rather than a rendered box.
 *
 * Both are cases where a shape silently disappeared: a mirrored group that came out
 * unmirrored, and a placeholder with no box that was dropped before the inheritance pass
 * could give it one. Neither throws, so the only way to catch a regression is to look at
 * what the parser produced.
 */

/** A slide whose XML is exactly what the test wants to exercise. */
async function parse(xml: string, extras: Record<string, string> = {}) {
  const theme = await loadTheme({
    readText: async () => null,
    themePaths: []
  })
  const parts: Record<string, string> = { 'ppt/slides/slide1.xml': xml, ...extras }
  const readText = async (p: string): Promise<string | null> => parts[p] ?? null
  return parseSlide(
    {
      deckId: 'aaaaaaaaaaaa',
      theme,
      readText,
      pptxUrl: (id: string, part: string) => 'http://pptx.localhost/' + id + '/' + part,
      slideSize: { width: 1280, height: 720 }
    },
    'ppt/slides/slide1.xml',
    0
  )
}

function wrap(shapes: string): string {
  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"' +
    ' xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"' +
    ' xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
    '<p:cSld><p:spTree>' +
    '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>' +
    '<p:grpSpPr/>' +
    shapes +
    '</p:spTree></p:cSld></p:sld>'
  )
}

/** A group holding one child rectangle, with the given xfrm attributes. */
function groupWith(attrs: string): string {
  return (
    '<p:grpSp>' +
    '<p:nvGrpSpPr><p:cNvPr id="10" name="Group 10"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>' +
    '<p:grpSpPr><a:xfrm ' + attrs + '>' +
    '<a:off x="914400" y="457200"/><a:ext cx="1828800" cy="914400"/>' +
    '<a:chOff x="0" y="0"/><a:chExt cx="1828800" cy="914400"/>' +
    '</a:xfrm></p:grpSpPr>' +
    '<p:sp>' +
    '<p:nvSpPr><p:cNvPr id="11" name="Child"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>' +
    '<p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="914400" cy="457200"/></a:xfrm>' +
    '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>' +
    '</p:sp>' +
    '</p:grpSp>'
  )
}

describe('a mirrored group', () => {
  it('carries flipH through the parser', async () => {
    // The bug: parsePicture and parseShape passed the flip, parseGroup did not, so a
    // mirrored group parsed as an ordinary one and every figure built from mirrored
    // halves came out reversed.
    const slide = await parse(wrap(groupWith('flipH="1"')))
    expect(slide).not.toBeNull()
    const group = slide!.elements.find((el) => el.type === 'group')
    expect(group).toBeDefined()
    expect(group!.flipH).toBe(true)
    expect(group!.flipV).toBe(false)
  })

  it('carries flipV through the parser', async () => {
    const slide = await parse(wrap(groupWith('flipV="1"')))
    const group = slide!.elements.find((el) => el.type === 'group')
    expect(group!.flipV).toBe(true)
    expect(group!.flipH).toBe(false)
  })

  it('carries both at once', async () => {
    const slide = await parse(wrap(groupWith('flipH="1" flipV="1"')))
    const group = slide!.elements.find((el) => el.type === 'group')
    expect(group!.flipH).toBe(true)
    expect(group!.flipV).toBe(true)
  })

  it('leaves an unmirrored group alone', async () => {
    const slide = await parse(wrap(groupWith('')))
    const group = slide!.elements.find((el) => el.type === 'group')
    expect(group!.flipH).toBe(false)
    expect(group!.flipV).toBe(false)
  })

  it('does not flip the children individually', async () => {
    // The flip belongs to the group's own coordinate space. A child that also carried
    // flipH would be mirrored twice and end up the way it started.
    const slide = await parse(wrap(groupWith('flipH="1"')))
    const group = slide!.elements.find((el) => el.type === 'group')
    const kids = (group as { children: SlideElement[] }).children
    expect(kids.length).toBeGreaterThan(0)
    for (const kid of kids) {
      expect(kid.flipH ?? false).toBe(false)
      expect(kid.flipV ?? false).toBe(false)
    }
  })
})

describe('a placeholder with no xfrm', () => {
  it('is kept rather than dropped', async () => {
    // The bug: parseShape returned null the moment there was no xfrm, so a title that
    // only says "I am the title" never reached the pass that gives it the layout's box.
    const slide = await parse(
      wrap(
        '<p:sp>' +
        '<p:nvSpPr><p:cNvPr id="20" name="Title"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>' +
        '<p:spPr/>' +
        '<p:txBody><a:bodyPr/><a:p><a:r><a:t>Cover</a:t></a:r></a:p></p:txBody>' +
        '</p:sp>'
      )
    )
    const shape = slide!.elements.find((el) => el.id === '20')
    expect(shape).toBeDefined()
    expect(shape!.type).toBe('shape')
  })

  it('inherits its box from the layout when one is provided', async () => {
    // The layout states the title's real geometry; the slide states none. Without the
    // fix the shape never existed, so there was nothing to fill in.
    const slideXml = wrap(
      '<p:sp>' +
      '<p:nvSpPr><p:cNvPr id="20" name="Title"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>' +
      '<p:spPr/>' +
      '<p:txBody><a:bodyPr/><a:p><a:r><a:t>Cover</a:t></a:r></a:p></p:txBody>' +
      '</p:sp>'
    )
    const layoutXml =
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<p:sldLayout xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"' +
      ' xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">' +
      '<p:cSld><p:spTree>' +
      '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>' +
      '<p:grpSpPr/>' +
      '<p:sp>' +
      '<p:nvSpPr><p:cNvPr id="2" name="Title Placeholder"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>' +
      '<p:spPr><a:xfrm><a:off x="914400" y="914400"/><a:ext cx="7315200" cy="1371600"/></a:xfrm></p:spPr>' +
      '</p:sp>' +
      '</p:spTree></p:cSld></p:sldLayout>'
    const relsXml =
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>' +
      '</Relationships>'
    const slide = await parse(slideXml, {
      'ppt/slides/_rels/slide1.xml.rels': relsXml,
      'ppt/slideLayouts/slideLayout1.xml': layoutXml
    })
    const shape = slide!.elements.find((el) => el.id === '20')
    expect(shape).toBeDefined()
    // The layout's box, not the zero marker.
    expect(shape!.rect.width).toBeGreaterThan(0)
    expect(shape!.rect.height).toBeGreaterThan(0)
  })

  it('still drops a shape with neither xfrm nor placeholder', async () => {
    // A genuinely empty element. Keeping these would put invisible boxes on every slide
    // and inflate the element count the renderer walks.
    const slide = await parse(
      wrap(
        '<p:sp>' +
        '<p:nvSpPr><p:cNvPr id="30" name="Empty"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>' +
        '<p:spPr/>' +
        '</p:sp>'
      )
    )
    const shape = slide!.elements.find((el) => el.id === '30')
    expect(shape).toBeUndefined()
  })
})
