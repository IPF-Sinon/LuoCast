// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { strToU8, zipSync } from 'fflate'

const mock = vi.hoisted(() => ({
  fullResolve: null as ((value: unknown) => void) | null,
  partialBytes: 0,
  fullBytes: 0,
  calls: 0
}))

vi.mock('@extend-ai/react-docx', () => ({
  createDocxThumbnailRenderer: () => ({ destroy() {} }),
  resolveDocumentLayout: () => ({
    pageWidthPx: 794,
    pageHeightPx: 1123,
    marginsPx: { top: 72, right: 72, bottom: 72, left: 72 }
  }),
  parseDocxForViewer: (bytes: Uint8Array) => {
    const parsed = {
      model: { metadata: {}, nodes: [{ type: 'paragraph' }] },
      package: {},
      source: 'worker'
    }
    mock.calls += 1
    if (mock.calls === 1) {
      mock.partialBytes = bytes.byteLength
      return Promise.resolve(parsed)
    }
    mock.fullBytes = bytes.byteLength
    return new Promise((resolve) => {
      mock.fullResolve = resolve
    })
  }
}))

import {
  forgetDocx,
  notePageCount,
  pendingFullDocx,
  preparedDocx,
  prepareDocx,
  requestFullDocx
} from '../../src/renderer/src/lib/docx/registry'

function bigDocx(): Uint8Array {
  const paragraph = '<w:p><w:r><w:t>x</w:t></w:r></w:p>'
  const xml =
    '<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
    paragraph.repeat(2501) +
    '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr></w:body></w:document>'
  return zipSync({ 'word/document.xml': strToU8(xml), '[Content_Types].xml': strToU8('<Types/>') })
}

const api = {
  pptxUrl: () => 'http://pptx.localhost/x',
  deckUrl: (id: string) => 'http://deck.localhost/' + id + '/deck.pdf'
}

describe('progressive DOCX preparation', () => {
  beforeEach(() => {
    forgetDocx('big')
    mock.fullResolve = null
    mock.partialBytes = 0
    mock.fullBytes = 0
    mock.calls = 0
  })

  it('publishes a prefix preview while the complete parse is still running', async () => {
    const bytes = bigDocx()
    const realFetch = globalThis.fetch
    globalThis.fetch = (async () => ({
      ok: true,
      arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
    })) as unknown as typeof fetch
    try {
      const work = prepareDocx('big', api)
      await vi.waitFor(() => {
        expect(preparedDocx('big')?.preview).toBe(true)
      }, { timeout: 10000 })
      expect(mock.partialBytes).toBeGreaterThan(0)
      await vi.waitFor(() => {
        expect(mock.fullResolve).not.toBeNull()
      }, { timeout: 10000 })
      mock.fullResolve!({
        model: { metadata: {}, nodes: [{ type: 'paragraph' }] },
        package: {},
        source: 'worker'
      })
      const prepared = await work
      // The complete parse is held while the preview is being read, so the heavy
      // full-document pagination does not replace it immediately.
      expect(prepared?.preview).toBe(true)
      expect(preparedDocx('big')?.preview).toBe(true)
      expect(pendingFullDocx('big')?.preview).toBe(false)
      expect(mock.partialBytes).toBeGreaterThan(0)
      expect(mock.fullBytes).toBeGreaterThan(0)

      const previewRevision = prepared?.revision ?? 0
      requestFullDocx('big')
      expect(preparedDocx('big')?.preview).toBe(false)
      expect(pendingFullDocx('big')).toBeNull()

      // A preview viewer that finishes after the complete document took over must not
      // overwrite its page count.
      const fullRevision = preparedDocx('big')?.revision ?? 0
      notePageCount('big', 7, previewRevision)
      expect(preparedDocx('big')?.pages).toHaveLength(1)
      notePageCount('big', 7, fullRevision)
      expect(preparedDocx('big')?.pages).toHaveLength(7)
    } finally {
      globalThis.fetch = realFetch
    }
  }, 20000)
})
