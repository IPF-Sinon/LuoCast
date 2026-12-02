// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { parseTextBody } from '../../src/renderer/src/lib/pptx/text'
import {
  SPC_PCT_TO_LINE_HEIGHT,
  levelStyleAt,
  masterStyleFor,
  parseLevelStyles,
  parseTxStyles,
  sizeOfRPr
} from '../../src/renderer/src/lib/pptx/text-style'
import { parseTheme } from '../../src/renderer/src/lib/pptx/theme'
import { parseXml } from '../../src/renderer/src/lib/pptx/xml'
import { loadTheme, parseSlide } from '../../src/renderer/src/lib/pptx/parser'
import { openZipVfs } from '../helpers/zip-vfs'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { strToU8, zipSync } from 'fflate'

/**
 * Text style inheritance, from the master down to a run.
 *
 * The failure this guards against is not exotic: a real teaching deck writes its
 * 28pt body text once, in the slide master's p:txStyles, and leaves every run
 * without a size. Reading only <a:rPr sz> rendered all of it at the 18px fallback,
 * which moved answer boxes away from the text they annotate.
 */
const theme = parseTheme('')

/** Parse a fragment into a root element, failing loudly when it is malformed. */
function root(xml: string): Element {
  const doc = parseXml(xml)
  if (!doc) throw new Error('fixture XML did not parse')
  return doc.documentElement
}

const W = 'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"'
const A = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"'
const R = 'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"'

describe('sizeOfRPr', () => {
  it('converts hundredths of a point to pixels', () => {
    // sz="2800" is 28pt, and 28pt at 96 DPI is 37.33px.
    expect(sizeOfRPr(root('<a:rPr ' + A + ' sz="2800"/>'))).toBeCloseTo(37.333, 2)
  })

  it('returns undefined when no size is stated, rather than zero', () => {
    // A zero here would win the chain and render invisible text.
    expect(sizeOfRPr(root('<a:rPr ' + A + '/>'))).toBeUndefined()
  })
})

describe('parsing the master text styles', () => {
  const masterXml =
    '<p:sldMaster ' + W + ' ' + A + '><p:txStyles>' +
    '<p:titleStyle><a:lvl1pPr><a:defRPr sz="4400"/></a:lvl1pPr></p:titleStyle>' +
    '<p:bodyStyle>' +
    '<a:lvl1pPr><a:defRPr sz="2800"/><a:lnSpc><a:spcPct val="120000"/></a:lnSpc>' +
    '<a:spcBef><a:spcPts val="1200"/></a:spcBef></a:lvl1pPr>' +
    '<a:lvl2pPr><a:defRPr sz="2000"/></a:lvl2pPr>' +
    '</p:bodyStyle>' +
    '<p:otherStyle><a:lvl1pPr><a:defRPr sz="1800"/></a:lvl1pPr></p:otherStyle>' +
    '</p:txStyles></p:sldMaster>'

  it('reads every level of every style set', () => {
    const styles = parseTxStyles(root(masterXml))!
    expect(styles.title![0]!.size).toBeCloseTo((4400 / 100) * (96 / 72), 2)
    expect(styles.body![0]!.size).toBeCloseTo((2800 / 100) * (96 / 72), 2)
    expect(styles.body![1]!.size).toBeCloseTo((2000 / 100) * (96 / 72), 2)
    expect(styles.other![0]!.size).toBeCloseTo((1800 / 100) * (96 / 72), 2)
  })

  it('reads line spacing and space before from the same level', () => {
    const styles = parseTxStyles(root(masterXml))!
    // spcPct 120000 is 120% of PowerPoint's single spacing, mapped through
    // SPC_PCT_TO_LINE_HEIGHT (1.12) rather than a bare 1:1. Expressed as a product rather
    // than a literal so this keeps testing the wiring when the factor is recalibrated —
    // which it has been twice now.
    expect(styles.body![0]!.lineHeight).toBeCloseTo(1.2 * SPC_PCT_TO_LINE_HEIGHT, 4)
    // spcPts 1200 is 12pt.
    expect(styles.body![0]!.spaceBefore).toBeCloseTo((1200 / 100) * (96 / 72), 4)
  })

  it('returns undefined for a master with no txStyles', () => {
    expect(parseTxStyles(root('<p:sldMaster ' + W + '/>'))).toBeUndefined()
  })
})

describe('choosing the style set for a shape', () => {
  const styles = parseTxStyles(
    root(
      '<p:sldMaster ' + W + ' ' + A + '><p:txStyles>' +
      '<p:titleStyle><a:lvl1pPr><a:defRPr sz="4400"/></a:lvl1pPr></p:titleStyle>' +
      '<p:bodyStyle><a:lvl1pPr><a:defRPr sz="2800"/></a:lvl1pPr></p:bodyStyle>' +
      '<p:otherStyle><a:lvl1pPr><a:defRPr sz="1800"/></a:lvl1pPr></p:otherStyle>' +
      '</p:txStyles></p:sldMaster>'
    )
  )!

  it('sends a title placeholder to titleStyle', () => {
    expect(masterStyleFor(styles, 'title')![0]!.size).toBeCloseTo(58.67, 1)
    // A centred title is the same role as a plain title.
    expect(masterStyleFor(styles, 'ctrTitle')![0]!.size).toBeCloseTo(58.67, 1)
  })

  it('sends a body placeholder to bodyStyle', () => {
    expect(masterStyleFor(styles, 'body')![0]!.size).toBeCloseTo(37.33, 1)
  })

  it('sends a shape that is not a placeholder to otherStyle', () => {
    expect(masterStyleFor(styles, null)![0]!.size).toBeCloseTo(24, 1)
  })
})

describe('a run with no size of its own', () => {
  /** A master whose body style sets 28pt and nothing else defines a size. */
  const master = parseTxStyles(
    root(
      '<p:sldMaster ' + W + ' ' + A + '><p:txStyles>' +
      '<p:bodyStyle><a:lvl1pPr><a:defRPr sz="2800"/></a:lvl1pPr></p:bodyStyle>' +
      '</p:txStyles></p:sldMaster>'
    )
  )!

  it('inherits the size from the master body style', () => {
    // This is the regression: 28pt must not come out as the 18px fallback.
    const txBody = root(
      '<p:txBody ' + W + ' ' + A + '><a:bodyPr/><a:p>' +
      '<a:r><a:rPr lang="zh-CN"/><a:t>手法 + 诗句分析</a:t></a:r>' +
      '</a:p></p:txBody>'
    )
    const body = parseTextBody(txBody, theme, {
      inheritedStyles: [masterStyleFor(master, 'body')!]
    })!
    expect(body.paragraphs[0].runs[0].size).toBeCloseTo(37.33, 1)
    expect(body.paragraphs[0].runs[0].size).not.toBe(18)
  })

  it('inherits spacing from the master too', () => {
    const spaced = parseTxStyles(
      root(
        '<p:sldMaster ' + W + ' ' + A + '><p:txStyles><p:bodyStyle>' +
        '<a:lvl1pPr><a:defRPr sz="2800"/><a:spcAft><a:spcPts val="600"/></a:spcAft></a:lvl1pPr>' +
        '</p:bodyStyle></p:txStyles></p:sldMaster>'
      )
    )!
    const txBody = root(
      '<p:txBody ' + W + ' ' + A + '><a:bodyPr/><a:p><a:r><a:t>正文</a:t></a:r></a:p></p:txBody>'
    )
    const body = parseTextBody(txBody, theme, {
      inheritedStyles: [masterStyleFor(spaced, 'body')!]
    })!
    // spcPts 600 is 6pt, which is 8px.
    expect(body.paragraphs[0].spaceAfter).toBeCloseTo(8, 1)
  })

  it('uses the right outline level, not always level one', () => {
    const levels = parseTxStyles(
      root(
        '<p:sldMaster ' + W + ' ' + A + '><p:txStyles><p:bodyStyle>' +
        '<a:lvl1pPr><a:defRPr sz="2800"/></a:lvl1pPr>' +
        '<a:lvl3pPr><a:defRPr sz="1800"/></a:lvl3pPr>' +
        '</p:bodyStyle></p:txStyles></p:sldMaster>'
      )
    )!
    const txBody = root(
      '<p:txBody ' + W + ' ' + A + '><a:bodyPr/>' +
      '<a:p><a:pPr lvl="2"/><a:r><a:t>三级</a:t></a:r></a:p></p:txBody>'
    )
    const body = parseTextBody(txBody, theme, {
      inheritedStyles: [masterStyleFor(levels, 'body')!]
    })!
    // Level 3 states 18pt, which is 24px, not the level 1 size.
    expect(body.paragraphs[0].runs[0].size).toBeCloseTo(24, 1)
  })
})

describe('precedence', () => {
  const master = parseTxStyles(
    root(
      '<p:sldMaster ' + W + ' ' + A + '><p:txStyles>' +
      '<p:bodyStyle><a:lvl1pPr><a:defRPr sz="2800"/></a:lvl1pPr></p:bodyStyle>' +
      '</p:txStyles></p:sldMaster>'
    )
  )!

  it('lets the run override everything', () => {
    const txBody = root(
      '<p:txBody ' + W + ' ' + A + '><a:bodyPr/><a:p>' +
      '<a:r><a:rPr sz="1400"/><a:t>小字</a:t></a:r></a:p></p:txBody>'
    )
    const body = parseTextBody(txBody, theme, {
      inheritedStyles: [masterStyleFor(master, 'body')!]
    })!
    // 14pt is 18.67px, not the master's 28pt.
    expect(body.paragraphs[0].runs[0].size).toBeCloseTo((1400 / 100) * (96 / 72), 2)
  })

  it('lets the paragraph defRPr override the master', () => {
    const txBody = root(
      '<p:txBody ' + W + ' ' + A + '><a:bodyPr/>' +
      '<a:p><a:pPr><a:defRPr sz="2000"/></a:pPr>' +
      '<a:r><a:t>段落默认</a:t></a:r></a:p></p:txBody>'
    )
    const body = parseTextBody(txBody, theme, {
      inheritedStyles: [masterStyleFor(master, 'body')!]
    })!
    // 20pt is 26.67px, not the master's 28pt.
    expect(body.paragraphs[0].runs[0].size).toBeCloseTo((2000 / 100) * (96 / 72), 2)
  })

  it('lets the shape lstStyle override the master', () => {
    const txBody = root(
      '<p:txBody ' + W + ' ' + A + '><a:bodyPr/>' +
      '<a:lstStyle><a:lvl1pPr><a:defRPr sz="2400"/></a:lvl1pPr></a:lstStyle>' +
      '<a:p><a:r><a:t>形状样式</a:t></a:r></a:p></p:txBody>'
    )
    const body = parseTextBody(txBody, theme, {
      inheritedStyles: [masterStyleFor(master, 'body')!]
    })!
    // 24pt is 32px, not the master's 28pt.
    expect(body.paragraphs[0].runs[0].size).toBeCloseTo(32, 1)
  })

  it('falls back to the default when no level states a size', () => {
    const txBody = root(
      '<p:txBody ' + W + ' ' + A + '><a:bodyPr/><a:p><a:r><a:t>无字号</a:t></a:r></a:p></p:txBody>'
    )
    const body = parseTextBody(txBody, theme)!
    expect(body.paragraphs[0].runs[0].size).toBe(18)
  })
})

describe('merging levels', () => {
  it('takes each property from the most specific level that states it', () => {
    // The layout sets only the spacing; the master sets only the size. A reader
    // that took a whole level at a time would lose one of them.
    const layout = parseLevelStyles(
      root('<a:lstStyle ' + A + '><a:lvl1pPr><a:spcBef><a:spcPts val="1200"/></a:spcBef></a:lvl1pPr></a:lstStyle>')
    )!
    const master = parseLevelStyles(
      root('<p:bodyStyle ' + W + ' ' + A + '><a:lvl1pPr><a:defRPr sz="2800"/></a:lvl1pPr></p:bodyStyle>')
    )!
    const merged = levelStyleAt([layout, master], 0)!
    expect(merged.size).toBeCloseTo((2800 / 100) * (96 / 72), 2)
    expect(merged.spaceBefore).toBeCloseTo((1200 / 100) * (96 / 72), 2)
  })
})
describe('through the whole slide parser', () => {
  /**
   * A deck whose slide states no size at all.
   *
   * This is the real shape of the bug: the slide says only "this is a body
   * placeholder", the layout says nothing about text, and the 28pt body size lives
   * in the master's p:txStyles. Everything above this describe tests the pieces;
   * this one proves they are actually wired into parseSlide.
   */
  it('resolves a size that only the slide master states', async () => {
    const files: Record<string, Uint8Array> = {
      '[Content_Types].xml': strToU8(
        '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>'
      ),
      'ppt/slides/slide1.xml': strToU8(
        '<p:sld ' + W + ' ' + A + ' ' + R + '><p:cSld><p:spTree>' +
        '<p:sp><p:nvSpPr><p:cNvPr id="2" name="body"/><p:cNvSpPr/>' +
        '<p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr>' +
        '<p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="914400" cy="914400"/></a:xfrm></p:spPr>' +
        '<p:txBody><a:bodyPr/><a:p><a:r><a:t>正文</a:t></a:r></a:p></p:txBody>' +
        '</p:sp></p:spTree></p:cSld></p:sld>'
      ),
      'ppt/slides/_rels/slide1.xml.rels': strToU8(
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>' +
        '</Relationships>'
      ),
      'ppt/slideLayouts/slideLayout1.xml': strToU8(
        '<p:sldLayout ' + W + ' ' + A + ' ' + R + '><p:cSld><p:spTree/></p:cSld></p:sldLayout>'
      ),
      'ppt/slideLayouts/_rels/slideLayout1.xml.rels': strToU8(
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="../slideMasters/slideMaster1.xml"/>' +
        '</Relationships>'
      ),
      'ppt/slideMasters/slideMaster1.xml': strToU8(
        '<p:sldMaster ' + W + ' ' + A + ' ' + R + '><p:cSld><p:spTree/></p:cSld>' +
        '<p:txStyles><p:bodyStyle><a:lvl1pPr><a:defRPr sz="2800"/></a:lvl1pPr></p:bodyStyle></p:txStyles>' +
        '</p:sldMaster>'
      )
    }

    const scratch = join(process.cwd(), '.cache', 'test-scratch', 'pptx-text-style')
    mkdirSync(scratch, { recursive: true })
    const path = join(scratch, 'master-only.pptx')
    writeFileSync(path, Buffer.from(zipSync(files)))

    const vfs = openZipVfs(path)
    try {
      const readText = async (part: string): Promise<string | null> => vfs.readText(part)
      const theme = await loadTheme({ readText, themePaths: [] })
      const slide = await parseSlide(
        { deckId: 'x', theme, readText, pptxUrl: () => '', slideSize: { width: 960, height: 540 } },
        'ppt/slides/slide1.xml',
        0
      )
      const shape = slide!.elements.find((el) => el.type === 'shape')!
      const size = shape.type === 'shape' ? shape.text!.paragraphs[0].runs[0].size : 0
      // 28pt is 37.33px. The fallback would have been 18.
      expect(size).toBeCloseTo(37.33, 1)
    } finally {
      vfs.close()
    }
  })
})
