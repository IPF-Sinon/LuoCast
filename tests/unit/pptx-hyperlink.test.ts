// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { strToU8, zipSync } from 'fflate'
import { loadTheme, parseSlide } from '../../src/renderer/src/lib/pptx/parser'
import type { SlideElement } from '../../src/renderer/src/lib/pptx/types'
import { openZipVfs } from '../helpers/zip-vfs'

/**
 * Hyperlinks on shapes: the "back" arrow in the corner and the numbered tabs along the
 * bottom of a slide.
 *
 * Nothing parsed a:hlinkClick at all, so those buttons rendered perfectly and did nothing
 * when pressed — which reads as a broken program rather than as an unparsed feature.
 *
 * The two things worth pinning are the ones that fail silently: a jump has to be resolved
 * through the deck's presentation order rather than its file names, and a master's button
 * has to be resolved against the master's relationships rather than the slide's.
 */
const W = 'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"'
const A = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"'
const R = 'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"'
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'

const emu = (px: number): number => Math.round(px * 9525)

/** A shape carrying an a:hlinkClick with the given attributes. */
function linkedShape(id: number, name: string, clickAttrs: string): string {
  return (
    '<p:sp><p:nvSpPr><p:cNvPr id="' + id + '" name="' + name + '">' +
    '<a:hlinkClick ' + clickAttrs + '/>' +
    '</p:cNvPr><p:cNvSpPr/><p:nvPr/></p:nvSpPr>' +
    '<p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="' + emu(100) + '" cy="' + emu(40) + '"/></a:xfrm>' +
    '<a:prstGeom prst="rect"/><a:solidFill><a:srgbClr val="CCCCCC"/></a:solidFill></p:spPr></p:sp>'
  )
}

function plainShape(id: number, name: string): string {
  return (
    '<p:sp><p:nvSpPr><p:cNvPr id="' + id + '" name="' + name + '"/>' +
    '<p:cNvSpPr/><p:nvPr/></p:nvSpPr>' +
    '<p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="' + emu(50) + '" cy="' + emu(20) + '"/></a:xfrm>' +
    '<a:prstGeom prst="rect"/></p:spPr></p:sp>'
  )
}

const TREE_HEAD =
  '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>'

interface DeckOptions {
  /** Slide part names in sldIdLst order, e.g. ['ppt/slides/slide2.xml', 'ppt/slides/slide1.xml']. */
  order: string[]
  slideBody: string
  slideRels?: string
  masterBody?: string
  masterRels?: string
}

/** Build and parse a small deck, returning the elements of the slide at slidePath. */
async function parseDeck(opts: DeckOptions, slidePath = 'ppt/slides/slide1.xml'): Promise<SlideElement[]> {
  const slideXml =
    '<p:sld ' + W + ' ' + A + ' ' + R + '><p:cSld><p:spTree>' + TREE_HEAD + opts.slideBody + '</p:spTree></p:cSld></p:sld>'

  const relsFor = (entries: string[]): string =>
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    entries.join('') +
    '</Relationships>'

  // presentation.xml lists the slides in presentation order, with the relationship ids the
  // presentation rels map to part names.
  const sldIdLst = opts.order
    .map((_, i) => '<p:sldId id="' + (256 + i) + '" r:id="rId' + (i + 1) + '"/>')
    .join('')
  const presentationXml =
    '<p:presentation ' + W + ' ' + R + '><p:sldIdLst>' + sldIdLst + '</p:sldIdLst></p:presentation>'

  const presentationRels = relsFor(
    opts.order.map(
      (part, i) =>
        '<Relationship Id="rId' + (i + 1) + '" Type="' + REL + '/slide" Target="' +
        part.replace('ppt/', '') + '"/>'
    )
  )

  const files: Record<string, Uint8Array> = {
    '[Content_Types].xml': strToU8(
      '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>'
    ),
    'ppt/presentation.xml': strToU8(presentationXml),
    'ppt/_rels/presentation.xml.rels': strToU8(presentationRels)
  }

  // Every slide part in the deck needs to exist so parseSlide can read the one asked for.
  for (const part of opts.order) {
    files[part] = strToU8(
      part === slidePath
        ? slideXml
        : '<p:sld ' + W + ' ' + A + ' ' + R + '><p:cSld><p:spTree>' + TREE_HEAD + '</p:spTree></p:cSld></p:sld>'
    )
  }

  const slideRels = relsFor([
    '<Relationship Id="rIdLayout" Type="' + REL + '/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>',
    ...(opts.slideRels ? [opts.slideRels] : [])
  ])
  // The rels belong to the slide being parsed, which is not always slide1: a deck whose
  // presentation order starts elsewhere is parsed at its own part, and its rels have to be
  // written under that part's name or the lookup silently finds nothing.
  const relsPath = slidePath.replace(/^(.*\/)([^/]+)$/, '$1_rels/$2.rels')
  files[relsPath] = strToU8(slideRels)

  const layoutXml =
    '<p:sldLayout ' + W + ' ' + A + ' ' + R + '><p:cSld name="L"><p:spTree>' + TREE_HEAD + '</p:spTree></p:cSld></p:sldLayout>'
  files['ppt/slideLayouts/slideLayout1.xml'] = strToU8(layoutXml)
  files['ppt/slideLayouts/_rels/slideLayout1.xml.rels'] = strToU8(
    relsFor(['<Relationship Id="rIdM" Type="' + REL + '/slideMaster" Target="../slideMasters/slideMaster1.xml"/>'])
  )

  const masterXml =
    '<p:sldMaster ' + W + ' ' + A + ' ' + R + '><p:cSld><p:spTree>' + TREE_HEAD +
    (opts.masterBody ?? '') +
    '</p:spTree></p:cSld></p:sldMaster>'
  files['ppt/slideMasters/slideMaster1.xml'] = strToU8(masterXml)
  files['ppt/slideMasters/_rels/slideMaster1.xml.rels'] = strToU8(
    relsFor(opts.masterRels ? [opts.masterRels] : [])
  )

  const scratch = join(process.cwd(), '.cache', 'test-scratch', 'hyperlinks')
  mkdirSync(scratch, { recursive: true })
  const path = join(scratch, 'deck-' + Math.random().toString(36).slice(2) + '.pptx')
  writeFileSync(path, Buffer.from(zipSync(files)))

  const vfs = openZipVfs(path)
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
    slidePath,
    0
  )
  return slide!.elements
}

describe('a jump is resolved through presentation order, not file names', () => {
  it('maps slide3.xml to its position in sldIdLst', async () => {
    // The deck shows slide3 first. A button pointing at slide1.xml must therefore land on
    // index 1, not index 0 — file-name order and presentation order disagree here, which is
    // exactly the case that makes a naive implementation look like it works.
    const els = await parseDeck(
      {
        order: ['ppt/slides/slide3.xml', 'ppt/slides/slide1.xml', 'ppt/slides/slide2.xml'],
        slideBody: linkedShape(10, 'back', 'r:id="rIdToSlide1" action="ppaction://hlinksldjump"'),
        slideRels: '<Relationship Id="rIdToSlide1" Type="' + REL + '/slide" Target="slide1.xml"/>'
      },
      'ppt/slides/slide3.xml'
    )
    const back = els.find((el) => el.name === 'back')!
    expect(back.hyperlink).toEqual({ slideIndex: 1 })
  })

  it('is not the file-name number', async () => {
    // slide1.xml is second in this deck, so an implementation that parsed the number out of
    // the target would answer 0 and be wrong.
    const els = await parseDeck(
      {
        order: ['ppt/slides/slide9.xml', 'ppt/slides/slide1.xml'],
        slideBody: linkedShape(10, 'back', 'r:id="rIdToSlide1"'),
        slideRels: '<Relationship Id="rIdToSlide1" Type="' + REL + '/slide" Target="slide1.xml"/>'
      },
      'ppt/slides/slide9.xml'
    )
    expect(els.find((el) => el.name === 'back')!.hyperlink).toEqual({ slideIndex: 1 })
  })
})

describe('the built-in navigation actions', () => {
  const cases: Array<[string, string]> = [
    ['ppaction://hlinkshowjump?jump=nextslide', 'next'],
    ['ppaction://hlinkshowjump?jump=previousslide', 'prev'],
    ['ppaction://hlinkshowjump?jump=firstslide', 'first'],
    ['ppaction://hlinkshowjump?jump=lastslide', 'last']
  ]

  for (const [action, expected] of cases) {
    it('reads ' + expected, async () => {
      const els = await parseDeck({
        order: ['ppt/slides/slide1.xml'],
        slideBody: linkedShape(10, 'nav', 'action="' + action + '"')
      })
      expect(els.find((el) => el.name === 'nav')!.hyperlink).toEqual({ action: expected })
    })
  }

  it('resolves a built-in action without any relationship at all', async () => {
    // These carry no r:id: the destination depends on where the presenter is standing, so
    // it is worked out at click time rather than when the deck is parsed.
    const els = await parseDeck({
      order: ['ppt/slides/slide1.xml'],
      slideBody: linkedShape(10, 'next', 'action="ppaction://hlinkshowjump?jump=nextslide"')
    })
    expect(els.find((el) => el.name === 'next')!.hyperlink?.action).toBe('next')
  })
})

describe('external links', () => {
  it('keeps the address', async () => {
    const els = await parseDeck({
      order: ['ppt/slides/slide1.xml'],
      slideBody: linkedShape(10, 'site', 'r:id="rIdUrl"'),
      slideRels: '<Relationship Id="rIdUrl" Type="' + REL + '/hyperlink" Target="https://example.com/x"/>'
    })
    expect(els.find((el) => el.name === 'site')!.hyperlink).toEqual({ url: 'https://example.com/x' })
  })
})

describe('a master button is resolved against the master relationships', () => {
  it('finds the target that only the master rels know about', async () => {
    // The "back" arrow lives on the master, so its r:id is declared in the master's rels.
    // Looking that id up in the slide's rels finds nothing, and the button silently does
    // nothing — which is the failure this test exists to catch.
    const els = await parseDeck({
      order: ['ppt/slides/slide1.xml', 'ppt/slides/slide2.xml'],
      slideBody: plainShape(20, 'slide-own'),
      masterBody: linkedShape(30, 'master-back', 'r:id="rIdMasterSlide2"'),
      masterRels:
        '<Relationship Id="rIdMasterSlide2" Type="' + REL + '/slide" Target="../slides/slide2.xml"/>'
    })
    const back = els.find((el) => el.name === 'master-back')!
    expect(back).toBeDefined()
    expect(back.hyperlink).toEqual({ slideIndex: 1 })
  })

  it('does not borrow the slide rels to do it', async () => {
    // The slide declares the same id pointing somewhere else. If the master's element were
    // resolved against the slide's rels it would jump to the wrong page.
    const els = await parseDeck({
      order: ['ppt/slides/slide1.xml', 'ppt/slides/slide2.xml'],
      slideBody: plainShape(20, 'slide-own'),
      slideRels: '<Relationship Id="rIdMasterSlide2" Type="' + REL + '/slide" Target="slide1.xml"/>',
      masterBody: linkedShape(30, 'master-back', 'r:id="rIdMasterSlide2"'),
      masterRels:
        '<Relationship Id="rIdMasterSlide2" Type="' + REL + '/slide" Target="../slides/slide2.xml"/>'
    })
    // slide2 is index 1; the slide's own rId points at slide1, which is index 0.
    expect(els.find((el) => el.name === 'master-back')!.hyperlink).toEqual({ slideIndex: 1 })
  })
})

describe('elements without a link', () => {
  it('have no hyperlink at all', async () => {
    const els = await parseDeck({
      order: ['ppt/slides/slide1.xml'],
      slideBody: plainShape(10, 'plain')
    })
    expect(els.find((el) => el.name === 'plain')!.hyperlink).toBeUndefined()
  })

  it('do not get an empty hyperlink for an action we do not model', async () => {
    // A shape that looks clickable and does nothing is worse than one that does not.
    const els = await parseDeck({
      order: ['ppt/slides/slide1.xml'],
      slideBody: linkedShape(10, 'odd', 'action="ppaction://hlinkshowjump?jump=endshow"')
    })
    expect(els.find((el) => el.name === 'odd')!.hyperlink).toBeUndefined()
  })
})
