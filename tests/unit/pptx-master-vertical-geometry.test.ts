// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { strToU8, zipSync } from 'fflate'
import { parseTextBody } from '../../src/renderer/src/lib/pptx/text'
import { resolveGeometry } from '../../src/renderer/src/lib/pptx/fill'
import { loadTheme, parseSlide } from '../../src/renderer/src/lib/pptx/parser'
import { parseTheme } from '../../src/renderer/src/lib/pptx/theme'
import { parseXml } from '../../src/renderer/src/lib/pptx/xml'
import { bentConnectorPath, MULTIPLY_CLIP } from '../../src/renderer/src/components/PptxElement'
import type { SlideElement } from '../../src/renderer/src/lib/pptx/types'
import { openZipVfs } from '../helpers/zip-vfs'

/**
 * Root causes 4, 6 and 7 from the deck review.
 *
 * Each one is a thing that renders as the wrong shape rather than as nothing, which is
 * why none of them showed up as a missing-element test: a decorative band that is absent
 * looks like a design choice, a vertical poem laid out horizontally looks like a font
 * problem, and a multiply sign drawn as a filled rectangle looks like an image that failed
 * to load.
 */
const theme = parseTheme('')
const W = 'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"'
const A = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"'

function root(xml: string): Element {
  const doc = parseXml(xml)
  if (!doc) throw new Error('fixture XML did not parse')
  return doc.documentElement
}

describe('6. vertical text', () => {
  const body = (vert: string): ReturnType<typeof parseTextBody> =>
    parseTextBody(
      root(
        '<p:txBody ' + W + ' ' + A + '><a:bodyPr vert="' + vert + '"/>' +
          '<a:p><a:r><a:t>静夜思</a:t></a:r></a:p></p:txBody>'
      ),
      theme
    )

  it('marks eaVert as vertical', () => {
    expect(body('eaVert')!.vertical).toBe(true)
  })

  it('marks the other vertical modes as vertical too', () => {
    // They differ only in how Latin text is rotated inside its column, which this
    // renderer does not reproduce. The direction is the part that matters.
    for (const mode of ['vert', 'mongolianVert', 'wordArtVert', 'vert270']) {
      expect(body(mode)!.vertical, mode).toBe(true)
    }
  })

  it('leaves ordinary horizontal text alone', () => {
    expect(body('horz').vertical).toBeUndefined()
  })

  it('treats a missing vert as horizontal', () => {
    // Every slide in a deck without vertical text states no vert at all, so a truthy
    // default here would set writing-mode on the whole deck.
    const noVert = parseTextBody(
      root('<p:txBody ' + W + ' ' + A + '><a:bodyPr/>' + '<a:p><a:r><a:t>横排</a:t></a:r></a:p></p:txBody>'),
      theme
    )
    expect(noVert!.vertical).toBeUndefined()
  })
})

describe('7a. mathMultiply', () => {
  it('is its own geometry, not a rectangle', () => {
    // Falling through to 'unknown' meant a rectangle, which is a solid slab over whatever
    // the sign was drawn on top of.
    expect(resolveGeometry('mathMultiply', { width: 40, height: 40 })).toEqual({ kind: 'multiply' })
  })

  it('clips to a twelve point outline', () => {
    // Four points at the ends of the two arms, eight where they cross. Twelve is the
    // number the shape needs: fewer and the cross has no waist.
    const points = MULTIPLY_CLIP.replace(/^polygon\(/, '').replace(/\)$/, '').split(',')
    expect(points).toHaveLength(12)
  })

  it('leaves the four corners of the box empty', () => {
    // The whole point of the outline: a multiply sign sits over artwork, and the corners
    // of its box have to stay transparent or it is a rectangle with a cross drawn on it.
    // Compared as coordinate pairs, not substrings — "20% 0%" contains "0% 0%".
    const points = MULTIPLY_CLIP.replace(/^polygon\(/, '').replace(/\)$/, '').split(', ').map((p) => p.trim())
    const corners = ['0% 0%', '100% 0%', '0% 100%', '100% 100%']
    for (const corner of corners) expect(points, corner).not.toContain(corner)
    // ...while still reaching all four edges, so the arms are full length.
    expect(points).toContain('20% 0%')
    expect(points).toContain('100% 20%')
    expect(points).toContain('80% 100%')
    expect(points).toContain('0% 80%')
  })
})

describe('7b. bentConnector3', () => {
  it('is a bent connector, not a straight line', () => {
    expect(resolveGeometry('bentConnector3', { width: 100, height: 0 })).toEqual({
      kind: 'bentConnector',
      vertical: false
    })
  })

  it('turns about the axis the connector travels along', () => {
    // A box wider than it is tall is a connector running left to right that steps
    // halfway; a taller one runs top to bottom and steps sideways.
    expect(resolveGeometry('bentConnector3', { width: 200, height: 20 })).toEqual({
      kind: 'bentConnector',
      vertical: false
    })
    expect(resolveGeometry('bentConnector3', { width: 20, height: 200 })).toEqual({
      kind: 'bentConnector',
      vertical: true
    })
  })

  it('covers the other elbow presets too', () => {
    for (const name of ['bentConnector2', 'bentConnector3', 'bentConnector4', 'bentConnector5']) {
      expect(resolveGeometry(name, { width: 100, height: 10 }).kind, name).toBe('bentConnector')
    }
  })

  it('draws a path with one corner, not a diagonal', () => {
    // A horizontal connector: along the top, down the middle, along the bottom.
    expect(bentConnectorPath(false)).toBe('M 0 0 L 50 0 L 50 100 L 100 100')
    // A vertical one: down the left, across the middle, down the right.
    expect(bentConnectorPath(true)).toBe('M 0 0 L 0 50 L 100 50 L 100 100')
  })

  it('is not the straight-line path it used to fall back to', () => {
    // The old behaviour drew corner to corner, which is a different shape.
    expect(bentConnectorPath(false)).not.toBe('M 0 0 L 100 100')
  })

  it('leaves flipH and flipV to the element box', () => {
    // baseStyle already applies them as a CSS scale. Folding them into the path as well
    // would mirror the elbow twice and leave it pointing the original way.
    expect(bentConnectorPath(true)).not.toContain('scale')
    expect(bentConnectorPath(false)).not.toContain('scale')
  })
})

describe('4. master and layout decoration', () => {
  const emu = (px: number): number => Math.round(px * 9525)

  /** A deck with a master band, a layout rule, and a slide of its own. */
  async function parseDeck(slideAttrs: string): Promise<SlideElement[]> {
    const shape = (id: number, name: string, y: number, ph: string): string =>
      '<p:sp><p:nvSpPr><p:cNvPr id="' + id + '" name="' + name + '"/><p:cNvSpPr/><p:nvPr>' +
      ph +
      '</p:nvPr></p:nvSpPr>' +
      '<p:spPr><a:xfrm><a:off x="0" y="' + emu(y) + '"/><a:ext cx="' + emu(100) + '" cy="' + emu(10) + '"/></a:xfrm>' +
      '<a:prstGeom prst="rect"/><a:solidFill><a:srgbClr val="CCCCCC"/></a:solidFill></p:spPr></p:sp>'

    const slideXml =
      '<p:sld ' + W + ' ' + A + ' ' + slideAttrs + '><p:cSld><p:spTree>' +
      '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>' +
      '<p:grpSpPr/>' +
      shape(100, 'slide-own', 300, '') +
      '</p:spTree></p:cSld></p:sld>'

    const layoutXml =
      '<p:sldLayout ' + W + ' ' + A + '><p:cSld name="L1"><p:spTree>' +
      '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>' +
      '<p:grpSpPr/>' +
      shape(200, 'layout-rule', 200, '') +
      shape(201, 'layout-ph', 210, '<p:ph type="body" idx="1"/>') +
      '</p:spTree></p:cSld></p:sldLayout>'

    const masterXml =
      '<p:sldMaster ' + W + ' ' + A + '><p:cSld><p:spTree>' +
      '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>' +
      '<p:grpSpPr/>' +
      shape(300, 'master-band', 0, '') +
      shape(301, 'master-ph', 10, '<p:ph type="title"/>') +
      '</p:spTree></p:cSld></p:sldMaster>'

    const files: Record<string, Uint8Array> = {
      '[Content_Types].xml': strToU8(
        '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>'
      ),
      'ppt/slides/slide1.xml': strToU8(slideXml),
      'ppt/slides/_rels/slide1.xml.rels': strToU8(
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
          '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>' +
          '</Relationships>'
      ),
      'ppt/slideLayouts/slideLayout1.xml': strToU8(layoutXml),
      'ppt/slideLayouts/_rels/slideLayout1.xml.rels': strToU8(
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
          '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="../slideMasters/slideMaster1.xml"/>' +
          '</Relationships>'
      ),
      'ppt/slideMasters/slideMaster1.xml': strToU8(masterXml),
      'ppt/slideMasters/_rels/slideMaster1.xml.rels': strToU8(
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>'
      )
    }

    const scratch = join(process.cwd(), '.cache', 'test-scratch', 'master-decoration')
    mkdirSync(scratch, { recursive: true })
    const path = join(scratch, 'master-' + (slideAttrs.includes('0') ? 'off' : 'on') + '.pptx')
    writeFileSync(path, Buffer.from(zipSync(files)))

    const vfs = openZipVfs(path)
    const readText = async (part: string): Promise<string | null> => vfs.readText(part)
    const loadedTheme = await loadTheme({ readText, themePaths: [] })
    const slide = await parseSlide(
      {
        deckId: 'x',
        theme: loadedTheme,
        readText,
        pptxUrl: (id: string, part: string) => 'http://pptx.localhost/' + id + '/' + part,
        slideSize: { width: 960, height: 540 }
      },
      'ppt/slides/slide1.xml',
      0
    )
    return slide!.elements
  }

  it('draws the master band and the layout rule behind the slide', async () => {
    const els = await parseDeck('')
    const names = els.map((el) => el.name)

    expect(names).toContain('master-band')
    expect(names).toContain('layout-rule')
    expect(names).toContain('slide-own')
  })

  it('puts the master first, then the layout, then the slide', async () => {
    // Draw order is the whole fix: decoration is painted underneath, and the more
    // specific level sits above the more general one.
    const els = await parseDeck('')
    const order = els
      .map((el) => el.name)
      .filter((n) => n === 'master-band' || n === 'layout-rule' || n === 'slide-own')
    expect(order).toEqual(['master-band', 'layout-rule', 'slide-own'])
  })

  it('skips the placeholders at both levels', async () => {
    // A placeholder is a hole the slide fills, not decoration. Drawing it as well would
    // put an empty box — and on a title slide a stale copy of the title — underneath.
    const els = await parseDeck('')
    const names = els.map((el) => el.name)
    expect(names).not.toContain('master-ph')
    expect(names).not.toContain('layout-ph')
  })

  it('draws no decoration when the slide says showMasterSp="0"', async () => {
    // A full-bleed photo page switches the master off so the band does not cover it.
    const els = await parseDeck('showMasterSp="0"')
    const names = els.map((el) => el.name)
    expect(names).not.toContain('master-band')
    expect(names).not.toContain('layout-rule')
    // The slide's own content is unaffected.
    expect(names).toContain('slide-own')
  })

  it('treats a missing showMasterSp as "draw it"', async () => {
    // Most slides state nothing. Reading the absence as "off" would drop the decoration
    // from every page of every deck.
    const els = await parseDeck('')
    expect(els.map((el) => el.name)).toContain('master-band')
  })
})
