/**
 * Corrects the line spacing the parser reports for percent-based spacing.
 *
 * A deck asks for 100% leading as <a:lnSpc><a:spcPct val="100000"/></a:lnSpc>. The parser in
 * @extend-ai/react-pptx 0.6.5 reports that as a number it then multiplies by its own
 * single-line factor AND by 1.5, so a paragraph authored at 100% renders at 172.5% — every
 * line a third taller than PowerPoint or WPS draws it, and a filled-in answer that used to
 * sit on its underline lands a line lower.
 *
 * Measured in a real Chromium against the shipped stylesheets:
 *
 *   paragraph with no lnSpc    font 37.3px  line 42.9px  ratio 1.15  (the library default)
 *   paragraph with spcPct=100  font 37.3px  line 64.4px  ratio 1.725 (1.15 x 1.5)
 *
 * The slide's own XML is the authoritative value, and the parser keeps it, so the spacing is
 * read back from there and written onto the model before the viewer sees it. Only percent
 * spacing is touched: point spacing is passed through untouched, because that path is
 * correct.
 */

import { attrNum, descendants, parseXml } from './xml'

/** The spacing a paragraph actually asked for, in percent of a single line. */
export interface DeclaredSpacing {
  /** Percent, e.g. 100 for single spacing. */
  percent?: number
  /** Points, for <a:spcPts>. */
  points?: number
}

/**
 * Every paragraph's declared spacing in one slide part, in document order.
 *
 * Paragraphs with no <a:lnSpc> are reported as undefined so a caller can tell "not stated"
 * from "stated as 100".
 */
export function declaredSpacings(xml: string): Array<DeclaredSpacing | undefined> {
  const doc = parseXml(xml)
  if (!doc) return []
  const out: Array<DeclaredSpacing | undefined> = []
  for (const paragraph of descendants(doc.documentElement, 'p')) {
    // A nested paragraph inside a table cell is still a paragraph, and it appears in this
    // same order in the parsed model, so the list stays aligned without a path lookup.
    const pPr = paragraph.getElementsByTagNameNS('*', 'pPr')[0] ?? null
    const lnSpc = pPr?.getElementsByTagNameNS('*', 'lnSpc')[0] ?? null
    if (!lnSpc) {
      out.push(undefined)
      continue
    }
    const pct = lnSpc.getElementsByTagNameNS('*', 'spcPct')[0] ?? null
    const pts = lnSpc.getElementsByTagNameNS('*', 'spcPts')[0] ?? null
    if (pct) {
      const raw = attrNum(pct, 'val', 0)
      out.push(raw > 0 ? { percent: raw / 1000 } : undefined)
      continue
    }
    if (pts) {
      const raw = attrNum(pts, 'val', 0)
      out.push(raw > 0 ? { points: raw / 100 } : undefined)
      continue
    }
    out.push(undefined)
  }
  return out
}
