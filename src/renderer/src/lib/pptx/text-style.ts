/**
 * Text style inheritance for OOXML slides.
 *
 * A real deck states very little text formatting on the run. A teaching slide says
 * "this is a body placeholder" and the 28pt size, the line spacing and the space
 * before each paragraph live in the slide master's p:txStyles, sometimes via the
 * layout's placeholder list style. Reading only <a:rPr sz> therefore rendered every
 * such paragraph at the fallback size, which moved answer boxes away from the text
 * they belong to.
 *
 * The chain, most specific first:
 *   paragraph <a:pPr><a:defRPr>
 *   shape <p:txBody><a:lstStyle>
 *   slideLayout placeholder <a:lstStyle>
 *   slideMaster <p:txStyles> titleStyle / bodyStyle / otherStyle
 *   fallback
 *
 * Only the properties the renderer can draw are carried: font size, line spacing
 * and the space before and after a paragraph. A property no level defines stays
 * undefined so the caller can fall through to its own default.
 */

import { attr, attrNum, child, localName } from './xml'

/** Points to CSS pixels at 96 DPI. OOXML sizes are in points. */
/** Points to CSS pixels at 96 DPI. OOXML sizes are in points. */
const PT_TO_PX = 96 / 72

/**
 * Converts an OOXML line-spacing percentage into a CSS line-height multiple.
 *
 * OOXML's 100% means "single spacing" as PowerPoint lays it out, which already includes
 * the font's own ascent and descent. CSS line-height:1 does not add that leading, so a
 * straight 1:1 mapping renders visibly tighter than PowerPoint.
 *
 * 1.12 is the factor that puts a typical Chinese face in the same place. At 1.2 an
 * authored 120% rendered at 1.44x, roughly two extra lines over an eight-line block, and
 * the last line fell out of the frame. Tightening it to 1.04 kept such a block inside its
 * box, but left page 59 about half a line short of PowerPoint and dropped the red D below
 * its bracket. 1.12 sits between the two: an authored 120% lands at about 1.34, a plain
 * 100% at 1.12.
 *
 * This is a calibration with a trade-off in it, not a bug fix. The tight factor avoided
 * overflow on the dense pages; the looser one matches PowerPoint on the sparse ones. If a
 * page that used to fit starts overflowing again, that is this number being wrong for that
 * page — not something to paper over by nudging something else.
 *
 * 100% still converts to less than DEFAULT_LINE_HEIGHT (1.18), so a paragraph that states
 * 100% is still slightly tighter than one that states nothing. The inversion is smaller now
 * (1.12 against 1.18, where it was 1.04) but it is not gone; removing it means changing the
 * default, which moves every paragraph in every deck.
 *
 * It is an empirical calibration against rendered output, not a value from the spec: the
 * spec does not define the glyph leading a font contributes, so no closed form exists.
 */
export const SPC_PCT_TO_LINE_HEIGHT = 1.12

/**
 * A length as a CSS string with its unit.
 *
 * Line heights must carry a unit. A bare number is a multiple of the font size, so
 * an absolute 30px handed to React as 30 renders at 3000% — the bug that pushed
 * text out of its box and left the answer marks floating away from it.
 */
export function pxString(value: number): string {
  return value.toFixed(2) + 'px'
}

/** The formatting one outline level contributes. */
export interface LevelStyle {
  /** Font size in px, converted from a:defRPr@sz, which is 1/100 pt. */
  size?: number
  /**
   * Line height from a:lnSpc, as CSS accepts it.
   *
   * spcPct is a multiple of single spacing, so it stays a bare number; spcPts is
   * an absolute length, so it carries 'px'. A bare number from spcPts would be read
   * by the browser as a multiple of the font size, turning 30px into 3000%.
   */
  lineHeight?: number | string
  /** Space before the paragraph in px, from a:spcBef. */
  spaceBefore?: number
  /** Space after the paragraph in px, from a:spcAft. */
  spaceAfter?: number
  /** Latin typeface from a:defRPr's <a:latin>, before any theme reference is resolved. */
  latinFont?: string
  /** East Asian typeface from a:defRPr's <a:ea>. */
  eaFont?: string
}

/** Nine outline levels, level 0 first. A hole means that level states nothing. */
export type LevelStyles = Array<LevelStyle | undefined>

/** The three style sets a slide master declares. */
export interface MasterTextStyles {
  title?: LevelStyles
  body?: LevelStyles
  other?: LevelStyles
}

/**
 * Read a font size from a run-properties element.
 *
 * a:defRPr and a:rPr share this attribute, and both write it in hundredths of a
 * point: sz="2800" is 28pt, which is 37.33px at 96 DPI.
 */
export function sizeOfRPr(rPr: Element | null): number | undefined {
  const raw = attrNum(rPr, 'sz', NaN)
  if (!Number.isFinite(raw) || raw <= 0) return undefined
  return (raw / 100) * PT_TO_PX
}

/** Line spacing of one outline level, from a:lnSpc. */
function readLineHeight(lvl: Element): number | string | undefined {
  const lnSpc = child(lvl, 'lnSpc')
  if (!lnSpc) return undefined
  const percent = attrNum(child(lnSpc, 'spcPct'), 'val', NaN)
  if (Number.isFinite(percent) && percent > 0) {
    return (percent / 100000) * SPC_PCT_TO_LINE_HEIGHT
  }
  const points = attrNum(child(lnSpc, 'spcPts'), 'val', NaN)
  if (Number.isFinite(points) && points > 0) return pxString((points / 100) * PT_TO_PX)
  return undefined
}

/**
 * Space before or after a paragraph, from a:spcBef or a:spcAft.
 *
 * Only the absolute form is read. The percentage form is relative to the line
 * height, and resolving it here would mean guessing which font size applies; the
 * paragraph-level reader in text.ts has always ignored it too, so ignoring it here
 * keeps the two consistent rather than making inherited and direct spacing mean
 * different things.
 */
function readSpace(lvl: Element, name: 'spcBef' | 'spcAft'): number | undefined {
  const el = child(lvl, name)
  if (!el) return undefined
  const points = attrNum(child(el, 'spcPts'), 'val', NaN)
  if (Number.isFinite(points) && points > 0) return (points / 100) * PT_TO_PX
  return undefined
}

/** One lvlNpPr element as a LevelStyle. */
function readLevelStyle(lvl: Element): LevelStyle {
  const out: LevelStyle = {}
  const defRPr = child(lvl, 'defRPr')
  const size = sizeOfRPr(defRPr)
  if (size !== undefined) out.size = size

  // Fonts live on the same defRPr as the size. A deck's global default style names them
  // once — Times New Roman for Latin, 宋体 for Chinese — and every run without its own
  // typeface is meant to use them. Without this the renderer fell back to the theme's
  // Microsoft YaHei, whose advance widths differ, so a line of text and a line of
  // red "=" signs placed to line up with it no longer did.
  const latin = attr(child(defRPr, 'latin'), 'typeface')
  if (latin) out.latinFont = latin
  const ea = attr(child(defRPr, 'ea'), 'typeface')
  if (ea) out.eaFont = ea

  const lineHeight = readLineHeight(lvl)
  if (lineHeight !== undefined) out.lineHeight = lineHeight
  const before = readSpace(lvl, 'spcBef')
  if (before !== undefined) out.spaceBefore = before
  const after = readSpace(lvl, 'spcAft')
  if (after !== undefined) out.spaceAfter = after
  return out
}

/**
 * Read every lvl1pPr..lvl9pPr a container holds.
 *
 * The same shape serves all three sources: a:lstStyle, p:titleStyle, p:bodyStyle
 * and p:otherStyle each hold outline levels under the same names.
 */
export function parseLevelStyles(container: Element | null): LevelStyles | undefined {
  if (!container) return undefined
  const levels: LevelStyles = []
  let found = false

  for (const node of Array.from(container.childNodes)) {
    if (node.nodeType !== 1) continue
    const el = node as Element
    const match = /^lvl([1-9])pPr$/.exec(localName(el))
    if (!match) continue
    levels[Number(match[1]) - 1] = readLevelStyle(el)
    found = true
  }

  return found ? levels : undefined
}

/** Read a slide master's p:txStyles. */
export function parseTxStyles(root: Element | null): MasterTextStyles | undefined {
  const txStyles = child(root, 'txStyles')
  if (!txStyles) return undefined
  const styles: MasterTextStyles = {
    title: parseLevelStyles(child(txStyles, 'titleStyle')),
    body: parseLevelStyles(child(txStyles, 'bodyStyle')),
    other: parseLevelStyles(child(txStyles, 'otherStyle'))
  }
  return styles.title || styles.body || styles.other ? styles : undefined
}

/**
 * Which master style set a placeholder draws from.
 *
 * PowerPoint picks by placeholder role, not by the shape's position: a centred
 * title and a plain title both use titleStyle, and a subtitle is body text. A shape
 * that is not a placeholder uses otherStyle, which is the set that carries the
 * default size for free-floating text boxes.
 */
export function masterStyleFor(
  master: MasterTextStyles | undefined,
  placeholderType: string | null
): LevelStyles | undefined {
  if (!master) return undefined
  if (placeholderType === null) return master.other
  const type = placeholderType.toLowerCase()
  if (type === 'title' || type === 'ctrtitle') return master.title
  if (type === 'body' || type === 'subtitle' || type === 'obj') return master.body
  return master.other
}

/**
 * The formatting in effect at one outline level.
 *
 * The chain is ordered most specific first and merged one property at a time, so a
 * master that sets only the size still loses its spacing to a layout that sets it.
 */
export function levelStyleAt(chain: LevelStyles[], level: number): LevelStyle | undefined {
  let out: LevelStyle | undefined
  for (const styles of chain) {
    const entry = styles[level]
    if (!entry) continue
    if (!out) out = {}
    if (out.size === undefined && entry.size !== undefined) out.size = entry.size
    if (out.lineHeight === undefined && entry.lineHeight !== undefined) out.lineHeight = entry.lineHeight
    if (out.spaceBefore === undefined && entry.spaceBefore !== undefined) out.spaceBefore = entry.spaceBefore
    if (out.spaceAfter === undefined && entry.spaceAfter !== undefined) out.spaceAfter = entry.spaceAfter
    if (out.latinFont === undefined && entry.latinFont !== undefined) out.latinFont = entry.latinFont
    if (out.eaFont === undefined && entry.eaFont !== undefined) out.eaFont = entry.eaFont
  }
  return out
}