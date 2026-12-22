// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it, vi } from 'vitest'
import { readSource } from '../helpers/source'
import { HomeView, type HomeViewProps } from '../../src/renderer/src/components/HomeView'

/**
 * The home page has to fill its row and centre its column inside it.
 *
 * Asserted against the stylesheet rather than a rendered node because jsdom does not
 * compute layout: it reports every element as 0x0, so a rendering test would pass whatever
 * the CSS said.
 *
 * The bug this locks down is worth stating — .home set height:100% but no flex, and its
 * parent is a flex row, so the box shrank to the width of the mascot and the centred column
 * sat against the left edge of the window.
 *
 * Comments are stripped before anything is matched. The first version of this test did not
 * do that, and the explanatory comment beside the fix contains the words "flex: 1", so the
 * test passed with the declaration deleted: it was reading its own prose.
 */
const source = readSource('src/renderer/src/styles/home.css')
const css = source.replace(/\/\*[\s\S]*?\*\//g, '')

/** The declaration block of the rule whose selector is exactly `selector`. */
function ruleBody(selector: string): string {
  let from = 0
  for (;;) {
    const at = css.indexOf(selector, from)
    if (at < 0) throw new Error('selector not found: ' + selector)
    from = at + selector.length
    const before = at === 0 ? '' : css[at - 1]
    // Must be the whole selector, not the start of a longer one such as .home-main.
    if (before && !/[\s}/*]/.test(before)) continue
    const after = /^\s*\{/.exec(css.slice(from))
    if (!after) continue
    const start = from + after[0].length
    let depth = 1
    for (let i = start; i < css.length; i += 1) {
      if (css[i] === '{') depth += 1
      else if (css[i] === '}') {
        depth -= 1
        if (depth === 0) return css.slice(start, i)
      }
    }
    throw new Error('unbalanced block for ' + selector)
  }
}

/** The contents of a top-level `@media` block whose query contains `query`. */
function mediaBlock(query: string): string {
  const pattern = new RegExp('@media[^{]*' + query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '[^{]*\\{')
  const match = pattern.exec(css)
  if (!match) throw new Error('media query not found: ' + query)
  const start = match.index + match[0].length
  let depth = 1
  for (let i = start; i < css.length; i += 1) {
    if (css[i] === '{') depth += 1
    else if (css[i] === '}') {
      depth -= 1
      if (depth === 0) return css.slice(start, i)
    }
  }
  throw new Error('unbalanced media block: ' + query)
}

/** A rule inside a block, by exact selector. */
function ruleIn(block: string, selector: string): string {
  const at = block.indexOf(selector)
  if (at < 0) throw new Error('selector not found in block: ' + selector)
  const open = block.indexOf('{', at + selector.length)
  if (open < 0) throw new Error('block missing for: ' + selector)
  const close = block.indexOf('}', open + 1)
  return block.slice(open + 1, close)
}

describe('home page layout', () => {
  it('fills the row it sits in instead of shrinking to its content', () => {
    const body = ruleBody('.home')
    // Without this the box is content-width and the centring happens in a box the width of
    // the mascot rather than the window — exactly the reported bug.
    expect(body).toMatch(/(?:^|[;\s])flex:\s*1\s*;/)
    // A flex item refuses to shrink below its content unless this is set.
    expect(body).toMatch(/(?:^|[;\s])min-width:\s*0\s*;/)
  })

  it('centres the column on both axes', () => {
    const body = ruleBody('.home')
    expect(body).toMatch(/justify-content:\s*center\s*;/)
    expect(body).toMatch(/align-items:\s*center\s*;/)
  })

  it('keeps the column itself centred in its own box', () => {
    const body = ruleBody('.home-main')
    expect(body).toMatch(/flex-direction:\s*column\s*;/)
    expect(body).toMatch(/align-items:\s*center\s*;/)
  })

  it('keeps the two groups stacked on narrow windows', () => {
    // The wrappers are what let the wide rule rearrange the page; on a narrow window
    // they must still be ordinary vertical flex columns, not a row.
    const match = /\.home-hero,\s*\.home-side\s*\{([^}]*)\}/.exec(css)
    expect(match).not.toBeNull()
    const body = match![1]
    expect(body).toMatch(/flex-direction:\s*column\s*;/)
    expect(body).toMatch(/align-items:\s*center\s*;/)
  })

  it('lays the hero and file column side by side on wide windows', () => {
    const wide = mediaBlock('min-width: 640px')
    const main = ruleIn(wide, '.home-main')
    expect(main).toMatch(/display:\s*grid\s*;/)
    expect(main).toMatch(/grid-template-columns:\s*minmax\(0,\s*1fr\)\s+minmax\(280px,/)
    // The page takes the available width up to a generous cap, and the box model must
    // include padding or a wide window grows horizontal scrollbars.
    expect(main).toMatch(/width:\s*100%\s*;/)
    expect(ruleBody('.home-main')).toMatch(/box-sizing:\s*border-box\s*;/)
    expect(main).toMatch(/margin-inline:\s*auto\s*;/)
    expect(ruleIn(wide, '.home-side')).toMatch(/align-items:\s*stretch\s*;/)
    expect(ruleIn(wide, '.home-recent')).toMatch(/width:\s*100%\s*;/)
    // Cards keep their two-column shape rather than collapsing into a single list.
    expect(ruleIn(wide, '.home-cards')).toMatch(/grid-template-columns:\s*repeat\(2,/)
  })

  it('does not apply the side-by-side layout below the wide breakpoint', () => {
    // No base rule may put the two groups in a row: only the min-width query does.
    const base = ruleBody('.home-main')
    expect(base).not.toMatch(/display:\s*grid\s*;/)
    expect(base).not.toMatch(/grid-template-columns/)
    // The only layout override is scoped to a min-width query; a max-width query must
    // not undo the wide layout on the screens it is meant for.
    expect(mediaBlock('min-width: 640px')).toContain('.home-main')
    expect(css).not.toMatch(/@media\s*\(\s*max-width[^{]*\{[^}]*\.home-main/)
  })
})

const drag = vi.hoisted(() => ({ handler: null as ((event: { type: string; position?: { x: number; y: number } }) => void) | null }))

vi.mock('../../src/renderer/src/platform/api', () => ({
  platform: () => ({
    onDragEvent: (handler: typeof drag.handler) => {
      drag.handler = handler
      return () => {
        drag.handler = null
      }
    }
  })
}))

type Props = HomeViewProps

async function mount(overrides: Partial<Props> = {}) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  const props: Props = {
    onOpenSettings: vi.fn(),
    onOpenAbout: vi.fn(),
    onPick: vi.fn(),
    ...overrides
  }
  await act(async () => {
    root.render(createElement(HomeView, props))
  })
  return {
    container,
    props,
    async cleanup() {
      await act(async () => root.unmount())
      container.remove()
      vi.unstubAllGlobals()
    }
  }
}

describe('home page structure', () => {
  it('groups the hero and the file column as separate children', async () => {
    const { container, cleanup } = await mount({ recent: ['C:\\decks\\a.pptx'] })
    try {
      const main = container.querySelector('.home-main')!
      expect(main.querySelector(':scope > .home-hero')).not.toBeNull()
      expect(main.querySelector(':scope > .home-side')).not.toBeNull()
      expect(main.querySelector('.home-hero .home-mascot')).not.toBeNull()
      expect(main.querySelector('.home-hero .home-title')).not.toBeNull()
      expect(main.querySelector('.home-side .home-cards')).not.toBeNull()
      expect(main.querySelector('.home-side .home-recent')).not.toBeNull()
    } finally {
      await cleanup()
    }
  })

  it('keeps all four format cards and passes the category through', async () => {
    const { container, props, cleanup } = await mount()
    try {
      for (const kind of ['ppt', 'pdf', 'xls', 'docx']) {
        expect(container.querySelector('[data-testid="home-card-' + kind + '"]')).not.toBeNull()
      }
      await act(async () => {
        container.querySelector<HTMLButtonElement>('[data-testid="home-card-pdf"]')!.click()
      })
      expect(props.onPick).toHaveBeenCalledWith('pdf')
      await act(async () => {
        container.querySelector<HTMLButtonElement>('[data-testid="home-mascot"]')!.click()
      })
      expect(props.onPick).toHaveBeenCalledWith(undefined)
    } finally {
      await cleanup()
    }
  })

  it('keeps recent files openable, removable and clearable', async () => {
    const onOpenRecent = vi.fn()
    const onRemoveRecent = vi.fn()
    const onClearRecent = vi.fn()
    const recent = ['C:\\decks\\a.pptx', '/tmp/report.pdf']
    const { container, cleanup } = await mount({ recent, onOpenRecent, onRemoveRecent, onClearRecent })
    try {
      const opens = container.querySelectorAll<HTMLButtonElement>('.home-recent-open')
      expect(opens).toHaveLength(2)
      await act(async () => { opens[1].click() })
      expect(onOpenRecent).toHaveBeenCalledWith('/tmp/report.pdf')
      const removes = container.querySelectorAll<HTMLButtonElement>('.home-recent-remove')
      expect(removes).toHaveLength(2)
      await act(async () => { removes[0].click() })
      expect(onRemoveRecent).toHaveBeenCalledWith(recent[0])
      await act(async () => {
        container.querySelector<HTMLButtonElement>('.home-recent-clear')!.click()
      })
      expect(onClearRecent).toHaveBeenCalledTimes(1)
    } finally {
      await cleanup()
    }
  })

  it('hides the recent section when there is no history', async () => {
    const { container, cleanup } = await mount()
    try {
      expect(container.querySelector('.home-recent')).toBeNull()
    } finally {
      await cleanup()
    }
  })

  it('still reacts to a drag over the page', async () => {
    const { container, cleanup } = await mount()
    try {
      expect(drag.handler).not.toBeNull()
      await act(async () => {
        drag.handler?.({ type: 'enter', position: { x: 120, y: 80 } })
      })
      expect(container.querySelector('[data-testid="home-view"]')!.getAttribute('data-dragging')).toBe('true')
      expect(container.querySelector('[data-testid="home-drag-hint"]')).not.toBeNull()
      expect(document.querySelector('[data-testid="home-drag-badge"]')).not.toBeNull()
      await act(async () => {
        drag.handler?.({ type: 'leave' })
      })
      expect(container.querySelector('[data-testid="home-view"]')!.getAttribute('data-dragging')).toBe('false')
      expect(document.querySelector('[data-testid="home-drag-badge"]')).toBeNull()
    } finally {
      await cleanup()
    }
  })

  it('leaves a custom home page as a full-area iframe', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true }))
    const { container, cleanup } = await mount({ customHtmlPath: 'C:\\home\\mine.html' })
    try {
      const frame = container.querySelector('iframe.home-frame') as HTMLIFrameElement | null
      expect(frame).not.toBeNull()
      expect(frame!.getAttribute('src')).toBe('http://home.localhost/custom/mine.html')
      expect(frame!.getAttribute('sandbox')).toContain('allow-scripts')
      expect(container.querySelector('.home-main')).toBeNull()
    } finally {
      await cleanup()
    }
  })
})
