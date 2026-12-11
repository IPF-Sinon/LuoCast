// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { declaredSpacings } from '../../src/renderer/src/lib/pptx/line-spacing'

/**
 * Reading the leading a deck actually asked for.
 *
 * The parser reports percent spacing 1.5x too large, so the slide's own XML is the
 * authoritative value. These cases pin the reading, including the difference between "not
 * stated" and "stated as single".
 */
const NS =
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
  'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"'

const slide = (paragraphs: string): string =>
  '<p:sld ' + NS + '><p:cSld><p:spTree><p:sp><p:txBody>' + paragraphs + '</p:txBody></p:sp></p:spTree></p:cSld></p:sld>'

describe('declaredSpacings', () => {
  it('reports a percent as the percent the deck asked for', () => {
    const xml = slide(
      '<a:p><a:pPr><a:lnSpc><a:spcPct val="100000"/></a:lnSpc></a:pPr><a:r><a:t>a</a:t></a:r></a:p>'
    )
    expect(declaredSpacings(xml)).toEqual([{ percent: 100 }])
  })

  it('reports a point spacing in points', () => {
    const xml = slide(
      '<a:p><a:pPr><a:lnSpc><a:spcPts val="4900"/></a:lnSpc></a:pPr><a:r><a:t>a</a:t></a:r></a:p>'
    )
    expect(declaredSpacings(xml)).toEqual([{ points: 49 }])
  })

  it('keeps an unstated paragraph distinct from a stated one', () => {
    // "nothing said" must stay undefined: the library default applies, and that one is right.
    const xml = slide(
      '<a:p><a:r><a:t>a</a:t></a:r></a:p>' +
        '<a:p><a:pPr><a:lnSpc><a:spcPct val="150000"/></a:lnSpc></a:pPr><a:r><a:t>b</a:t></a:r></a:p>'
    )
    expect(declaredSpacings(xml)).toEqual([undefined, { percent: 150 }])
  })

  it('keeps one entry per paragraph, in order', () => {
    const xml = slide(
      '<a:p><a:pPr><a:lnSpc><a:spcPct val="90000"/></a:lnSpc></a:pPr></a:p>' +
        '<a:p></a:p>' +
        '<a:p><a:pPr><a:lnSpc><a:spcPct val="120000"/></a:lnSpc></a:pPr></a:p>'
    )
    expect(declaredSpacings(xml)).toEqual([{ percent: 90 }, undefined, { percent: 120 }])
  })
})
