// @vitest-environment jsdom
import { describe, expect, it, beforeAll } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { unzipSync } from 'fflate'
import { readSource } from '../helpers/source'
import { initWasm } from '@extend-ai/react-pptx'
import { loadWithReactPptx, parserInputLimit } from '../../src/renderer/src/lib/pptx/deck'
import {
  applyTableFillReport,
  isBorderOnly,
  tableFillReport,
  tightenRowSpacing
} from '../../src/renderer/src/lib/pptx/table-layout'

/**
 * Table fills and header clipping, checked against a real teaching deck.
 *
 * The defect: a table with no tableStyleId comes back from the parser with a synthesised
 * band palette (accent1 header, tinted rows) on every cell, so a table that states only
 * borders renders as a solid blue block. The information to tell the two apart is still in
 * the OOXML, which is what these tests pin down.
 *
 * The fixture is the user's own courseware. It is skipped when absent so the suite still
 * runs on a machine without it, but the assertions below are the ones that matter and they
 * are stated as exact numbers rather than as a smoke test.
 */
const DECK = process.env.LUOCAST_TABLE_FIXTURE ?? ''
const hasDeck = DECK !== '' && existsSync(DECK)

/** A minimal table part, so the parsing rules can be tested without the 8 MB fixture. */
function slideXml(tblPr: string, rows: string[]): string {
  return (
    '<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
    'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">' +
    '<p:cSld><p:spTree><p:graphicFrame>' +
    '<p:nvGraphicFramePr><p:cNvPr id="3" name="表格 2"/></p:nvGraphicFramePr>' +
    '<a:graphic><a:graphicData><a:tbl>' +
    tblPr +
    '<a:tblGrid><a:gridCol w="1000"/></a:tblGrid>' +
    rows.join('') +
    '</a:tbl></a:graphicData></a:graphic></p:graphicFrame></p:spTree></p:cSld></p:sld>'
  )
}

/** A cell whose only stated properties are its four borders. */
function borderedCell(text = 'x'): string {
  const ln =
    '<a:lnL w="12700"><a:solidFill><a:srgbClr val="666666"/></a:solidFill></a:lnL>' +
    '<a:lnR w="12700"><a:solidFill><a:srgbClr val="666666"/></a:solidFill></a:lnR>' +
    '<a:lnT w="12700"><a:solidFill><a:srgbClr val="666666"/></a:solidFill></a:lnT>' +
    '<a:lnB w="12700"><a:solidFill><a:srgbClr val="666666"/></a:solidFill></a:lnB>'
  return (
    '<a:tr h="100"><a:tc><a:txBody><a:p><a:r><a:t>' +
    text +
    '</a:t></a:r></a:p></a:txBody><a:tcPr>' +
    ln +
    '</a:tcPr></a:tc></a:tr>'
  )
}

/** A cell that states its own fill alongside its borders. */
function filledCell(color: string): string {
  return (
    '<a:tr h="100"><a:tc><a:txBody><a:p><a:r><a:t>x</a:t></a:r></a:p></a:txBody>' +
    '<a:tcPr><a:solidFill><a:srgbClr val="' + color + '"/></a:solidFill>' +
    '<a:lnL w="12700"><a:solidFill><a:srgbClr val="666666"/></a:solidFill></a:lnL>' +
    '</a:tcPr></a:tc></a:tr>'
  )
}

describe('1. a bordered cell is not a filled cell', () => {
  it('does not count a border colour as the cell fill', () => {
    // The whole check hinges on this: every border carries its own solidFill, so a
    // descendant search would call every bordered cell filled and fix nothing.
    const report = tableFillReport(
      slideXml('<a:tblPr/>', [borderedCell(), borderedCell()]),
      '3'
    )
    expect(report).not.toBeNull()
    expect(report!.unfilled).toEqual([
      { row: 0, column: 0 },
      { row: 1, column: 0 }
    ])
  })

  it('reports a cell that states a fill as filled', () => {
    const report = tableFillReport(
      slideXml('<a:tblPr/>', [borderedCell(), filledCell('FF0000')]),
      '3'
    )
    expect(report!.unfilled).toEqual([{ row: 0, column: 0 }])
  })

  it('treats a self-closing tcPr as stating nothing', () => {
    const xml = slideXml('<a:tblPr/>', ['<a:tr h="100"><a:tc><a:txBody/><a:tcPr/></a:tc></a:tr>'])
    expect(tableFillReport(xml, '3')!.unfilled).toEqual([{ row: 0, column: 0 }])
  })
})

describe('2. the three conditions that leave a table alone', () => {
  it('skips a table that names a style id', () => {
    // A styled table inherits its palette; the banded colours are then correct.
    const xml = slideXml(
      '<a:tblPr><a:tableStyleId>{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}</a:tableStyleId></a:tblPr>',
      [borderedCell()]
    )
    const report = tableFillReport(xml, '3')!
    expect(report.style.hasStyleId).toBe(true)
    expect(report.unfilled).toEqual([])
  })

  it('treats a blank style id as no style id', () => {
    // PowerPoint writes the element with an empty body for "no style" often enough
    // that honouring it would leave exactly the tables we came to fix untouched.
    const xml = slideXml('<a:tblPr><a:tableStyleId></a:tableStyleId></a:tblPr>', [borderedCell()])
    const report = tableFillReport(xml, '3')!
    expect(report.style.hasStyleId).toBe(false)
    expect(report.unfilled).toEqual([{ row: 0, column: 0 }])
  })

  it('skips a table that states its own fill', () => {
    const xml = slideXml(
      '<a:tblPr><a:solidFill><a:srgbClr val="00FF00"/></a:solidFill></a:tblPr>',
      [borderedCell()]
    )
    const report = tableFillReport(xml, '3')!
    expect(report.style.statesFill).toBe(true)
    expect(report.unfilled).toEqual([])
  })

  it('returns null for an id the slide does not carry', () => {
    // A chart or a picture: leave the node alone rather than guess.
    expect(tableFillReport(slideXml('<a:tblPr/>', [borderedCell()]), '99')).toBeNull()
  })

  it('returns null for xml that does not parse', () => {
    expect(tableFillReport('<p:sld', '3')).toBeNull()
  })
})

describe('3. applying the report to the model', () => {
  /** The library's output for an unstyled table: every cell filled, borders alongside. */
  interface CellLike {
    fill?: { type: string; color: { value: string } }
    borders?: Record<string, { width: number }>
  }
  const node = (): { type: string; id: string; rows: CellLike[][] } => ({
    type: 'table',
    id: '3',
    rows: [
      [{ fill: { type: 'solid', color: { value: '#4F81BD' } }, borders: { bottom: { width: 1 } } }],
      [{ fill: { type: 'solid', color: { value: '#D0D8E8' } } }]
    ]
  })

  it('clears only the cells the report names', () => {
    const table = node()
    const repair = applyTableFillReport(table, {
      id: '3',
      style: { hasStyleId: false, statesFill: false },
      unfilled: [{ row: 0, column: 0 }]
    })
    expect(repair.clearedFills).toBe(1)
    expect(table.rows[0][0].fill).toBeUndefined()
    // The row the report did not name keeps its fill.
    expect(table.rows[1][0].fill).toEqual({ type: 'solid', color: { value: '#D0D8E8' } })
  })

  it('leaves borders untouched', () => {
    const table = node()
    applyTableFillReport(table, {
      id: '3',
      style: { hasStyleId: false, statesFill: false },
      unfilled: [{ row: 0, column: 0 }]
    })
    // Borders live in their own field and the renderer reads them independently, so
    // clearing a fill must not disturb them.
    expect(table.rows[0][0].borders).toEqual({ bottom: { width: 1 } })
  })

  it('does nothing when the report is empty', () => {
    const table = node()
    const repair = applyTableFillReport(table, {
      id: '3',
      style: { hasStyleId: true, statesFill: false },
      unfilled: []
    })
    expect(repair.clearedFills).toBe(0)
    expect(table.rows[0][0].fill).toBeDefined()
  })
})

describe('4. line spacing is reduced to what the stated row height allows', () => {
  /** The header cell of the real deck: 28pt, 150% spacing, 9 CJK characters. */
  const headerCell = () => ({
    textInsets: { top: 0, right: 66675, bottom: 0, left: 66675 },
    paragraphs: [
      {
        lineSpacing: { value: 1.5, unit: 'percent' },
        runs: [{ text: '第一次有丝分裂中期', fontSizePt: 28 }]
      }
    ]
  })
  // The real header row and column, in EMU.
  const ROW = [1280160]
  const COLS = [3799542, 1793314, 1793314, 1793314, 1793314]

  it('leaves a 150% heading alone: after the line-height fix it fits the 134px row', () => {
    // The header text sits in column 1 of the real table; column 0 is a 399px spacer
    // that holds a single space, so putting the heading there would need one line and
    // prove nothing.
    const table = { type: 'table', id: '3', rows: [[{ paragraphs: [] }, headerCell()]] }
    expect(tightenRowSpacing(table, ROW, [3799542, 1793314])).toBe(0)
    expect(table.rows[0][1].paragraphs[0].lineSpacing).toEqual({ value: 1.5, unit: 'percent' })
  })

  it('still tightens a 200% heading to what the row allows', () => {
    const cell = headerCell()
    cell.paragraphs[0].lineSpacing = { value: 2, unit: 'percent' }
    const table = { type: 'table', id: '3', rows: [[{ paragraphs: [] }, cell]] }
    const changed = tightenRowSpacing(table, ROW, [3799542, 1793314])
    expect(changed).toBe(1)
    // Nine CJK characters in a 174px text box need two lines. The row is 134.4px, of
    // which the text may claim 92% — 123.65px — leaving headroom for a font whose real
    // metrics run taller than the library's 1.15em line box. Two lines of 37.33px text
    // fit that at 1.656.
    const stored = table.rows[0][1].paragraphs[0].lineSpacing.value
    expect(stored).toBeCloseTo(1.656, 3)
    expect(stored).toBeGreaterThan(1.5)
  })

  it('counts each paragraph as its own line, the way the cell draws them', () => {
    // The real header is two paragraphs of five and four characters, not one string of
    // nine. Joined, the width model predicted 2 lines where the cell draws 3, so no
    // tightening happened and the third line was clipped by the row.
    const twoParagraphs = () => ({
      textInsets: { top: 0, right: 0, bottom: 0, left: 0 },
      paragraphs: [
        { lineSpacing: { value: 2, unit: 'percent' }, runs: [{ text: '第一次有丝', fontSizePt: 28 }] },
        { lineSpacing: { value: 2, unit: 'percent' }, runs: [{ text: '分裂中期', fontSizePt: 28 }] }
      ]
    })
    const table = { type: 'table', id: '3', rows: [[twoParagraphs()]] }
    const changed = tightenRowSpacing(table, ROW, COLS)
    expect(changed).toBe(1)
    // Five 28pt characters need 186.7px against 188.3px of column, so each paragraph is
    // one line and the cell is two — unless the borders are ignored, which is what made
    // the real header wrap.
    const stored = table.rows[0][0].paragraphs[0].lineSpacing.value
    expect(stored).toBeLessThan(1.725)
  })

  it('treats a wrapped paragraph as more than one line', () => {
    // Nine characters cannot fit the 188px column at 28pt, so this cell draws two lines
    // from a single paragraph and must be tightened the same way.
    const wrapped = {
      textInsets: { top: 0, right: 0, bottom: 0, left: 0 },
      paragraphs: [
        { lineSpacing: { value: 2, unit: 'percent' }, runs: [{ text: '第一次有丝分裂', fontSizePt: 28 }] }
      ]
    }
    // Index 1 is the 188px header column; index 0 is the wide spacer cell.
    const table = { type: 'table', id: '3', rows: [[{ paragraphs: [] }, wrapped]] }
    expect(tightenRowSpacing(table, ROW, [3799542, 1793314])).toBe(1)
    expect(table.rows[0][1].paragraphs[0].lineSpacing.value).toBeLessThan(1.725)
  })

  it('never leaves the text smaller than one natural line', () => {
    const table = { type: 'table', id: '3', rows: [[headerCell()]] }
    tightenRowSpacing(table, ROW, COLS)
    const stored = table.rows[0][0].paragraphs[0].lineSpacing.value
    expect(stored).toBeGreaterThanOrEqual(1)
  })

  it('leaves spacing alone when the row is tall enough already', () => {
    const table = { type: 'table', id: '3', rows: [[headerCell()]] }
    const changed = tightenRowSpacing(table, [4000000], COLS)
    expect(changed).toBe(0)
    expect(table.rows[0][0].paragraphs[0].lineSpacing).toEqual({ value: 1.5, unit: 'percent' })
  })

  it('never changes the row height', () => {
    const table = { type: 'table', id: '3', rows: [[headerCell()]] }
    const heights = [1280160]
    tightenRowSpacing(table, heights, COLS)
    expect(heights).toEqual([1280160])
  })

  it('leaves insets as the deck stated them', () => {
    const table = { type: 'table', id: '3', rows: [[headerCell()]] }
    tightenRowSpacing(table, ROW, COLS)
    // Shrinking the insets would move the text off the position PowerPoint draws it at.
    expect(table.rows[0][0].textInsets).toEqual({
      top: 0,
      right: 66675,
      bottom: 0,
      left: 66675
    })
  })

  it('does nothing without row heights', () => {
    const table = { type: 'table', id: '3', rows: [[headerCell()]] }
    expect(tightenRowSpacing(table, undefined, COLS)).toBe(0)
  })

  it('does nothing without column widths', () => {
    // Without a width the text is assumed to fit on one line, which can only ever leave
    // spacing alone. Guessing narrower would tighten tables that did not need it.
    const table = { type: 'table', id: '3', rows: [[headerCell()]] }
    expect(tightenRowSpacing(table, ROW, undefined)).toBe(0)
  })

  it('skips a cell that is already at natural height', () => {
    const cell = headerCell()
    cell.paragraphs[0].lineSpacing = { value: 1, unit: 'percent' }
    const table = { type: 'table', id: '3', rows: [[cell]] }
    expect(tightenRowSpacing(table, ROW, COLS)).toBe(0)
  })

  it('counts a Latin cell as half an em per character', () => {
    const cell = {
      textInsets: { top: 0, right: 0, bottom: 0, left: 0 },
      paragraphs: [
        {
          lineSpacing: { value: 1.5, unit: 'percent' },
          runs: [{ text: '2n', fontSizePt: 28 }]
        }
      ]
    }
    const table = { type: 'table', id: '3', rows: [[cell]] }
    // Two characters fit easily, so the 134px row needs no tightening.
    expect(tightenRowSpacing(table, ROW, COLS)).toBe(0)
  })
})

describe('5. a deck larger than the parser default still opens', () => {
  // The user's real deck is 277 MB of embedded video and fonts. The parser's flat 100 MB
  // default refused it, and the app reported that as "the file could not be parsed",
  // which sends the user to fix a file that is not broken.
  it('leaves the parser default as a floor for small files', () => {
    expect(parserInputLimit(2 * 1024 * 1024)).toBe(100 * 1024 * 1024)
    expect(parserInputLimit(0)).toBe(100 * 1024 * 1024)
    // A nonsense length must not produce a nonsense ceiling.
    expect(parserInputLimit(Number.NaN)).toBe(100 * 1024 * 1024)
    expect(parserInputLimit(-1)).toBe(100 * 1024 * 1024)
  })

  it('admits a real oversized courseware deck', () => {
    const realDeck = 290_555_234
    expect(parserInputLimit(realDeck)).toBeGreaterThan(realDeck)
  })

  it('scales with the file so a legitimate deck is never refused for its own size', () => {
    for (const size of [120 * 1024 * 1024, 600 * 1024 * 1024, 2 * 1024 * 1024 * 1024]) {
      expect(parserInputLimit(size)).toBeGreaterThan(size)
    }
  })
})

describe('6. an empty paragraph keeps its line', () => {
  // The 第三课时 courseware reserves space for two pictures with four empty paragraphs in
  // its text box. The library writes each paragraph as a div, and an empty div has no
  // line box, so the text below slid up over the pictures.
  const css = readSource('src/renderer/src/styles/pptx.css')

  it('gives an empty paragraph a line box without printing a glyph', () => {
    const rule = /\[data-rpv-text-paragraph\]:empty::before\s*\{([^}]*)\}/.exec(css)
    expect(rule).not.toBeNull()
    // A zero-width space: it occupies a line but draws nothing.
    expect(rule?.[1]).toMatch(/content:\s*'\\200B'/)
  })

  it('does not let the rule apply to a paragraph that has text', () => {
    // :empty is what makes this safe: a paragraph with a run never matches, so real text
    // is unaffected.
    expect(css).toContain('[data-rpv-text-paragraph]:empty')
  })
})

describe('7. the real courseware, slide 35', () => {
  let report: ReturnType<typeof tableFillReport> = null
  let xml = ''

  beforeAll(async () => {
    if (!hasDeck) return
    const files = unzipSync(new Uint8Array(readFileSync(DECK)), {
      filter: ({ name }) => name === 'ppt/slides/slide35.xml'
    })
    xml = new TextDecoder().decode(files['ppt/slides/slide35.xml'])
    report = tableFillReport(xml, '3')
  })

  it.runIf(hasDeck)('finds the table and reports no style id', () => {
    expect(report).not.toBeNull()
    expect(report!.style.hasStyleId).toBe(false)
    expect(report!.style.statesFill).toBe(false)
  })

  it.runIf(hasDeck)('reports all fifteen cells as stating no fill', () => {
    // 3 rows of 5. Every one of them states only its four borders.
    expect(report!.unfilled).toHaveLength(15)
  })

  it.runIf(hasDeck)('the deck never mentions the library default colour', () => {
    // 4F81BD is accent1, which the parser used for the header. Its absence is the
    // proof that the blue came from the library and not from the deck.
    expect(xml.toUpperCase()).not.toContain('4F81BD')
  })

  it.runIf(hasDeck)('every tcPr in the table is borders and nothing else', () => {
    const doc = new DOMParser().parseFromString(xml, 'text/xml')
    const tcs = doc.getElementsByTagName('a:tc')
    expect(tcs.length).toBe(15)
    for (let i = 0; i < tcs.length; i++) {
      const tcPr = tcs[i].getElementsByTagName('a:tcPr')[0]
      expect(isBorderOnly(tcPr)).toBe(true)
    }
  })

  it.runIf(hasDeck)('repairs fills and heading spacing through the actual deck loader', async () => {
    await initWasm(new Uint8Array(readFileSync('src/renderer/public/assets/pptx/pptx_wasm_bg.wasm')))
    const loaded = await loadWithReactPptx(async () => new Uint8Array(readFileSync(DECK)))
    const table = loaded?.presentation.document.slides[34].nodes.find((node) => node.type === 'table')
    expect(table?.rows.flat()).toHaveLength(15)
    expect(table?.rows.flat().every((cell) => cell.fill === undefined)).toBe(true)
    const heading = table?.rows[0][1]
    expect(heading?.borders?.bottom).toBeDefined()
    expect(heading?.paragraphs.some((p) => p.runs.some((run) => run.text.includes('第一次')))).toBe(true)
    const spacing = heading?.paragraphs[0].lineSpacing
    // After the line-height fix 150% is directly 1.5 and fits the row: no tightening.
    expect(typeof spacing === 'object' ? spacing.value : spacing).toBe(1.5)
    expect(table?.rowHeights?.[0]).toBe(1280160)
  }, 120_000)
})