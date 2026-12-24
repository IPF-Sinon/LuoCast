// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { makeDocxPreview } from '../../src/renderer/src/lib/docx/partial'

function docx(body: string, extra: Record<string, Uint8Array> = {}): Uint8Array {
  const xml =
    '<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
    body +
    '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr></w:body></w:document>'
  return zipSync({ 'word/document.xml': strToU8(xml), '[Content_Types].xml': strToU8('<Types/>'), ...extra })
}

describe('makeDocxPreview', () => {
  it('returns null for a short document that is already the first page', () => {
    const bytes = docx('<w:p><w:r><w:t>one</w:t></w:r></w:p>')
    expect(makeDocxPreview(bytes, 2000)).toBeNull()
  })

  it('keeps only the leading blocks and retains the section properties', () => {
    const paragraph = '<w:p><w:r><w:t>x</w:t></w:r></w:p>'
    const bytes = docx(paragraph.repeat(20))
    const partial = makeDocxPreview(bytes, 5)
    expect(partial).not.toBeNull()
    const archive = unzipSync(partial!)
    const xml = strFromU8(archive['word/document.xml'])
    expect((xml.match(/<w:p>/g) ?? []).length).toBe(5)
    expect(xml).toContain('<w:sectPr>')
    expect(archive['[Content_Types].xml']).toBeDefined()
  })

  it('keeps a page break that falls inside the retained prefix', () => {
    const breakParagraph = '<w:p><w:r><w:br w:type="page"/></w:r></w:p>'
    const paragraph = '<w:p><w:r><w:t>x</w:t></w:r></w:p>'
    const bytes = docx(paragraph + breakParagraph + paragraph.repeat(20))
    const partial = makeDocxPreview(bytes, 4)
    const xml = strFromU8(unzipSync(partial!)['word/document.xml'])
    expect(xml).toContain('w:type="page"')
  })

  it('returns null when the archive has no document part', () => {
    const bytes = zipSync({ 'word/other.xml': strToU8('<x/>') })
    expect(makeDocxPreview(bytes, 1)).toBeNull()
  })
})
