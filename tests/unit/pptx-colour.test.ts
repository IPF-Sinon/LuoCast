// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import {
  DEFAULT_THEME,
  applyLum,
  applyTint,
  parseTheme,
  resolveColor
} from '../../src/renderer/src/lib/pptx/colour'
import { parseXml } from '../../src/renderer/src/lib/pptx/xml'

/**
 * The colour resolver, extracted from the retired fill.ts.
 *
 * One function in that 582-line file was still needed: highlight-scan reads run-level
 * <a:highlight>, which react-pptx does not parse, and a highlight can name a theme slot.
 * The luminance/tint maths came with it because resolveColor depends on them.
 *
 * These tests exist because the extraction moved live code: without them, a typo in the
 * move would surface as a wrong colour on a slide rather than as a failing test.
 */
const A = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"'
const theme = DEFAULT_THEME

function el(inner: string): Element {
  const doc = parseXml('<a:wrap ' + A + '>' + inner + '</a:wrap>')
  if (!doc) throw new Error('fixture did not parse')
  return doc.documentElement.firstElementChild as Element
}

describe('resolveColor', () => {
  it('reads a literal srgbClr', () => {
    expect(resolveColor(el('<a:srgbClr val="FF0000"/>'), theme)).toBe('#ff0000')
  })

  it('resolves a theme slot', () => {
    expect(resolveColor(el('<a:schemeClr val="accent1"/>'), theme)).toBe(theme.colors.accent1)
  })

  it('falls back to accent1 for a real slot the theme happens to omit', () => {
    // A slot name the format defines but this theme never filled in is still a theme
    // colour, so accent1 is the sane stand-in.
    const thin = { ...theme, colors: { ...theme.colors, accent5: undefined as unknown as string } }
    expect(resolveColor(el('<a:schemeClr val="accent5"/>'), thin)).toBe(theme.colors.accent1)
  })

  it('returns null for a slot name the format does not define', () => {
    // accent9 is not an OOXML slot; inventing a colour for it would hide a broken deck.
    expect(resolveColor(el('<a:schemeClr val="accent9"/>'), theme)).toBeNull()
  })

  it('resolves phClr from the placeholder argument', () => {
    expect(resolveColor(el('<a:schemeClr val="phClr"/>'), theme, '#123456')).toBe('#123456')
  })

  it('returns null for phClr with no placeholder', () => {
    // Rather than transforming nothing and returning a wrong colour.
    expect(resolveColor(el('<a:schemeClr val="phClr"/>'), theme)).toBeNull()
  })

  it('reads a sysClr lastClr', () => {
    expect(resolveColor(el('<a:sysClr lastClr="ABCDEF"/>'), theme)).toBe('#abcdef')
  })

  it('reads a prstClr', () => {
    expect(resolveColor(el('<a:prstClr val="red"/>'), theme)).toBe('#ff0000')
  })

  it('returns null for an unknown preset', () => {
    expect(resolveColor(el('<a:prstClr val="chartreuse"/>'), theme)).toBeNull()
  })

  it('returns null for no element', () => {
    expect(resolveColor(null, theme)).toBeNull()
  })

  it('applies lumMod to every kind of colour, not just schemeClr', () => {
    // The bug this guards: transforms ran inside the schemeClr branch only, so
    // <a:sysClr lastClr="FFFFFF"><a:lumMod val="75000"/></a:sysClr> stayed pure
    // white and the buttons on page 61 were white on white.
    expect(resolveColor(el('<a:sysClr lastClr="FFFFFF"><a:lumMod val="75000"/></a:sysClr>'), theme)).toBe('#bfbfbf')
    expect(resolveColor(el('<a:srgbClr val="FFFFFF"><a:lumMod val="75000"/></a:srgbClr>'), theme)).toBe('#bfbfbf')
  })

  it('leaves a colour alone when it states no transform', () => {
    expect(resolveColor(el('<a:sysClr lastClr="FFFFFF"/>'), theme)).toBe('#ffffff')
  })

  it('applies tint towards white', () => {
    expect(resolveColor(el('<a:prstClr val="black"><a:tint val="50000"/></a:prstClr>'), theme)).toBe('#808080')
  })

  it('applies shade towards black', () => {
    expect(resolveColor(el('<a:sysClr lastClr="FFFFFF"><a:shade val="50000"/></a:sysClr>'), theme)).toBe('#808080')
  })

  it('keeps a schemeClr computing as it did before the extraction', () => {
    expect(resolveColor(el('<a:schemeClr val="accent1"><a:lumMod val="75000"/></a:schemeClr>'), theme)).toBe('#335693')
  })
})

describe('the luminance maths', () => {
  it('returns the colour unchanged with no transform', () => {
    expect(applyLum('#123456')).toBe('#123456')
  })

  it('scales each channel', () => {
    expect(applyLum('#ffffff', 0.5)).toBe('#808080')
  })

  it('adds an offset after scaling', () => {
    expect(applyLum('#000000', 1, 0.5)).toBe('#808080')
  })

  it('blends towards white', () => {
    expect(applyTint('#000000', 1)).toBe('#ffffff')
  })

  it('blends towards black', () => {
    expect(applyTint('#ffffff', undefined, 0)).toBe('#000000')
  })

  it('returns the colour unchanged when neither factor is given', () => {
    expect(applyTint('#abcdef')).toBe('#abcdef')
  })
})

describe('parseTheme', () => {
  it('reads a colour scheme', () => {
    const xml =
      '<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">' +
      '<a:themeElements><a:clrScheme name="t">' +
      '<a:dk1><a:srgbClr val="111111"/></a:dk1>' +
      '<a:accent1><a:srgbClr val="AABBCC"/></a:accent1>' +
      '</a:clrScheme></a:themeElements></a:theme>'
    const parsed = parseTheme(xml)
    expect(parsed.colors.accent1).toBe('#aabbcc')
    // tx/bg alias the dark/light pairs.
    expect(parsed.colors.tx1).toBe('#111111')
  })

  it('falls back to the defaults for malformed xml', () => {
    expect(parseTheme('<a:theme').colors.accent1).toBe(DEFAULT_THEME.colors.accent1)
  })

  it('keeps PowerPoint defaults when a slot is missing', () => {
    const parsed = parseTheme(
      '<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">' +
      '<a:themeElements><a:clrScheme name="t"/></a:themeElements></a:theme>'
    )
    expect(parsed.colors.accent2).toBe(DEFAULT_THEME.colors.accent2)
  })
})
