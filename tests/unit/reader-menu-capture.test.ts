// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { readSource } from '../helpers/source'

/**
 * The reading column's right-click menu, against the library that intercepts it.
 *
 * The Word viewer's own handler runs on its root, calls preventDefault and stops
 * propagation, so a bubble listener here never fired — the user saw the library's Copy
 * menu instead. These assertions pin the three things that make the app menu reachable and
 * correct, which a unit test cannot prove visually: capture phase, the clicked page, and a
 * selection left to the system menu.
 */
describe('the reading column menu', () => {
  const reader = readSource('src/renderer/src/components/InlineReader.tsx')

  it('takes the event in the capture phase', () => {
    expect(reader).toContain('onContextMenuCapture=')
    // A bubble handler on the page surface would be swallowed by the viewer's own handler;
    // the only bubble handler left belongs to the menu's own backdrop.
    const pageSurface = reader.slice(reader.indexOf('<div'), reader.indexOf('inline-reader-badge'))
    expect(pageSurface).not.toContain('onContextMenu={')
  })

  it('leaves a text selection to the system menu', () => {
    // Copying a passage out of a document is a real thing to want, and this menu cannot do it.
    expect(reader).toContain('selection.isCollapsed')
    expect(reader).toContain("String(selection).trim() !== ''")
  })

  it('identifies the page under the pointer, not the current page', () => {
    expect(reader).toContain('pageAtPoint')
    expect(reader).toContain('data-docx-page-wrapper')
    expect(reader).toContain('.sc-page[data-page')
  })

  it('shares the page the menu was opened on', () => {
    // The old code looked only for the column marker, so a Word page was never found.
    expect(reader).toContain('const target = menuPage ?? tab.currentPage')
    expect(reader).toContain('[data-docx-page-wrapper][data-index="')
    expect(reader).toContain('pageIndex: target')
  })

  it('closes on Escape and on a wheel press', () => {
    expect(reader).toContain("event.key !== 'Escape'")
    expect(reader).toContain("window.addEventListener('wheel'")
  })

  it('passes the wheel choice to the Word reader', () => {
    // The menu changed its own label but the document kept scrolling either way.
    expect(reader).toContain('wheelMode={wheelMode}')
  })
})
