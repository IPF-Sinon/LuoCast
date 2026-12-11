// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { parseXml, resolveAlternateContent, descendants } from '../../src/renderer/src/lib/pptx/xml'
import { parseHighlights } from '../../src/renderer/src/lib/pptx/highlight-scan'

/**
 * One branch per shape.
 *
 * A producer writes mc:AlternateContent with a Choice and a Fallback that both describe the
 * same shape. Our XML scans used to walk both, so a shape was indexed twice under one id.
 */
const NS =
  'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" ' +
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
  'xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" ' +
  'xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"'

describe('mc:AlternateContent', () => {
  it('takes the fallback when the choice is a formula it cannot draw', () => {
    const xml =
      '<p:sld ' + NS + '><p:cSld><p:spTree>' +
      '<mc:AlternateContent>' +
      '<mc:Choice Requires="m"><m:oMathPara><m:oMath/></m:oMathPara></mc:Choice>' +
      '<mc:Fallback><p:pic><p:nvPicPr><p:cNvPr id="7" name="formula"/></p:nvPicPr></p:pic></mc:Fallback>' +
      '</mc:AlternateContent>' +
      '</p:spTree></p:cSld></p:sld>'
    const doc = parseXml(xml)!
    resolveAlternateContent(doc)
    // Exactly one shape remains, and it is the picture.
    expect(descendants(doc.documentElement, 'pic')).toHaveLength(1)
    expect(descendants(doc.documentElement, 'oMath')).toHaveLength(0)
    expect(descendants(doc.documentElement, 'AlternateContent')).toHaveLength(0)
  })

  it('takes the choice when it is something the renderer can draw', () => {
    const xml =
      '<p:sld ' + NS + '><p:cSld><p:spTree>' +
      '<mc:AlternateContent>' +
      '<mc:Choice Requires="a"><p:sp><p:nvSpPr><p:cNvPr id="3" name="a"/></p:nvSpPr></p:sp></mc:Choice>' +
      '<mc:Fallback><p:sp><p:nvSpPr><p:cNvPr id="3" name="a"/></p:nvSpPr></p:sp></mc:Fallback>' +
      '</mc:AlternateContent>' +
      '</p:spTree></p:cSld></p:sld>'
    const doc = parseXml(xml)!
    resolveAlternateContent(doc)
    const shapes = descendants(doc.documentElement, 'sp')
    // One copy, not two: the duplicate id is the bug this exists to prevent.
    expect(shapes).toHaveLength(1)
  })

  it('does not double-count a highlighted run that appears in both branches', () => {
    const xml =
      '<p:sld ' + NS + '><p:cSld><p:spTree>' +
      '<mc:AlternateContent>' +
      '<mc:Choice Requires="m"><m:oMathPara><m:oMath/></m:oMathPara></mc:Choice>' +
      '<mc:Fallback><p:sp><p:txBody><a:p><a:r><a:rPr><a:highlight><a:srgbClr val="FFF2A8"/></a:highlight></a:rPr><a:t>答案</a:t></a:r></a:p></p:txBody></p:sp></mc:Fallback>' +
      '</mc:AlternateContent>' +
      '</p:spTree></p:cSld></p:sld>'
    const theme = { colors: {}, fonts: {} } as never
    const found = parseHighlights(xml, theme)
    expect(found.filter((entry) => entry.text === '答案')).toHaveLength(1)
  })
})
