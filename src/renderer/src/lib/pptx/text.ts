/**
 * Text body parsing.
 *
 * A teaching deck lives or dies on its text: bullet levels, per-run emphasis and
 * paragraph alignment all have to survive. Sizes are converted to px once, and
 * bullet glyphs are resolved to a literal character so the renderer never needs to
 * know about numbering schemes.
 *
 * A run almost never carries its own size. The paragraph, the shape's list style,
 * the layout placeholder and the master's p:txStyles each get a chance to state
 * one, and the answer is the first that does. Reading only <a:rPr sz> rendered every
 * such paragraph at the fallback size, which is why a 28pt body came out default-
 * sized and the answer boxes drifted away from the text they belong to.
 */

import type { TextBody, TextParagraph, TextRun } from './types'
import { emu, resolveColor } from './fill'
import type { Theme } from './theme'
import { attr, attrBool, attrNum, child, children, first, localName } from './xml'
import { levelStyleAt, parseLevelStyles, pxString, sizeOfRPr, type LevelStyles } from './text-style'

/**
 * Line height used when neither the paragraph nor any inherited level declares one.
 *
 * PowerPoint's single spacing, near enough to measure against a real deck.
 */
const DEFAULT_LINE_HEIGHT = 1.18

/** Default size when neither the run, the paragraph nor any list style says. */
const DEFAULT_SIZE_PX = 18

/**
 * The last resort in every font stack.
 *
 * A run that names only a Latin face still has to render Chinese somewhere, and a
 * bare generic family renders it in whatever the platform picks. Naming a CJK face
 * first keeps the advance widths close to what PowerPoint used.
 */
const CJK_FALLBACK = '"Microsoft YaHei", "PingFang SC", sans-serif'

/** Resolve one typeface attribute, following a +mn-lt / +mj-ea theme reference. */
function typefaceOf(el: Element | null, theme: Theme, isHeading: boolean): string | undefined {
  const direct = attr(el, 'typeface')
  if (!direct) return undefined
  if (!direct.startsWith('+')) return direct
  if (direct === '+mj-lt') return theme.fonts.majorLatin
  if (direct === '+mn-lt') return theme.fonts.minorLatin
  if (direct === '+mj-ea') return theme.fonts.majorEastAsian
  if (direct === '+mn-ea') return theme.fonts.minorEastAsian
  return isHeading ? theme.fonts.majorLatin : theme.fonts.minorLatin
}

/**
 * The CSS font-family for a run.
 *
 * Latin and East Asian typefaces are separate attributes and both may be set: a deck
 * that writes latin="Times New Roman" ea="楷体" wants Times for the Latin letters and
 * 楷体 for the Chinese ones, in the same paragraph. Returning only one of them gave
 * every character the same face, and because the two have different advance widths
 * the line broke at the wrong place — the text then ran past the box and the fixed
 * answer marks no longer sat over the brackets they belong to.
 *
 * The order is what makes CSS do the right thing per character: the browser walks the
 * list for each character in turn, so Latin resolves from the first entry and CJK
 * falls through to the second.
 */
function resolveFont(rPr: Element | null, theme: Theme, isHeading: boolean): string | undefined {
  const latin = typefaceOf(child(rPr, 'latin'), theme, isHeading)
  const ea = typefaceOf(child(rPr, 'ea'), theme, isHeading)

  if (latin && ea) return `"${latin}", "${ea}", ${CJK_FALLBACK}`
  if (ea) return `"${ea}", ${CJK_FALLBACK}`
  if (latin) return `"${latin}", ${CJK_FALLBACK}`
  // Nothing stated: the theme's own pair, which is what PowerPoint would use.
  const themeLatin = isHeading ? theme.fonts.majorLatin : theme.fonts.minorLatin
  const themeEa = isHeading ? theme.fonts.majorEastAsian : theme.fonts.minorEastAsian
  return `"${themeLatin}", "${themeEa}", ${CJK_FALLBACK}`
}

/** Bullet glyph for a paragraph, from the explicit buChar or the auto numbering. */
function bulletFor(pPr: Element | null, level: number): { char: string; indent: number } | undefined {
  if (!pPr) return undefined
  if (child(pPr, 'buNone')) return undefined

  const buChar = child(pPr, 'buChar')
  if (buChar) {
    const char = attr(buChar, 'char') ?? '•'
    return { char, indent: 18 + level * 18 }
  }

  const buAutoNum = child(pPr, 'buAutoNum')
  if (buAutoNum) {
    const type = attr(buAutoNum, 'type') ?? 'arabicPeriod'
    const marker = type.startsWith('arabic') ? '1.' : type.startsWith('alphaLc') ? 'a.' : '•'
    return { char: marker, indent: 18 + level * 18 }
  }

  // Paragraphs at level 0 without an explicit bullet are usually body text, but
  // PowerPoint still shows a bullet when the list style asks for one, so default
  // to a bullet for indented levels only.
  if (level > 0) return { char: '•', indent: 18 + level * 18 }
  return undefined
}

/**
 * Options threaded from the slide parser.
 *
 * The style chain is passed in rather than read here because only the slide parser
 * knows which layout and master a text body belongs to.
 */
export interface TextBodyOptions {
  /**
   * Inherited list styles, most specific first.
   *
   * The shape's own a:lstStyle, then the layout's placeholder style, then the
   * master's style set. The paragraph's a:defRPr is read directly and always wins.
   */
  inheritedStyles?: LevelStyles[]
}

function parseRun(r: Element, theme: Theme, defaultSize: number): TextRun | null {
  const t = child(r, 't')
  if (!t) return null
  const content = t.textContent ?? ''
  if (content === '') return { text: '', size: defaultSize }

  const rPr = child(r, 'rPr')
  // The run's own size wins; when it is silent the caller's default already
  // resolved the paragraph and shape chain, so it is the right value here.
  const sizeRaw = attrNum(rPr, 'sz', 0)
  const size = sizeRaw > 0 ? (sizeRaw / 100) * (96 / 72) : defaultSize
  const baseline = attrNum(rPr, 'baseline', 0)

  const solidFill = child(rPr, 'solidFill')
  const colorEl = solidFill
    ? first(solidFill, 'srgbClr') ?? first(solidFill, 'schemeClr') ?? first(solidFill, 'prstClr')
    : null
  const color = resolveColor(colorEl, theme) ?? undefined

  const highlightEl = first(rPr, 'highlight')
  const highlightColor = highlightEl
    ? resolveColor(first(highlightEl, 'srgbClr') ?? first(highlightEl, 'schemeClr'), theme) ?? undefined
    : undefined

  const spc = attrNum(rPr, 'spc', 0)

  return {
    text: content,
    bold: attrBool(rPr, 'b'),
    italic: attrBool(rPr, 'i'),
    underline: attr(rPr, 'u') !== null && attr(rPr, 'u') !== 'none',
    strike: attr(rPr, 'strike') !== null && attr(rPr, 'strike') !== 'noStrike',
    size,
    fontFamily: resolveFont(rPr, theme, size >= DEFAULT_SIZE_PX * 1.6),
    color,
    baseline: baseline !== 0 ? (baseline / 100000) * size : undefined,
    letterSpacing: spc !== 0 ? (spc / 100) * (96 / 72) : undefined,
    highlight: highlightColor
  }
}

/**
 * The paragraph's own default run properties.
 *
 * a:pPr/a:defRPr is what the author set for the whole paragraph, so it outranks
 * every inherited level.
 */
function paragraphStyle(pPr: Element | null): LevelStyles[] {
  const defRPr = child(pPr, 'defRPr')
  if (!defRPr) return []
  const size = sizeOfRPr(defRPr)
  if (size === undefined) return []
  // One level's worth of style, at every outline level: a:defRPr sits on the
  // paragraph and says nothing about level, so it applies wherever the paragraph is.
  const levels: LevelStyles = Array.from({ length: 9 }, () => ({ size }))
  return [levels]
}

function parseParagraph(
  p: Element,
  theme: Theme,
  fallbackSize: number,
  inherited: LevelStyles[]
): TextParagraph {
  const pPr = child(p, 'pPr')
  const level = attrNum(pPr, 'lvl', 0)
  const alignRaw = attr(pPr, 'algn') ?? 'left'
  const align =
    alignRaw === 'ctr' ? 'center' : alignRaw === 'r' ? 'right' : alignRaw === 'just' ? 'justify' : 'left'

  // Paragraph defRPr first, then the inherited levels, then the deck fallback.
  const chain = [...paragraphStyle(pPr), ...inherited]
  const style = levelStyleAt(chain, level)
  const defaultSize = style?.size ?? fallbackSize

  const runs: TextRun[] = []
  for (const node of Array.from(p.childNodes)) {
    const el = node as Element
    if (el.nodeType !== 1) continue
    const name = localName(el)
    if (name === 'r') {
      const run = parseRun(el, theme, defaultSize)
      if (run) runs.push(run)
    } else if (name === 'br') {
      runs.push({ text: '\n', size: defaultSize })
    } else if (name === 'fld') {
      const t = child(el, 't')
      if (t) runs.push({ text: t.textContent ?? '', size: defaultSize })
    }
  }

  const lnSpc = first(pPr, 'lnSpc')
  const lnSpcPct = lnSpc ? attrNum(first(lnSpc, 'spcPct'), 'val', 0) : 0
  const lnSpcPts = lnSpc ? attrNum(first(lnSpc, 'spcPts'), 'val', 0) : 0

  const spcBef = first(pPr, 'spcBef')
  const spcAft = first(pPr, 'spcAft')
  const beforePts = spcBef ? attrNum(first(spcBef, 'spcPts'), 'val', 0) : 0
  const afterPts = spcAft ? attrNum(first(spcAft, 'spcPts'), 'val', 0) : 0

  // Spacing follows the same chain as the size: the paragraph's own value wins,
  // then the inherited levels. A master that sets 28pt and 12pt-before is the
  // normal case in a teaching deck.
  const lineHeight =
    lnSpcPct > 0
      ? // An explicit percentage is a multiple of single spacing, and PowerPoint's single
        // spacing is 1.2x the font size. This 1.2 is a conversion factor, not a default.
        (lnSpcPct / 100000) * 1.2
      : lnSpcPts > 0
        ? // An absolute height, so it must carry its unit. Returning the bare number made
          // React read 30 as "thirty times the font size" and lay the paragraph out at
          // 3000%, which is what pushed the last line out of the box.
          pxString((lnSpcPts / 100) * (96 / 72))
        : // Nothing declared anywhere in the chain. Stated explicitly rather than left to the
          // browser's 'normal', which varies with the font's own metrics: PowerPoint lays a
          // bare paragraph out at about 1.18x the font size, and leaving it to the font made
          // multi-paragraph text boxes drift a little taller than the box they were drawn in.
          (style?.lineHeight ?? DEFAULT_LINE_HEIGHT)
  const spaceBefore =
    beforePts > 0 ? (beforePts / 100) * (96 / 72) : style?.spaceBefore
  const spaceAfter = afterPts > 0 ? (afterPts / 100) * (96 / 72) : style?.spaceAfter

  return {
    runs: runs.length > 0 ? runs : [{ text: '', size: defaultSize }],
    align,
    level,
    lineHeight,
    spaceBefore,
    spaceAfter,
    bullet: bulletFor(pPr, level)
  }
}



export function parseTextBody(
  txBody: Element | null,
  theme: Theme,
  options: TextBodyOptions = {}
): TextBody | null {
  if (!txBody) return null

  const bodyPr = first(txBody, 'bodyPr')
  const paragraphs: TextParagraph[] = []

  // The shape's own list style outranks the layout's and the master's. It is a
  // direct child of txBody, so a nested one belonging to a paragraph is not it.
  const ownStyles = parseLevelStyles(child(txBody, 'lstStyle'))
  const inherited = ownStyles
    ? [ownStyles, ...(options.inheritedStyles ?? [])]
    : options.inheritedStyles ?? []

  for (const p of children(txBody, 'p')) {
    const paragraph = parseParagraph(p, theme, DEFAULT_SIZE_PX, inherited)
    // Keep genuinely empty paragraphs: they carry the blank line a presenter wrote.
    paragraphs.push(paragraph)
  }

  if (paragraphs.length === 0) return null

  const hasText = paragraphs.some((p) => p.runs.some((r) => r.text.trim() !== ''))
  if (!hasText) return null

  const anchorRaw = attr(bodyPr, 'anchor') ?? 't'
  const anchor = anchorRaw === 'ctr' ? 'middle' : anchorRaw === 'b' ? 'bottom' : 'top'
  const wrap = attr(bodyPr, 'wrap') !== 'none'

  return {
    paragraphs,
    inset: {
      left: emu(attrNum(bodyPr, 'lIns', 91440)),
      right: emu(attrNum(bodyPr, 'rIns', 91440)),
      top: emu(attrNum(bodyPr, 'tIns', 45720)),
      bottom: emu(attrNum(bodyPr, 'bIns', 45720))
    },
    anchor,
    wrap
  }
}

/** True when the text body carries no visible characters. */
export function isBlankText(body: TextBody | null): boolean {
  if (!body) return true
  return body.paragraphs.every((p) => p.runs.every((r) => r.text.trim() === ''))
}
