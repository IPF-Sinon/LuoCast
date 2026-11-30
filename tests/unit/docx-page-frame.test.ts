// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { DocxPageFrame } from '../../src/renderer/src/components/DocxView'
import type { DocxPage } from '../../src/renderer/src/lib/docx/types'

/**
 * The Word page frame has to put its text between the margins, not under them.
 *
 * The paper is sized to `width * scale` with the document's margins as padding, and the
 * body inside it used to be `width` — the whole page, not the space left between the
 * margins. Once the page was scaled the body was wider than its container and the right-hand
 * text ran past the paper edge, where `overflow: hidden` cut it off. A wide table looked
 * like a table that had lost its last column.
 */
const page = { blocks: [] } as unknown as DocxPage
const inset = { top: 40, right: 60, bottom: 40, left: 60 }

/** The inline style the frame puts on its body, parsed out of the rendered markup. */
function bodyWidth(style: { width: number; height: number; scale: number }): number {
  const markup = renderToStaticMarkup(
    createElement(DocxPageFrame, {
      page,
      width: style.width,
      height: style.height,
      scale: style.scale,
      inset
    })
  )
  const body = /class="docx-page-body"[^>]*style="([^"]*)"/.exec(markup)
  if (!body) throw new Error('no body in markup')
  const width = /width:\s*([\d.]+)px/.exec(body[1])
  if (!width) throw new Error('no width in body style: ' + body[1])
  return Number(width[1])
}

describe('DocxPageFrame', () => {
  it('lays the text out between the margins rather than across the whole page', () => {
    // A4 at 96 DPI: 794px wide, 60px margins each side.
    expect(bodyWidth({ width: 794, height: 1123, scale: 1 })).toBe(794 - 60 - 60)
  })

  it('uses the authored width whatever the page is scaled to', () => {
    // The body is laid out at its authored size and scaled by a transform, so line breaks
    // land where Word put them. Scaling must not change the width it is laid out at.
    expect(bodyWidth({ width: 794, height: 1123, scale: 0.5 })).toBe(794 - 60 - 60)
    expect(bodyWidth({ width: 794, height: 1123, scale: 2 })).toBe(794 - 60 - 60)
  })

  it('never goes negative when the margins exceed the page', () => {
    // A malformed document could claim margins wider than the paper. A negative width
    // collapses the element and loses the text entirely; a floor keeps it readable.
    expect(bodyWidth({ width: 100, height: 1123, scale: 1 })).toBe(120)
  })
})
