/**
 * Recovering the fill a table cell actually states, which the library does not do.
 *
 * When a table carries no tableStyleId, the parser synthesises a themed band palette
 * (accent1 for the header, light tints for the banded rows) and puts it in the model as
 * each cell's fill. The renderer then paints it, so a table that states only borders —
 * which is what a deck means when it says "no fill" — comes out as a solid blue block
 * that hides whatever is behind it.
 *
 * The information needed to tell the two apart survives in the OOXML: a cell that states
 * a fill has a fill element as a direct child of its tcPr, and a cell that states only
 * borders has nothing but lnL/lnR/lnT/lnB. So this module reads the slide part, finds the
 * table by shape id, and reports which cells stated nothing.
 *
 * Deliberately narrow. A table is only touched when all three hold:
 *   - its tblPr has no non-empty tableStyleId
 *   - the table itself states no fill
 *   - the cell states no fill
 * Any one of those being present means the deck said something, and the library's output
 * is then either correct or at least not ours to override.
 */

import { parseXml } from './xml'

/** The four sides a cell border can occupy. Everything else in tcPr is not a border. */
const BORDER_TAGS = new Set(['lnL', 'lnR', 'lnT', 'lnB', 'lnTlToBr', 'lnBlToTr'])

/** Fill elements OOXML allows inside a tcPr or tblPr. */
const FILL_TAGS = new Set(['noFill', 'solidFill', 'gradFill', 'pattFill', 'blipFill', 'grpFill'])

/**
 * What a table's own properties say.
 *
 * A table with a style id inherits a whole palette from that style, so the library's
 * banded colours are the right answer and nothing here applies.
 */
export interface TableStyleState {
  /** The tblPr element, when the table has one. */
  hasStyleId: boolean
  /** True when the table element itself states a fill. */
  statesFill: boolean
}

/** A cell that states no fill of its own, addressed by position. */
export interface UnfilledCell {
  row: number
  column: number
}

/** Everything this module decided about one table. */
export interface TableFillReport {
  /** The shape id the table was found under. */
  id: string
  style: TableStyleState
  /**
   * Cells that stated no fill.
   *
   * Empty when the table is styled or states its own fill: the caller then leaves the
   * model alone.
   */
  unfilled: UnfilledCell[]
}

/** Read the element children of a node, skipping text and comments. */
function elementChildren(node: Element | null): Element[] {
  if (!node) return []
  const out: Element[] = []
  const list = node.childNodes
  for (let i = 0; i < list.length; i++) {
    const el = list[i] as Element
    if (el.nodeType === 1) out.push(el)
  }
  return out
}

/** The local name of an element, without its namespace prefix. */
function nameOf(node: Element): string {
  return node.localName ?? node.nodeName.replace(/^.*:/, '')
}

/**
 * True when a container holds a fill element as a direct child.
 *
 * Only direct children count. A tcPr's borders each contain their own solidFill — that is
 * the line's colour, not the cell's fill — so searching descendants would report every
 * bordered cell as filled and defeat the whole check.
 */
function statesFill(container: Element | null): boolean {
  return elementChildren(container).some((el) => FILL_TAGS.has(nameOf(el)))
}

/**
 * The tableStyleId of a tblPr, or null when it has none or it is blank.
 *
 * A whitespace-only value is treated as absent: PowerPoint writes the element with an
 * empty body for "no style" often enough that honouring it as a style would leave the
 * synthetic palette in place for exactly the tables this is meant to fix.
 */
function styleIdOf(tblPr: Element | null): string | null {
  if (!tblPr) return null
  for (const el of elementChildren(tblPr)) {
    if (nameOf(el) !== 'tableStyleId') continue
    const value = (el.textContent ?? '').trim()
    return value.length > 0 ? value : null
  }
  return null
}

/**
 * Find the graphicFrame whose shape id matches, then the table inside it.
 *
 * The id is the join key between the parsed model and the source part: the model's table
 * node carries id="3" and the XML has <p:cNvPr id="3"> on the frame that holds it. Matching
 * by position instead would break on a slide whose frames were reordered by an editor.
 */
function findTable(xml: Document, id: string): Element | null {
  const frames = xml.getElementsByTagName('p:graphicFrame')
  const fallback = xml.getElementsByTagName('graphicFrame')
  const list = frames.length > 0 ? frames : fallback
  for (let i = 0; i < list.length; i++) {
    const frame = list[i]
    const nv = elementChildren(frame).find((el) => nameOf(el) === 'nvGraphicFramePr')
    const cNvPr = elementChildren(nv ?? null).find((el) => nameOf(el) === 'cNvPr')
    if (!cNvPr || cNvPr.getAttribute('id') !== id) continue
    // The table is a few levels down: graphic > graphicData > tbl.
    const tables = frame.getElementsByTagName('a:tbl')
    if (tables.length > 0) return tables[0]
    const bare = frame.getElementsByTagName('tbl')
    if (bare.length > 0) return bare[0]
  }
  return null
}

/** The rows of a table, in document order. */
function rowsOf(table: Element): Element[] {
  return elementChildren(table).filter((el) => nameOf(el) === 'tr')
}

/** The cells of a row, in document order. */
function cellsOf(row: Element): Element[] {
  return elementChildren(row).filter((el) => nameOf(el) === 'tc')
}

/**
 * Work out which cells of a table stated no fill.
 *
 * Returns null when the slide has no table with that id — a chart, a picture, or a shape
 * the model mislabelled — so the caller can leave the node untouched rather than guess.
 */
export function tableFillReport(xmlText: string, id: string): TableFillReport | null {
  const doc = parseXml(xmlText)
  if (!doc) return null
  return tableFillReportFromDocument(doc, id)
}

/**
 * The same report from a part that has already been parsed.
 *
 * A slide with four tables used to inflate and parse its part four times, because every
 * call took the XML text and started again. The caller parses once and passes the document.
 */
export function tableFillReportFromDocument(doc: Document, id: string): TableFillReport | null {
  const table = findTable(doc, id)
  if (!table) return null

  const tblPr = elementChildren(table).find((el) => nameOf(el) === 'tblPr') ?? null
  const styleId = styleIdOf(tblPr)
  const style: TableStyleState = {
    hasStyleId: styleId !== null,
    statesFill: statesFill(tblPr)
  }

  // A styled table inherits its palette; a table that states a fill was told what to look
  // like. Neither is ours to override, so the caller gets an empty list.
  if (style.hasStyleId || style.statesFill) return { id, style, unfilled: [] }

  const unfilled: UnfilledCell[] = []
  rowsOf(table).forEach((row, rowIndex) => {
    cellsOf(row).forEach((cell, columnIndex) => {
      const tcPr = elementChildren(cell).find((el) => nameOf(el) === 'tcPr') ?? null
      if (!statesFill(tcPr)) unfilled.push({ row: rowIndex, column: columnIndex })
    })
  })

  return { id, style, unfilled }
}

/**
 * True when a tcPr's only children are borders and other non-fill decoration.
 *
 * Exported for the tests, which need to assert that a bordered-but-unfilled cell is
 * recognised as unfilled. The border tags are listed rather than assumed so that a future
 * fill element cannot slip through by being added to the format.
 */
export function isBorderOnly(tcPr: Element | null): boolean {
  const kids = elementChildren(tcPr)
  if (kids.length === 0) return true
  return kids.every((el) => BORDER_TAGS.has(nameOf(el)))
}

/* --------------------------------------------------------------- model repair */

/**
 * The parts of a parsed table node this module needs.
 *
 * Declared structurally rather than imported from the library: the library's types are
 * large and this only touches four fields. It also keeps the module testable with a plain
 * object.
 */
export interface TableCellLike {
  fill?: unknown
  paragraph?: unknown
  paragraphs?: Array<Record<string, unknown>>
  textInsets?: Record<string, number>
  /** Only the widths are read: they are subtracted from the space text can use. */
  borders?: Partial<Record<'top' | 'right' | 'bottom' | 'left', { width?: number }>>
}

interface TableNodeLike {
  type?: string
  id?: string
  rows?: TableCellLike[][]
}

/** What a repair pass did, for the caller to report or assert on. */
export interface TableRepair {
  /** Shape id of the table that was touched. */
  id: string
  /** How many cells lost a fill the library had invented. */
  clearedFills: number
  /** How many cells had their line spacing tightened to fit the stated row height. */
  tightenedSpacing: number
}

/** EMU per CSS pixel: 914400 EMU per inch, 96 pixels per inch. */
const EMU_PER_PX = 914400 / 96

/**
 * PowerPoint's own single-line factor, which the library also uses.
 *
 * Kept in step with the renderer: it multiplies a paragraph's line spacing by this to get
 * a CSS line-height, so any fit calculation has to use the same number or it will disagree
 * with what actually gets drawn. A CJK face (宋体/黑体) draws a single 28pt line about
 * 1.2em tall, not the 1.15em a Latin face uses; 1.15 left every later line short and
 * pushed answer frames off their blanks (mut page 6, chr2 page 12). 1.33 overshot the
 * other way and moved the early answers below their lines.
 */
const SINGLE_LINE_HEIGHT = 1.2

/** The largest line-height the tightening step will leave behind. */
const MAX_LINE_HEIGHT = 1.2

/**
 * How much of the stated row height the text is allowed to claim.
 *
 * A line box at 1.2em is the library's model of a CJK line, and the browser rounds each
 * line's height independently. On this deck's header row the difference is the whole
 * problem: two 28pt lines at the deck's 150% need exactly 134.4px of a 134.4px row, and the row is
 * laid out with its padding zeroed so nothing absorbs the shortfall. Holding text to 92%
 * of the row leaves headroom so a font whose metrics run slightly tall does not push the
 * second line past the edge.
 */
const ROW_FILL_TARGET = 0.92

/**
 * Clear the fills the library invented for a table that states none.
 *
 * Only the cells the report names are touched. A cell that stated its own fill keeps it,
 * and borders are not mentioned here at all — they live in a different field and the
 * renderer reads them independently, so leaving them alone is what preserves them.
 */
export function applyTableFillReport(node: TableNodeLike, report: TableFillReport): TableRepair {
  const repair: TableRepair = { id: report.id, clearedFills: 0, tightenedSpacing: 0 }
  if (report.unfilled.length === 0) return repair
  const rows = node.rows ?? []

  for (const cell of report.unfilled) {
    const row = rows[cell.row]
    if (!row) continue
    const target = row[cell.column]
    if (!target) continue
    if (target.fill === undefined) continue
    // Undefined rather than {type:'none'}: the renderer's fill() returns undefined for
    // both, and leaving the key off keeps the model honest about what the deck said.
    delete target.fill
    repair.clearedFills++
  }

  return repair
}

/** The tallest run size in a cell, in points. */
function maxFontSizePt(cell: TableCellLike): number {
  let best = 0
  for (const paragraph of cell.paragraphs ?? []) {
    const runs = (paragraph.runs ?? []) as Array<{ fontSizePt?: number }>
    for (const run of runs) {
      if (typeof run.fontSizePt === 'number' && run.fontSizePt > best) best = run.fontSizePt
    }
  }
  return best
}

/** The text of one paragraph, which is the unit a line break is measured in. */
function paragraphText(paragraph: Record<string, unknown>): string {
  const runs = (paragraph.runs ?? []) as Array<{ text?: string }>
  let text = ''
  for (const run of runs) text += run.text ?? ''
  return text
}

/** The line spacing multiplier a cell's paragraphs ask for, as a CSS line-height. */
function requestedLineHeight(cell: TableCellLike): number {
  let best = 0
  for (const paragraph of cell.paragraphs ?? []) {
    const spacing = paragraph.lineSpacing as { value?: number; unit?: string } | undefined
    if (!spacing || spacing.unit !== 'percent' || typeof spacing.value !== 'number') continue
    const height = spacing.value * SINGLE_LINE_HEIGHT
    if (height > best) best = height
  }
  return best
}

/**
 * Estimate how many lines one paragraph needs at a given column width.
 *
 * A rough width model is enough here because the decision it feeds is coarse: whether the
 * text needs two lines or three. East Asian characters are taken as one em and everything
 * else as half an em, which is what these fonts actually measure and errs towards
 * predicting more lines, not fewer.
 */
function estimatedLines(text: string, fontPx: number, columnPx: number): number {
  if (fontPx <= 0 || columnPx <= 0) return 1
  let ems = 0
  for (const ch of text) {
    // CJK, fullwidth forms and CJK punctuation are full-width; the rest half.
    ems += /[\u1100-\u115F\u2E80-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE6F\uFF00-\uFF60\uFFE0-\uFFE6]/.test(
      ch
    )
      ? 1
      : 0.5
  }
  const widthPx = ems * fontPx
  return Math.max(1, Math.ceil(widthPx / columnPx))
}

/**
 * Tighten line spacing so a cell's text fits the row height the deck states.
 *
 * The library lays a fixed-height row out as an absolutely positioned text box with its
 * padding zeroed, so the line-height is the only thing between the text and the row's
 * edge. A 28pt heading at 150% spacing in this deck needs 2 lines * 28pt * 1.5 * 1.2,
 * which is 134.4px of a 134.4px row: the fit calculation only tightens when a font's
 * metrics make the text need more than the row states.
 *
 * PowerPoint sizes the row for two lines, so the fix cannot be "make the text smaller":
 * what can move is the multiplier the library applies on top. With a CJK face a 150%
 * line is 1.5 * 1.2 = 1.8em, and a font whose metrics run taller can overflow this fixed
 * row, so the fit calculation
 * reduces it until the two lines fit.
 *
 * So the multiplier is reduced until the required number of lines fits, never below one
 * line at the natural height. Row height and text insets are both left exactly as stated:
 * the graphic frame's extent depends on the height, and the insets are the deck's own
 * margins.
 *
 * Returns the number of cells changed.
 */
export function tightenRowSpacing(
  node: TableNodeLike,
  rowHeightsEmu: number[] | undefined,
  columnWidthsEmu?: number[]
): number {
  const rows = node.rows ?? []
  if (!rowHeightsEmu || rowHeightsEmu.length === 0) return 0
  let changed = 0

  rows.forEach((row, rowIndex) => {
    const heightEmu = rowHeightsEmu[rowIndex]
    if (!heightEmu || heightEmu <= 0) return
    const rowHeightPx = heightEmu / EMU_PER_PX

    row.forEach((cell, columnIndex) => {
      const fontPt = maxFontSizePt(cell)
      if (fontPt <= 0) return
      const requested = requestedLineHeight(cell)
      if (requested <= MAX_LINE_HEIGHT) return

      const insets = cell.textInsets ?? {}
      const vertical =
        ((insets.top ?? 0) + (insets.bottom ?? 0)) / EMU_PER_PX
      // The height the text may claim, leaving the rest as headroom against a font whose
      // real metrics run taller than the 1.2em CJK line box the library assumes.
      const available = (rowHeightPx - vertical) * ROW_FILL_TARGET
      if (available <= 0) return

      const fontPx = fontPt * (96 / 72)
      // One line at natural height is the floor. A cell whose text cannot fit even then
      // is a deck sizing problem, and shrinking the text would misrepresent it.
      if (fontPx * SINGLE_LINE_HEIGHT > available) return

      const columnEmu = columnWidthsEmu?.[columnIndex]
      const columnPx = columnEmu && columnEmu > 0 ? columnEmu / EMU_PER_PX : 0
      const horizontal =
        ((insets.left ?? 0) + (insets.right ?? 0)) / EMU_PER_PX
      // The cell's own borders take width too. They are drawn inside the column because
      // the library uses border-collapse, and on this deck they are the difference
      // between the header's five characters fitting one line and wrapping to two.
      const borders = cell.borders ?? {}
      const borderPx = (borders.left?.width ?? 0) + (borders.right?.width ?? 0)
      const textWidthPx = columnPx > 0 ? columnPx - horizontal - borderPx : 0

      // How many lines the text needs at the column width it actually has. Summed per
      // paragraph, because a paragraph always starts a new line: joining the runs first
      // measured "第一次有丝" + "分裂中期" as one 9-character string, predicted 2 lines
      // where the cell really draws 3 (2 + 1), and so left the spacing that clipped it.
      // Without a column width the text is assumed to fit on one line, which is the
      // conservative choice: it only ever tightens spacing that had room to be tightened.
      const lines = textWidthPx > 0
        ? (cell.paragraphs ?? []).reduce(
            (total, paragraph) => total + estimatedLines(paragraphText(paragraph), fontPx, textWidthPx),
            0
          ) || 1
        : 1

      // The largest multiplier at which those lines still fit the row.
      const fits = available / (lines * fontPx)
      if (fits >= requested) return

      const target = Math.max(1, Math.min(fits, requested))
      for (const paragraph of cell.paragraphs ?? []) {
        const spacing = paragraph.lineSpacing as { value?: number; unit?: string } | undefined
        if (!spacing || spacing.unit !== 'percent' || typeof spacing.value !== 'number') continue
        if (spacing.value * SINGLE_LINE_HEIGHT <= MAX_LINE_HEIGHT) continue
        // Stored as the multiplier PowerPoint means, without the library's own factor.
        paragraph.lineSpacing = { value: target / SINGLE_LINE_HEIGHT, unit: 'percent' }
      }
      changed++
    })
  })

  return changed
}
