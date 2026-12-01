// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { parseTextBody } from '../../src/renderer/src/lib/pptx/text'
import { shapeChildren } from '../../src/renderer/src/lib/pptx/fill'
import { parseTheme } from '../../src/renderer/src/lib/pptx/theme'
import { parseXml } from '../../src/renderer/src/lib/pptx/xml'
import { PptxElement } from '../../src/renderer/src/components/PptxElement'
import type { ShapeElement, TextRun } from '../../src/renderer/src/lib/pptx/types'
import { loadTheme, parseSlide } from '../../src/renderer/src/lib/pptx/parser'
import { openZipVfs } from '../helpers/zip-vfs'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { strToU8, zipSync } from 'fflate'

/**
 * The two faults that made pages 30, 45 and 46 unreadable.
 *
 * 1. A shape carrying an Office formula is wrapped in mc:AlternateContent, and the
 *    wrapper was skipped, so whole questions disappeared.
 * 2. Any non-zero baseline rendered as a superscript, so NH₄Cl came out NH⁴Cl.
 */
const theme = parseTheme('')

const NS = [
  'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"',
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"',
  'xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"',
  'xmlns:a14="http://schemas.microsoft.com/office/drawing/2010/main"',
  'xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"'
].join(' ')

function root(xml: string): Element {
  const doc = parseXml(xml)
  if (!doc) throw new Error('fixture XML did not parse')
  return doc.documentElement
}

/** The text body of a single paragraph containing the given inner XML. */
function paragraphRuns(inner: string): TextRun[] {
  const body = parseTextBody(
    root('<p:txBody ' + NS + '><a:bodyPr/><a:p>' + inner + '</a:p></p:txBody>'),
    theme
  )
  return body!.paragraphs[0].runs
}

/** A p:sp with the given id, wrapped in whatever the caller provides. */
function sp(id: string): string {
  return (
    '<p:sp><p:nvSpPr><p:cNvPr id="' + id + '" name="s' + id + '"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>' +
    '<p:spPr/></p:sp>'
  )
}

/**
 * The shape's id, which lives on cNvPr inside nvSpPr — not on p:sp itself.
 *
 * Reading it from the outer element returned null for every shape and would have made
 * the ordering assertions vacuous.
 */
function idOf(el: Element): string | null {
  const all = el.getElementsByTagName('*')
  for (let i = 0; i < all.length; i++) {
    if ((all[i].localName || '') === 'cNvPr') return all[i].getAttribute('id')
  }
  return null
}

describe('1a. mc:AlternateContent is unwrapped, not skipped', () => {
  /**
   * PowerPoint puts the real shape in mc:Choice and a degraded copy in mc:Fallback.
   * shapeChildren used to accept only sp/pic/grpSp/cxnSp/graphicFrame, so an
   * AlternateContent wrapper matched nothing and its contents were dropped.
   */
  it('finds a shape inside mc:Choice', () => {
    const tree = root(
      '<p:spTree ' + NS + '><mc:AlternateContent>' +
      '<mc:Choice Requires="a14">' + sp('7') + '</mc:Choice>' +
      '</mc:AlternateContent></p:spTree>'
    )
    const kids = shapeChildren(tree)
    expect(kids).toHaveLength(1)
    expect(idOf(kids[0])).toBe('7')
  })

  it('prefers Choice over Fallback', () => {
    const tree = root(
      '<p:spTree ' + NS + '><mc:AlternateContent>' +
      '<mc:Choice Requires="a14">' + sp('7') + '</mc:Choice>' +
      '<mc:Fallback>' + sp('8') + '</mc:Fallback>' +
      '</mc:AlternateContent></p:spTree>'
    )
    const kids = shapeChildren(tree)
    // Reading both would draw the question twice.
    expect(kids).toHaveLength(1)
    expect(idOf(kids[0])).toBe('7')
  })

  it('uses Fallback when there is no Choice', () => {
    const tree = root(
      '<p:spTree ' + NS + '><mc:AlternateContent>' +
      '<mc:Fallback>' + sp('8') + '</mc:Fallback>' +
      '</mc:AlternateContent></p:spTree>'
    )
    expect(idOf(shapeChildren(tree)[0])).toBe('8')
  })

  it('unwraps nested AlternateContent', () => {
    // A shape can be wrapped more than once when several feature sets apply.
    const tree = root(
      '<p:spTree ' + NS + '><mc:AlternateContent><mc:Choice Requires="a14">' +
      '<mc:AlternateContent><mc:Choice Requires="a15">' + sp('9') + '</mc:Choice></mc:AlternateContent>' +
      '</mc:Choice></mc:AlternateContent></p:spTree>'
    )
    const kids = shapeChildren(tree)
    expect(kids).toHaveLength(1)
    expect(idOf(kids[0])).toBe('9')
  })

  it('keeps shapes that sit beside an AlternateContent', () => {
    const tree = root(
      '<p:spTree ' + NS + '>' + sp('1') +
      '<mc:AlternateContent><mc:Choice Requires="a14">' + sp('2') + '</mc:Choice></mc:AlternateContent>' +
      sp('3') + '</p:spTree>'
    )
    expect(shapeChildren(tree).map(idOf)).toEqual(['1', '2', '3'])
  })

  it('still ignores a container that holds no shape', () => {
    const tree = root('<p:spTree ' + NS + '><p:nvGrpSpPr/><p:grpSpPr/></p:spTree>')
    expect(shapeChildren(tree)).toHaveLength(0)
  })
})

describe('1b. Office formulas contribute runs', () => {
  /**
   * The formula is not an a:r, so the run loop never saw it; the question rendered
   * with its formula missing entirely.
   */
  it('reads m:t as ordinary text', () => {
    const runs = paragraphRuns(
      '<a14:m><m:oMath><m:r><m:t>DNA</m:t></m:r></m:oMath></a14:m>'
    )
    expect(runs.map((r) => r.text).join('')).toBe('DNA')
  })

  it('reads m:sSup as a superscript run', () => {
    // 2^(n+1)
    const runs = paragraphRuns(
      '<a14:m><m:oMath><m:sSup>' +
      '<m:e><m:r><m:t>2</m:t></m:r></m:e>' +
      '<m:sup><m:r><m:t>n+1</m:t></m:r></m:sup>' +
      '</m:sSup></m:oMath></a14:m>'
    )
    expect(runs.map((r) => r.text).join('')).toBe('2n+1')
    const sup = runs.find((r) => r.text === 'n+1')!
    // Positive baseline: raised.
    expect(sup.baseline).toBeGreaterThan(0)
    expect(sup.size).toBeLessThan(runs[0].size)
  })

  it('reads m:sSub as a subscript run, which is the NH4Cl case', () => {
    const runs = paragraphRuns(
      '<a:r><a:t>NH</a:t></a:r>' +
      '<a14:m><m:oMath><m:sSub>' +
      '<m:e><m:r><m:t>4</m:t></m:r></m:e>' +
      '<m:sub><m:r><m:t>4</m:t></m:r></m:sub>' +
      '</m:sSub></m:oMath></a14:m>' +
      '<a:r><a:t>Cl</a:t></a:r>'
    )
    expect(runs.map((r) => r.text).join('')).toBe('NH44Cl')
    const sub = runs[2]
    // Negative baseline: lowered, not raised. This is the whole bug.
    expect(sub.baseline).toBeLessThan(0)
  })

  it('reads m:sSubSup as base plus both scripts', () => {
    const runs = paragraphRuns(
      '<a14:m><m:oMath><m:sSubSup>' +
      '<m:e><m:r><m:t>X</m:t></m:r></m:e>' +
      '<m:sub><m:r><m:t>a</m:t></m:r></m:sub>' +
      '<m:sup><m:r><m:t>b</m:t></m:r></m:sup>' +
      '</m:sSubSup></m:oMath></a14:m>'
    )
    expect(runs.map((r) => r.text).join('')).toBe('Xab')
    expect(runs.find((r) => r.text === 'a')!.baseline).toBeLessThan(0)
    expect(runs.find((r) => r.text === 'b')!.baseline).toBeGreaterThan(0)
  })

  it('reads m:f as numerator over denominator', () => {
    const runs = paragraphRuns(
      '<a14:m><m:oMath><m:f>' +
      '<m:num><m:r><m:t>1</m:t></m:r></m:num>' +
      '<m:den><m:r><m:t>2</m:t></m:r></m:den>' +
      '</m:f></m:oMath></a14:m>'
    )
    expect(runs.map((r) => r.text).join('')).toBe('1/2')
  })

  it('parenthesises a compound numerator so the fraction stays unambiguous', () => {
    const runs = paragraphRuns(
      '<a14:m><m:oMath><m:f>' +
      '<m:num><m:r><m:t>1+</m:t></m:r><m:r><m:t>n</m:t></m:r></m:num>' +
      '<m:den><m:r><m:t>2</m:t></m:r></m:den>' +
      '</m:f></m:oMath></a14:m>'
    )
    expect(runs.map((r) => r.text).join('')).toBe('(1+n)/2')
  })

  it('keeps ordinary runs and a formula in the same paragraph in order', () => {
    const runs = paragraphRuns(
      '<a:r><a:t>已知 </a:t></a:r>' +
      '<a14:m><m:oMath><m:sSup><m:e><m:r><m:t>x</m:t></m:r></m:e>' +
      '<m:sup><m:r><m:t>2</m:t></m:r></m:sup></m:sSup></m:oMath></a14:m>' +
      '<a:r><a:t> 的值是</a:t></a:r>'
    )
    expect(runs.map((r) => r.text).join('')).toBe('已知 x2 的值是')
  })

  it('unwraps an AlternateContent inside a paragraph too', () => {
    // The shape-level wrapper is not the only one: a run can carry one as well.
    const runs = paragraphRuns(
      '<mc:AlternateContent><mc:Choice Requires="a14">' +
      '<a14:m><m:oMath><m:r><m:t>公式</m:t></m:r></m:oMath></a14:m>' +
      '</mc:Choice></mc:AlternateContent>'
    )
    expect(runs.map((r) => r.text).join('')).toBe('公式')
  })
})

describe('2. sub- and superscript are distinguished by the sign', () => {
  /**
   * renderToStaticMarkup rather than the parser, because the fault was in the
   * component: the parser had always produced a negative baseline correctly.
   */
  function styleOf(baseline: number | undefined, size = 20): string {
    const element: ShapeElement = {
      type: 'shape',
      id: 'a',
      rect: { x: 0, y: 0, width: 400, height: 100 },
      geometry: { kind: 'rect' },
      fill: { kind: 'none' },
      text: {
        paragraphs: [
          {
            runs: [{ text: 'X', size, baseline }],
            align: 'left',
            level: 0
          }
        ],
        inset: { left: 0, right: 0, top: 0, bottom: 0 },
        anchor: 'top',
        wrap: true
      }
    }
    const html = renderToStaticMarkup(
      createElement(PptxElement, { element, visible: true, showAll: true })
    )
    return html
  }

  it('raises a positive baseline', () => {
    expect(styleOf(7)).toContain('vertical-align:super')
  })

  it('lowers a negative baseline instead of raising it', () => {
    // The bug in one assertion: this used to render as super.
    const html = styleOf(-4)
    expect(html).toContain('vertical-align:sub')
    expect(html).not.toContain('vertical-align:super')
  })

  it('shrinks a script to 72% of the surrounding size', () => {
    expect(styleOf(7, 20)).toContain('font-size:14.4px')
    expect(styleOf(-4, 20)).toContain('font-size:14.4px')
  })

  it('leaves an ordinary run at its own size with no vertical alignment', () => {
    const html = styleOf(0, 20)
    expect(html).toContain('font-size:20px')
    expect(html).not.toContain('vertical-align:super')
    expect(html).not.toContain('vertical-align:sub')
  })

  it('treats an absent baseline as ordinary text', () => {
    const html = styleOf(undefined, 20)
    expect(html).toContain('font-size:20px')
    expect(html).not.toContain('vertical-align:super')
  })

  it('never produces NaN when the run size is missing', () => {
    // run.size is typed as number but a run parsed without a size must not yield
    // NaN, which would blank the text.
    const html = styleOf(5, undefined as unknown as number)
    expect(html).not.toContain('NaN')
  })
})
describe('3. the whole path, from archive to rendered run', () => {
  /**
   * The unit tests above prove each piece; this proves the pieces are wired into
   * parseSlide. Without it a parser that stopped calling shapeChildren would leave
   * every other test in this file passing.
   *
   * The shape is modelled the way PowerPoint writes one that carries a formula: the
   * whole p:sp inside mc:Choice, with a degraded copy in mc:Fallback.
   */
  it('renders a question that carries a formula', async () => {
    const emu = (px: number): number => Math.round(px * 9525)
    const question =
      '<p:sp><p:nvSpPr><p:cNvPr id="5" name="question"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>' +
      '<p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="' + emu(300) + '" cy="' + emu(100) + '"/></a:xfrm>' +
      '<a:prstGeom prst="rect"/></p:spPr>' +
      '<p:txBody><a:bodyPr/><a:p>' +
      '<a:r><a:rPr sz="2400"/><a:t>NH</a:t></a:r>' +
      '<a14:m><m:oMath><m:sSub>' +
      '<m:e><m:r><m:t>4</m:t></m:r></m:e>' +
      '<m:sub><m:r><m:t>4</m:t></m:r></m:sub>' +
      '</m:sSub></m:oMath></a14:m>' +
      '<a:r><a:rPr sz="2400"/><a:t>Cl 是什么</a:t></a:r>' +
      '</a:p></p:txBody></p:sp>'

    const slideXml =
      '<p:sld ' + NS + '><p:cSld><p:spTree>' +
      '<mc:AlternateContent><mc:Choice Requires="a14">' + question + '</mc:Choice>' +
      '<mc:Fallback>' + sp('6') + '</mc:Fallback>' +
      '</mc:AlternateContent></p:spTree></p:cSld></p:sld>'

    const files: Record<string, Uint8Array> = {
      '[Content_Types].xml': strToU8(
        '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>'
      ),
      'ppt/slides/slide1.xml': strToU8(slideXml)
    }
    const scratch = join(process.cwd(), '.cache', 'test-scratch', 'pptx-math')
    mkdirSync(scratch, { recursive: true })
    const path = join(scratch, 'altcontent.pptx')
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

      // The question exists at all: before the fix this array was empty and the page
      // showed nothing where the question should be.
      expect(slide!.elements).toHaveLength(1)
      const shape = slide!.elements[0]
      expect(shape.id).toBe('5')
      expect(shape.type).toBe('shape')

      const runs = shape.type === 'shape' ? shape.text!.paragraphs[0].runs : []
      expect(runs.map((r) => r.text).join('')).toBe('NH44Cl 是什么')

      // The 4 is a subscript, not a superscript.
      const sub = runs.find((r) => r.text === '4' && r.baseline !== undefined)!
      expect(sub.baseline).toBeLessThan(0)
    } finally {
      vfs.close()
    }
  })
})
