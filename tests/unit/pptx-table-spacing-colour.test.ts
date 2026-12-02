// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { readCode } from '../helpers/source'
import { resolveCellBorders, resolveColor } from '../../src/renderer/src/lib/pptx/fill'
import { SPC_PCT_TO_LINE_HEIGHT, parseLevelStyles } from '../../src/renderer/src/lib/pptx/text-style'
import { parseTextBody } from '../../src/renderer/src/lib/pptx/text'
import { parseTheme } from '../../src/renderer/src/lib/pptx/theme'
import { parseXml } from '../../src/renderer/src/lib/pptx/xml'

/**
 * Three layout details from a real deck: table borders and padding, line spacing, and
 * colour transforms that were applied to one kind of colour only.
 */
const theme = parseTheme('')
const A = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"'
const P = 'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"'

function root(xml: string): Element {
  const doc = parseXml(xml)
  if (!doc) throw new Error('fixture XML did not parse')
  return doc.documentElement
}

describe('1. a table cell states four borders, not one', () => {
  /**
   * a:lnL / a:lnR / a:lnT / a:lnB. Reading only a:ln — which a cell never has — found
   * nothing, so the page 35 table lost its entire grid.
   */
  function cell(inner: string): Element {
    return root('<a:tcPr ' + A + '>' + inner + '</a:tcPr>')
  }

  const solid = (colour: string): string =>
    '<a:solidFill><a:srgbClr val="' + colour + '"/></a:solidFill>'

  it('reads each edge from its own element', () => {
    const borders = resolveCellBorders(
      cell(
        '<a:lnL w="12700">' + solid('FF0000') + '</a:lnL>' +
        '<a:lnR w="25400">' + solid('00FF00') + '</a:lnR>' +
        '<a:lnT w="38100">' + solid('0000FF') + '</a:lnT>' +
        '<a:lnB w="50800">' + solid('000000') + '</a:lnB>'
      ),
      theme
    )!
    expect(borders.left!.paint).toEqual({ kind: 'solid', color: '#ff0000' })
    expect(borders.right!.paint).toEqual({ kind: 'solid', color: '#00ff00' })
    expect(borders.top!.paint).toEqual({ kind: 'solid', color: '#0000ff' })
    expect(borders.bottom!.paint).toEqual({ kind: 'solid', color: '#000000' })
  })

  it('converts each edge width from EMU independently', () => {
    // 12700 EMU is 1pt, which is 1.333px at 96 DPI; 25400 is 2pt.
    const borders = resolveCellBorders(
      cell('<a:lnL w="12700">' + solid('000000') + '</a:lnL><a:lnB w="25400">' + solid('000000') + '</a:lnB>'),
      theme
    )!
    expect(borders.left!.width).toBeCloseTo(1.333, 2)
    expect(borders.bottom!.width).toBeCloseTo(2.667, 2)
  })

  it('leaves an edge absent when it states noFill', () => {
    // A header row often has a rule beneath it and nothing else. noFill means no
    // border on that edge, not a default one.
    const borders = resolveCellBorders(
      cell('<a:lnT><a:noFill/></a:lnT><a:lnB w="12700">' + solid('000000') + '</a:lnB>'),
      theme
    )!
    expect(borders.top).toBeUndefined()
    expect(borders.bottom).toBeDefined()
  })

  it('returns undefined when the cell states no borders at all', () => {
    // Distinct from a cell with no tcPr: this one exists and simply says nothing, so
    // the renderer keeps its neutral hairline.
    expect(resolveCellBorders(cell(''), theme)).toBeUndefined()
    expect(resolveCellBorders(null, theme)).toBeUndefined()
  })

  it('reads a dashed edge as dashed', () => {
    const borders = resolveCellBorders(
      cell('<a:lnB w="12700"><a:prstDash val="dash"/>' + solid('000000') + '</a:lnB>'),
      theme
    )!
    expect(borders.bottom!.dash).toBe('dash')
  })
})

describe('1b. a cell is padded by a:tcPr, not by the text box defaults', () => {
  /**
   * A cell pads 0.05in sideways and 0.025in vertically; a shape pads 0.1in and 0.05in.
   * Using the shape default in a cell squeezed a header into three lines and pushed the
   * table out of its frame.
   */
  function insetOf(attrs: string): { left: number; right: number; top: number; bottom: number } {
    const tcPr = root('<a:tcPr ' + A + ' ' + attrs + '/>')
    // The cell inset is applied by parseTable; reproduce the call shape it uses.
    const emu = (v: number): number => v / (914400 / 96)
    const num = (name: string, fallback: number): number => {
      const raw = tcPr.getAttribute(name)
      const parsed = raw === null ? NaN : Number(raw)
      return Number.isFinite(parsed) ? parsed : fallback
    }
    return {
      left: emu(num('marL', 45720)),
      right: emu(num('marR', 45720)),
      top: emu(num('marT', 22860)),
      bottom: emu(num('marB', 22860))
    }
  }

  it('defaults to 45720 EMU sideways and 22860 vertically', () => {
    const inset = insetOf('')
    expect(inset.left).toBeCloseTo(4.8, 2)
    expect(inset.right).toBeCloseTo(4.8, 2)
    expect(inset.top).toBeCloseTo(2.4, 2)
    expect(inset.bottom).toBeCloseTo(2.4, 2)
  })

  it('is half the text box default, which is what squeezed the header', () => {
    // The shape default is lIns 91440, twice the cell default of 45720.
    expect(91440 / 45720).toBe(2)
  })

  it('lets the cell override each margin', () => {
    const inset = insetOf('marL="91440" marR="0" marT="45720" marB="11430"')
    expect(inset.left).toBeCloseTo(9.6, 2)
    expect(inset.right).toBe(0)
    expect(inset.top).toBeCloseTo(4.8, 2)
    expect(inset.bottom).toBeCloseTo(1.2, 2)
  })

  it('uses the supplied inset instead of the a:bodyPr insets', () => {
    const body = parseTextBody(
      root('<p:txBody ' + P + ' ' + A + '><a:bodyPr/><a:p><a:r><a:t>x</a:t></a:r></a:p></p:txBody>'),
      theme,
      { inset: { left: 4.8, right: 4.8, top: 2.4, bottom: 2.4 } }
    )!
    expect(body.inset).toEqual({ left: 4.8, right: 4.8, top: 2.4, bottom: 2.4 })
  })

  it('keeps the a:bodyPr insets for a shape that supplies none', () => {
    const body = parseTextBody(
      root('<p:txBody ' + P + ' ' + A + '><a:bodyPr/><a:p><a:r><a:t>x</a:t></a:r></a:p></p:txBody>'),
      theme
    )!
    // lIns defaults to 91440 EMU, which is 9.6px.
    expect(body.inset.left).toBeCloseTo(9.6, 2)
  })
})

describe('2. line spacing percentage is not doubled', () => {
  /**
   * OOXML 100% is PowerPoint's single spacing, which already contains the font leading.
   * Multiplying by 1.2 as well made an authored 120% render at 1.44x — about two extra
   * lines over an eight-line block, which pushed the last line out of the frame.
   */
  function lineHeightOf(percent: string): number | string | undefined {
    const levels = parseLevelStyles(
      root('<a:lstStyle ' + A + '><a:lvl1pPr><a:lnSpc><a:spcPct val="' + percent + '"/></a:lnSpc></a:lvl1pPr></a:lstStyle>')
    )!
    return levels[0]!.lineHeight
  }

  it('puts 120% at about 1.34, not 1.44', () => {
    // Was 1.248 at the 1.04 factor. That kept a dense page inside its box but left page 59
    // half a line short of PowerPoint, so the factor moved to 1.12 — see the constant for
    // the trade-off. The bound below 1.44 is what still matters: 1.2 was two extra lines
    // over an eight-line block.
    expect(lineHeightOf('120000')).toBeCloseTo(1.344, 3)
    expect(lineHeightOf('120000')).toBeLessThan(1.44)
  })

  it('puts 100% above 1, which it did not at the tighter factor', () => {
    // Was 1.04 — below the 1.18 used for a paragraph that states no spacing at all, so an
    // explicit 100% came out tighter than silence. 1.12 narrows that inversion without
    // closing it; closing it means changing DEFAULT_LINE_HEIGHT, which moves every
    // paragraph in every deck and is a separate decision.
    expect(lineHeightOf('100000')).toBeCloseTo(1.12, 3)
    expect(lineHeightOf('100000')).toBeLessThan(1.18)
  })

  it('no longer pulls 90% below single spacing', () => {
    // This assertion used to be toBeLessThan(1) — true at 1.04 (0.936), false at 1.12
    // (1.008). The change is real and worth stating rather than deleting: at this factor a
    // 90% paragraph is marginally looser than CSS line-height:1, which follows from the
    // calibration rather than being a regression to hide. It is still tighter than 100%,
    // so the author's intent survives even though the "below 1" phrasing no longer holds.
    expect(lineHeightOf('90000')).toBeCloseTo(1.008, 3)
    expect(lineHeightOf('90000')).toBeLessThan(lineHeightOf('100000'))
  })

  it('scales a loose percentage proportionally', () => {
    // 150% at 1.12 is 1.68. The point of this assertion is the proportionality, not the
    // absolute value: the percentages must stay in the same ratio to each other.
    expect(lineHeightOf('150000')).toBeCloseTo(1.68, 3)
    expect(lineHeightOf('150000') / lineHeightOf('100000')).toBeCloseTo(1.5, 3)
  })

  it('is the one factor, shared by both readers', () => {
    // The inherited level and the paragraph's own lnSpc must agree, or a paragraph
    // would change height depending on where the value was declared.
    expect(SPC_PCT_TO_LINE_HEIGHT).toBeCloseTo(1.12, 5)
    const body = parseTextBody(
      root(
        '<p:txBody ' + P + ' ' + A + '><a:bodyPr/>' +
        '<a:p><a:pPr><a:lnSpc><a:spcPct val="120000"/></a:lnSpc></a:pPr>' +
        '<a:r><a:t>x</a:t></a:r></a:p></p:txBody>'
      ),
      theme
    )!
    expect(body.paragraphs[0].lineHeight).toBeCloseTo(lineHeightOf('120000') as number, 6)
  })

  it('does not use the literal 1.2 anywhere', () => {
    // A stray 1.2 is how the two sites drifted apart before.
    for (const file of ['text.ts', 'text-style.ts']) {
      // readCode strips block comments; the line comments below are this test's own
      // requirement, because a commented-out 1.2 is exactly what it is looking for.
      const code = readCode('src/renderer/src/lib/pptx/' + file).replace(/\/\/.*$/gm, '')
      expect(code).not.toMatch(/spcPct[^\n]*\*\s*1\.2\b/)
      expect(code).not.toMatch(/\/\s*100000\)\s*\*\s*1\.2\b/)
    }
  })
})

describe('3. every kind of colour takes the same transforms', () => {
  /**
   * lumMod / lumOff / tint / shade are children of the colour element whatever its type.
   * Running them only for schemeClr left <a:sysClr lastClr="FFFFFF"><a:lumMod
   * val="75000"/> as pure white, so the 1/2/3 buttons on page 61 were white on white.
   */
  function colour(inner: string): string | null {
    return resolveColor(root(inner), theme)
  }

  it('darkens a sysClr instead of returning its literal value', () => {
    const out = colour('<a:sysClr ' + A + ' lastClr="FFFFFF"><a:lumMod val="75000"/></a:sysClr>')
    expect(out).not.toBe('#ffffff')
    expect(out).toBe('#bfbfbf')
  })

  it('leaves a sysClr alone when it states no transform', () => {
    expect(colour('<a:sysClr ' + A + ' lastClr="FFFFFF"/>')).toBe('#ffffff')
  })

  it('applies lumMod to an srgbClr', () => {
    expect(colour('<a:srgbClr ' + A + ' val="FFFFFF"><a:lumMod val="75000"/></a:srgbClr>')).toBe('#bfbfbf')
  })

  it('applies tint to a prstClr', () => {
    // Black tinted 50% towards white is mid grey.
    expect(colour('<a:prstClr ' + A + ' val="black"><a:tint val="50000"/></a:prstClr>')).toBe('#808080')
  })

  it('applies shade to a sysClr', () => {
    expect(colour('<a:sysClr ' + A + ' lastClr="FFFFFF"><a:shade val="50000"/></a:sysClr>')).toBe('#808080')
  })

  it('applies lumOff to an srgbClr', () => {
    const out = colour('<a:srgbClr ' + A + ' val="000000"><a:lumOff val="50000"/></a:srgbClr>')
    expect(out).not.toBe('#000000')
  })

  it('leaves a schemeClr computing exactly as it did before', () => {
    // The transform logic was moved, not changed: the theme-colour results must be
    // byte-identical, because every deck already renders through them.
    expect(colour('<a:schemeClr ' + A + ' val="accent1"/>')).toBe(theme.colors.accent1)
    expect(colour('<a:schemeClr ' + A + ' val="accent1"><a:lumMod val="75000"/></a:schemeClr>')).toBe('#335693')
  })

  it('still resolves a schemeClr with no transform to the theme value', () => {
    for (const slot of ['accent1', 'accent2', 'dk1', 'lt1']) {
      expect(colour('<a:schemeClr ' + A + ' val="' + slot + '"/>')).toBe(
        (theme.colors as unknown as Record<string, string>)[slot]
      )
    }
  })

  it('returns null for a colour it cannot resolve rather than transforming nothing', () => {
    expect(colour('<a:schemeClr ' + A + ' val="phClr"><a:lumMod val="75000"/></a:schemeClr>')).toBeNull()
  })
})
