// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

/**
 * The Word surfaces must mount one requested page, at the authored size, and the
 * reader must mount one viewer for the whole document.
 *
 * The engine itself is exercised by docx-registry.test.ts. Here the viewer is a stub
 * so these assertions are about the seam we own: the props reaching the official
 * component and the box around it, not about 25 seconds of jsdom layout. The props
 * checked here are the contract that keeps DocxView's callers unchanged.
 */

const A4 = { width: 793.733, height: 1122.533 }
const fakePrepared = {
  deckId: 'deck-view',
  parsed: {} as never,
  document: { hasComplexObjects: false, pageSize: A4 },
  pages: [{ index: 0 }, { index: 1 }],
  pageSizes: [A4, A4]
}

vi.mock('@extend-ai/react-docx', () => ({
  DocxEditorViewer: (props: Record<string, unknown>) =>
    createElement('div', {
      'data-docx-editor-root': 'true',
      'data-mode': String(props.mode),
      'data-page-indexes': Array.isArray(props.pageIndexes) ? props.pageIndexes.join(',') : '',
      'data-zoom': String(props.zoom ?? ''),
      'data-page-virtualization': JSON.stringify(props.pageVirtualization ?? null)
    }),
  useDocxEditor: () => ({}),
  useDocxPagination: () => ({ pagination: { currentPage: 1, totalPages: 2 } })
}))

vi.mock('../../src/renderer/src/lib/docx/use-docx', () => ({
  useDocx: () => fakePrepared,
  useDocxFullState: () => ({ pending: null, requested: false })
}))

vi.mock('../../src/renderer/src/lib/docx/registry', () => ({
  notePageCount: vi.fn(),
  requestFullDocx: vi.fn()
}))

import {
  DocxColumnPage,
  DocxReader,
  DocxView
} from '../../src/renderer/src/components/DocxView'

function pageStyle(markup: string): { width: number; height: number } {
  const match = /class="docx-page"[^>]*style="([^"]*)"/.exec(markup)
  if (!match) throw new Error('no docx page in markup')
  const width = /width:\s*([\d.]+)px/.exec(match[1])
  const height = /height:\s*([\d.]+)px/.exec(match[1])
  if (!width || !height) throw new Error('no page box in style: ' + match[1])
  return { width: Number(width[1]), height: Number(height[1]) }
}

function viewer(markup: string): string {
  const match = /<div data-docx-editor-root="true"[^>]*>/.exec(markup)
  if (!match) throw new Error('no engine root in markup')
  return match[0]
}

describe('DocxView', () => {
  it('mounts only the requested page in read-only mode', () => {
    const markup = renderToStaticMarkup(
      createElement(DocxView, { deckId: 'deck-view', pageIndex: 1, fixedScale: 1 })
    )
    const root = viewer(markup)
    expect(root).toContain('data-mode="read-only"')
    expect(root).toContain('data-page-indexes="1"')
    expect(root).not.toContain('data-page-indexes="0,1"')
  })

  it('sizes the box from the authored page and the requested scale', () => {
    const markup = renderToStaticMarkup(
      createElement(DocxView, { deckId: 'deck-view', pageIndex: 0, fixedScale: 0.5 })
    )
    const box = pageStyle(markup)
    expect(Math.round(box.width)).toBe(397)
    expect(Math.round(box.height)).toBe(561)
    expect(viewer(markup)).toContain('data-zoom="50"')
  })

  it('clamps a page index beyond the engine count', () => {
    const markup = renderToStaticMarkup(
      createElement(DocxView, { deckId: 'deck-view', pageIndex: 99, fixedScale: 1 })
    )
    expect(viewer(markup)).toContain('data-page-indexes="1"')
    expect(viewer(markup)).not.toContain('99')
  })
})

describe('DocxColumnPage', () => {
  it('scales the page to the column slot width', () => {
    const markup = renderToStaticMarkup(
      createElement(DocxColumnPage, { deckId: 'deck-view', pageIndex: 0, box: { width: 400, height: 1000 } })
    )
    const box = pageStyle(markup)
    expect(Math.round(box.width)).toBe(400)
    expect(Math.round(box.height)).toBe(566)
  })
})

describe('DocxReader', () => {
  it('mounts one viewer for the whole document, with page virtualisation on', () => {
    const markup = renderToStaticMarkup(
      createElement(DocxReader, {
        deckId: 'deck-view',
        initialPage: 0,
        onVisiblePage: () => undefined
      })
    )
    expect(markup).toContain('data-testid="docx-reader"')
    expect((markup.match(/data-docx-editor-root="true"/g) ?? []).length).toBe(1)
    expect(viewer(markup)).toContain('&quot;enabled&quot;:true')
    expect(viewer(markup)).toContain('data-mode="read-only"')
  })
})
