import { describe, expect, it } from 'vitest'
import { readSource } from '../helpers/source'

/**
 * The tab strip's only defect was the ugly scrollbar: everything else — the sliding
 * pill indicator and the tab transitions — stays exactly as it shipped.
 */
describe('the tab strip styles', () => {
  const preview = readSource('src/renderer/src/styles/preview.css')

  it('hides the horizontal scrollbar without touching the indicator animation', () => {
    const start = preview.indexOf('.tabbar-scroll {')
    const block = preview.slice(start, preview.indexOf('}', start))
    expect(block).toContain('scrollbar-width: none')
    expect(preview).toContain('.tabbar-scroll::-webkit-scrollbar')
    const pill = preview.indexOf('.tab-indicator {')
    const pillBlock = preview.slice(pill, preview.indexOf('}', pill))
    expect(pillBlock).toContain('height: 28px')
    expect(pillBlock).toContain('top: 50%')
    expect(pillBlock).not.toContain('bottom: 0')
  })
})
