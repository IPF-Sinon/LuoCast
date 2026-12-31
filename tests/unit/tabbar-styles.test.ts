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

  it('fades only the sides where tabs are hidden and pans by grabbing', () => {
    // 渐隐只在真的有标签被藏起来的那一侧出现：没有隐藏内容的一侧保持硬边，
    // 不会凭空糊掉。
    const scroll = preview.indexOf('.tabbar-scroll {')
    const block = preview.slice(scroll, preview.indexOf('.tabbar-scroll::-webkit-scrollbar'))
    expect(block).toContain('mask-image')
    expect(preview).toContain(".tabbar-scroll[data-overflow-left='true']")
    expect(preview).toContain(".tabbar-scroll[data-overflow-right='true']")
    expect(preview).toContain('--fade-left: 22px')
    // 抓住拖动的光标，按住时是抓取态。
    expect(preview).toMatch(/\.tabbar-scroll\[data-overflow-left='true'\],\n\.tabbar-scroll\[data-overflow-right='true'\][^}]*cursor: grab/)
    expect(preview).toMatch(/\[data-panning='true'\][^}]*cursor: grabbing/)
  })

  it('compresses tabs like a browser before the strip scrolls', () => {
    // 标签先收缩再出滚动条：flex 允许收缩并保留一个可读的最小宽度。
    const tab = preview.indexOf('.tab {')
    const block = preview.slice(tab, preview.indexOf('}', tab))
    expect(block).toContain('flex: 0 1 auto')
    expect(block).toContain('min-width: 76px')
    expect(block).not.toContain('flex-shrink: 0')
  })
})
