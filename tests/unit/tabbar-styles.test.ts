import { describe, expect, it } from 'vitest'
import { readSource } from '../helpers/source'

/**
 * The tab strip used to paint its background and hover feedback with --bg-chrome and
 * --bg-hover, two variables no stylesheet defined: the bar rendered transparent and
 * hover never appeared. These pins keep the tokens real and the active highlight a
 * single underline rather than a pill stacked behind the white active tab.
 */
describe('the tab strip styles', () => {
  const tokens = readSource('src/renderer/src/styles/tokens.css')
  const preview = readSource('src/renderer/src/styles/preview.css')

  it('defines the chrome background and hover tokens it paints with', () => {
    expect(tokens).toContain('--bg-chrome:')
    expect(tokens).toContain('--bg-hover:')
  })

  it('draws the active-tab highlight as an underline on the strip edge', () => {
    const start = preview.indexOf('.tab-indicator {')
    const block = preview.slice(start, preview.indexOf('}', start))
    expect(block).toContain('bottom: 0')
    expect(block).toContain('height: 2px')
    expect(block).toContain('background: var(--accent)')
  })

  it('keeps keyboard focus visible on tabs and their controls', () => {
    expect(preview).toContain('.tab:focus-visible')
    expect(preview).toContain('.tab-new:focus-visible')
    expect(preview).toContain('.tab-close:focus-visible')
  })
})
