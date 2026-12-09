import { describe, expect, it } from 'vitest'
import { readSource } from '../helpers/source'

/**
 * Regressions the user hit in 2.7.4, kept from coming back.
 *
 * These are structural assertions on purpose: the failures were about which branch of the
 * code runs (a global counter, a main-thread parse, a clear that ignored the board), not
 * about a numeric result a unit could compute.
 */
describe('opening several documents', () => {
  const preview = readSource('src/renderer/src/pages/Preview.tsx')

  it('tracks one open generation per tab, never one for the window', () => {
    expect(preview).toContain('const openTokens = useRef<Record<string, number>>({})')
    expect(preview).not.toContain('const openToken = useRef(0)')
    expect(preview).toContain('openTokens.current[tabId]')
  })

  it('treats a tab that is still loading as already open', () => {
    // Falling through re-ran releaseTab, which dropped the parsed document and re-parsed it.
    expect(preview).toContain("loaded.status === 'ready' || loaded.status === 'loading'")
  })
})

describe('opening a Word document', () => {
  const registry = readSource('src/renderer/src/lib/docx/registry.ts')

  it('parses in a worker instead of freezing the main thread', () => {
    expect(registry).toContain('useWorker: true')
    expect(registry).not.toContain('useWorker: false')
  })
})

describe('clearing annotations in the reading column', () => {
  const reader = readSource('src/renderer/src/components/InlineReader.tsx')

  it('acts on the board when the board is open', () => {
    // Undo and clear both used to write the page's ink while the board was on screen.
    expect(reader).toContain('if (boardOpen) {')
    // Undo and clear both restore from a recorded history, so a clear can be taken back.
    expect(reader).toContain('const previous = boardPast.current.pop()')
    expect(reader).toContain('boardPast.current.push(prev)')
    expect(reader).toContain('canUndo={boardOpen ? boardPast.current.length > 0 : pagePast.current.length > 0}')
    // The page's own ink needs the same history, or clearing it cannot be undone.
    expect(reader).toContain('const pagePast = useRef<Array<Array<{ pageIndex: number; strokes: InkStroke[] }>>>([])')
    expect(reader).toContain('pagePast.current.push(tab.ink)')
    expect(reader).toContain('const previous = pagePast.current.pop()')
  })

  it('lets Word pages take ink', () => {
    expect(reader).toContain('<DocxPageInk')
    // The old line hard-coded an empty stroke list for docx.
    expect(reader).not.toContain("category === 'docx' ? [] : strokesOf")
  })
})
