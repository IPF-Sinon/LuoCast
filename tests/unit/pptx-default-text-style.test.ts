// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { join } from 'node:path'
import { mkdirSync, writeFileSync } from 'node:fs'
import { strToU8, zipSync } from 'fflate'
import { parseLevelStyles, levelStyleAt } from '../../src/renderer/src/lib/pptx/text-style'
import { parseTextBody } from '../../src/renderer/src/lib/pptx/text'
import { loadTheme, parseSlide } from '../../src/renderer/src/lib/pptx/parser'
import { parseTheme } from '../../src/renderer/src/lib/pptx/theme'
import { first, parseXml } from '../../src/renderer/src/lib/pptx/xml'
import { openZipVfs } from '../helpers/zip-vfs'

/**
 * The deck-wide default text style.
 *
 * A course deck states its body formatting once in presentation.xml — 28pt, Times New
 * Roman for Latin, 宋体 for Chinese — and leaves every shape bare. Nothing read that, so
 * free-floating text fell back to 18px Microsoft YaHei: a line of text and the line of
 * red "=" signs placed to line up with it came out different widths, and the small answer
 * marks rendered smaller than the deck intended.
 */
const theme = parseTheme('')
const A = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"'
const P = 'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"'


function root(xml: string): Element {
  const doc = parseXml(xml)
  if (!doc) throw new Error('fixture XML did not parse')
  return doc.documentElement
}

const DTS =
  '<p:defaultTextStyle ' + P + ' ' + A + '>' +
  '<a:lvl1pPr><a:defRPr sz="2800">' +
  '<a:latin typeface="Times New Roman"/><a:ea typeface="宋体"/>' +
  '</a:defRPr></a:lvl1pPr>' +
  '</p:defaultTextStyle>'

/** The deck default, as parseLevelStyles reads it from presentation.xml. */
function defaultTextStyle() {
  return parseLevelStyles(root(DTS))!
}

/** A text body with one run, optionally carrying its own rPr. */
function body(rPrXml: string, inherited?: ReturnType<typeof defaultTextStyle>) {
  const txBody = root(
    '<p:txBody ' + P + ' ' + A + '><a:bodyPr/><a:p><a:r>' + rPrXml + '<a:t>x</a:t></a:r></a:p></p:txBody>'
  )
  return parseTextBody(txBody, theme, { inheritedStyles: inherited ? [inherited] : [] })!
}

describe('1. presentation.xml defaultTextStyle is parsed', () => {
  it('reads the size, the Latin face and the East Asian face', () => {
    const levels = defaultTextStyle()
    expect(levels[0]!.size).toBeCloseTo((2800 / 100) * (96 / 72), 2)
    expect(levels[0]!.latinFont).toBe('Times New Roman')
    expect(levels[0]!.eaFont).toBe('宋体')
  })

  it('reads a level that states only a face', () => {
    // A deck may set the font without a size, or the reverse.
    const levels = parseLevelStyles(
      root('<p:defaultTextStyle ' + P + ' ' + A + '><a:lvl1pPr><a:defRPr>' +
        '<a:latin typeface="Arial"/></a:defRPr></a:lvl1pPr></p:defaultTextStyle>')
    )!
    expect(levels[0]!.latinFont).toBe('Arial')
    expect(levels[0]!.eaFont).toBeUndefined()
    expect(levels[0]!.size).toBeUndefined()
  })

  it('returns undefined when the deck declares no defaultTextStyle', () => {
    // Many decks rely on the master alone. Nothing must change for them.
    expect(parseLevelStyles(root('<p:presentation ' + P + '/>'))).toBeUndefined()
  })

  it('is read from the presentation part, not from a slide', () => {
    const xml =
      '<p:presentation ' + P + ' ' + A + '>' + DTS +
      '<p:sldIdLst/></p:presentation>'
    const found = first(root(xml), 'defaultTextStyle')
    expect(found).not.toBeNull()
    expect(parseLevelStyles(found)![0]!.size).toBeCloseTo(37.33, 1)
  })
})

describe('1b. a free shape inherits it; a placeholder does not', () => {
  /**
   * The inheritance order, most specific first:
   *   paragraph defRPr → shape lstStyle → layout placeholder → master style set
   *   → deck defaultTextStyle → built-in fallback
   *
   * The deck default sits below every layout and master source and above the fallback,
   * and it is only reached by a shape with no placeholder key.
   */

  it('gives a bare run the deck default size and fonts', () => {
    const run = body('', defaultTextStyle()).paragraphs[0].runs[0]
    expect(run.size).toBeCloseTo(37.33, 1)
    expect(run.fontFamily).toContain('Times New Roman')
    expect(run.fontFamily).toContain('宋体')
  })

  it('still lets the run override the size', () => {
    const run = body('<a:rPr sz="1400"/>', defaultTextStyle()).paragraphs[0].runs[0]
    expect(run.size).toBeCloseTo((1400 / 100) * (96 / 72), 2)
  })

  it('still lets the run override the face', () => {
    const run = body('<a:rPr><a:latin typeface="Arial"/></a:rPr>', defaultTextStyle())
      .paragraphs[0].runs[0]
    expect(run.fontFamily).toContain('Arial')
    // The East Asian face is still inherited: only the Latin one was overridden.
    expect(run.fontFamily).toContain('宋体')
  })

  it('falls back to the theme when there is no deck default', () => {
    const run = body('').paragraphs[0].runs[0]
    expect(run.size).toBe(18)
    expect(run.fontFamily).toContain(theme.fonts.minorLatin)
  })

  it('lets a master style set beat the deck default', () => {
    // A master that states 44pt wins, because it is more specific than the deck.
    const master = parseLevelStyles(
      root('<p:bodyStyle ' + P + ' ' + A + '><a:lvl1pPr><a:defRPr sz="4400"/></a:lvl1pPr></p:bodyStyle>')
    )!
    const merged = levelStyleAt([master, defaultTextStyle()], 0)!
    expect(merged.size).toBeCloseTo((4400 / 100) * (96 / 72), 2)
    // The fonts are not stated by the master, so they still come from the deck default.
    expect(merged.latinFont).toBe('Times New Roman')
  })

  it('lets the deck default beat the built-in fallback', () => {
    // This is the page 39/59 case: an answer box with no sz of its own.
    const withDefault = body('', defaultTextStyle()).paragraphs[0].runs[0].size
    const without = body('').paragraphs[0].runs[0].size
    expect(withDefault).toBeGreaterThan(without)
  })
})

describe('1c. the four font combinations', () => {
  /**
   * The stack is built from whatever is stated at each layer. Every case must end with
   * a CJK fallback so Chinese never renders in a Latin face.
   */
  function fontOf(rPrXml: string, inherited?: ReturnType<typeof defaultTextStyle>): string {
    return body(rPrXml, inherited).paragraphs[0].runs[0].fontFamily!
  }

  it('uses both when both are known', () => {
    const family = fontOf('', defaultTextStyle())
    expect(family).toContain('"Times New Roman"')
    expect(family).toContain('"宋体"')
    expect(family.indexOf('Times New Roman')).toBeLessThan(family.indexOf('宋体'))
  })

  it('uses the East Asian face alone when only that is known', () => {
    const eaOnly = parseLevelStyles(
      root('<p:defaultTextStyle ' + P + ' ' + A + '><a:lvl1pPr><a:defRPr>' +
        '<a:ea typeface="楷体"/></a:defRPr></a:lvl1pPr></p:defaultTextStyle>')
    )!
    const family = fontOf('', eaOnly)
    expect(family).toContain('"楷体"')
    expect(family).toContain('Microsoft YaHei')
  })

  it('uses the Latin face alone when only that is known', () => {
    const latinOnly = parseLevelStyles(
      root('<p:defaultTextStyle ' + P + ' ' + A + '><a:lvl1pPr><a:defRPr>' +
        '<a:latin typeface="Georgia"/></a:defRPr></a:lvl1pPr></p:defaultTextStyle>')
    )!
    const family = fontOf('', latinOnly)
    expect(family).toContain('"Georgia"')
    // A CJK fallback is still appended.
    expect(family).toContain('Microsoft YaHei')
  })

  it('falls back to the theme pair when neither is known', () => {
    const family = fontOf('')
    expect(family).toContain(theme.fonts.minorLatin)
    expect(family).toContain(theme.fonts.minorEastAsian)
  })
})

describe('2. the placeholder chain is untouched', () => {
  /**
   * The guard rail for this change. A placeholder takes its formatting from its layout
   * and the master's style set for its role; inserting the deck default there would give
   * a title or a body placeholder a size the deck never intended it to have.
   */
  const NS = [
    'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"',
    'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"',
    'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"'
  ].join(' ')

  it('leaves a placeholder at the fallback while a free box takes the deck default', async () => {
    const emu = (px: number): number => Math.round(px * 9525)
    const slideXml =
      '<p:sld ' + NS + '><p:cSld><p:spTree>' +
      // A body placeholder with no size of its own.
      '<p:sp><p:nvSpPr><p:cNvPr id="1" name="ph"/><p:cNvSpPr/>' +
      '<p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr>' +
      '<p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="' + emu(100) + '" cy="' + emu(50) + '"/></a:xfrm></p:spPr>' +
      '<p:txBody><a:bodyPr/><a:p><a:r><a:t>占位符</a:t></a:r></a:p></p:txBody></p:sp>' +
      // A free text box with no size of its own.
      '<p:sp><p:nvSpPr><p:cNvPr id="2" name="free"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>' +
      '<p:spPr><a:xfrm><a:off x="0" y="100"/><a:ext cx="' + emu(100) + '" cy="' + emu(50) + '"/></a:xfrm></p:spPr>' +
      '<p:txBody><a:bodyPr/><a:p><a:r><a:t>自由</a:t></a:r></a:p></p:txBody></p:sp>' +
      '</p:spTree></p:cSld></p:sld>'

    const files: Record<string, Uint8Array> = {
      '[Content_Types].xml': strToU8(
        '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>'
      ),
      'ppt/slides/slide1.xml': strToU8(slideXml)
    }
    const scratch = join(process.cwd(), '.cache', 'test-scratch', 'pptx-default-style')
    mkdirSync(scratch, { recursive: true })
    const path = join(scratch, 'deck.pptx')
    writeFileSync(path, Buffer.from(zipSync(files)))

    const vfs = openZipVfs(path)
    try {
      const readText = async (part: string): Promise<string | null> => vfs.readText(part)
      const deckTheme = await loadTheme({ readText, themePaths: [] })
      const slide = await parseSlide(
        {
          deckId: 'x',
          theme: deckTheme,
          readText,
          pptxUrl: (id: string, part: string) => 'http://pptx.localhost/' + id + '/' + part,
          slideSize: { width: 960, height: 540 },
          defaultTextStyle: defaultTextStyle()
        },
        'ppt/slides/slide1.xml',
        0
      )

      const byId = (id: string) => slide!.elements.find((el) => el.id === id)!
      const runsOf = (id: string) => {
        const el = byId(id)
        return el.type === 'shape' ? el.text!.paragraphs[0].runs : []
      }

      // The placeholder is unaffected: still the built-in fallback.
      expect(runsOf('1')[0].size).toBe(18)
      expect(runsOf('1')[0].fontFamily).toContain(deckTheme.fonts.minorLatin)
      expect(runsOf('1')[0].fontFamily).not.toContain('Times New Roman')

      // The free box takes the deck default.
      expect(runsOf('2')[0].size).toBeCloseTo(37.33, 1)
      expect(runsOf('2')[0].fontFamily).toContain('Times New Roman')
    } finally {
      vfs.close()
    }
  })
})
