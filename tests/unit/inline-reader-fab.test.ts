import { describe, expect, it } from 'vitest'
import { readCode } from '../helpers/source'

/**
 * The reading workspace's own toolbar, which was fixed in the playback view but not here.
 *
 * Both faults are of the same kind: a copy of behaviour that was corrected in one place and
 * left alone in the other. The reader is the default surface for DOCX, PDF and XLS, so most
 * of the time this is the toolbar a person actually uses.
 */
const inlineReader = readCode('src/renderer/src/components/InlineReader.tsx')
const readerCss = readCode('src/renderer/src/styles/reader.css')

/** The declaration block of the rule whose selector is exactly `selector`. */
function ruleBody(css: string, selector: string): string {
  let from = 0
  for (;;) {
    const at = css.indexOf(selector, from)
    if (at < 0) throw new Error('selector not found: ' + selector)
    from = at + selector.length
    let back = at - 1
    while (back >= 0 && /\s/.test(css[back])) back -= 1
    const before = back >= 0 ? css[back] : ''
    if (before && /[^}/*]/.test(before)) continue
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

describe('choosing a tool does not put the fan away', () => {
  it('only sets the tool', () => {
    // The playback view was fixed first; this is the same handler in the reader, which is
    // what DOCX, PDF and XLS open in — so this is the copy most people actually met.
    const onTool = inlineReader.slice(inlineReader.indexOf('onTool={(next) =>'), inlineReader.indexOf('onPopover='))
    expect(onTool).toMatch(/setTool\(next\)/)
    expect(onTool).not.toMatch(/setExpanded\(false\)/)
  })

  it('does not fold itself when a stroke starts', () => {
    // It used to fold on the first touch. That read as the menu closing on its own while
    // the pen was in use, and it made every colour change a second trip through the ball.
    // The fan now stays where the presenter left it, like the PDF column already did.
    expect(inlineReader).not.toMatch(/onStrokeStart=\{\(\) => setExpanded\(false\)\}/)
    expect(inlineReader).toMatch(/onStrokeStart=\{\(\) => undefined\}/)
  })

  it('still closes when the ball itself is tapped', () => {
    expect(inlineReader).toMatch(/onToggle=\{\(\) => setExpanded\(\(open\) => !open\)\}/)
  })
})

describe('the reader board can be put away', () => {
  it('passes onCollapse to the whiteboard', () => {
    // Without it the ^ on the roll bar is present and inert, exactly as it was in playback
    // before that was fixed there.
    expect(inlineReader).toMatch(/onCollapse=\{\(\) => setBoardOpen\(false\)\}/)
  })

  it('passes it to a Whiteboard, not some other component', () => {
    const open = inlineReader.indexOf('<Whiteboard')
    const close = inlineReader.indexOf('/>', open)
    const board = inlineReader.slice(open, close)
    expect(open).toBeGreaterThan(-1)
    expect(board).toContain('onCollapse')
  })
})

describe('the chrome follows the theme and the opacity setting', () => {
  it('takes its background from the pre-blended chrome colour', () => {
    // The background is blended in App.tsx, where the alpha can be exactly the setting.
    // A color-mix here of an opaque accent with a translucent dark made every surface more
    // opaque than the number said, which is what the report was about.
    const body = ruleBody(readerCss, '.fab-ball')
    expect(body).toMatch(/background:\s*var\(--toolbar-bg/)
    // A border may still be tinted; the BACKGROUND must not be, because that is the part
    // whose alpha the setting controls.
    expect(body).not.toMatch(/background:\s*color-mix\(/)
  })

  it('gives the selected tool the same surface as its neighbours', () => {
    // A selected tool used to be the solid accent: the one button the opacity setting did
    // not reach, sitting right next to buttons that followed it.
    const body = ruleBody(readerCss, ".fab-item-arc[data-active='true']")
    expect(body).not.toMatch(/background:\s*var\(--toolbar-accent\)\s*;/)
    expect(body).toMatch(/background:\s*var\(--toolbar-bg-strong/)
    // Selection is still unambiguous: a ring in the accent colour.
    expect(body).toMatch(/box-shadow/)
  })

  it('keeps a disabled button on the same surface', () => {
    // Disabled used a fixed dark fill, so it read as "a different transparency".
    const body = ruleBody(readerCss, '.fab-item-arc:disabled')
    expect(body).toMatch(/background:\s*var\(--toolbar-bg/)
    expect(body).not.toMatch(/background:\s*rgba\(18, 22, 30, 0\.28\)/)
  })

  it('derives the alpha straight from the setting', () => {
    // 60% must be 0.6, not a value raised on the way.
    const app = readCode('src/renderer/src/App.tsx')
    expect(app).toMatch(/'--toolbar-surface',\s*String\(percent \/ 100\)/)
    expect(app).toMatch(/'--bar-bg',\s*rgba\(dark, alpha\)/)
    expect(app).toMatch(/'--toolbar-bg',\s*rgba\(mix\(accentRgb, dark, 0\.22\), alpha\)/)
  })

  it('does not fade the whole ball on top of the background alpha', () => {
    // A 0.94 opacity at rest meant the ball was always more opaque than the setting.
    const collapsed = ruleBody(readerCss, ".fab-root[data-expanded='false'] .fab-ball")
    expect(collapsed).not.toMatch(/opacity:\s*0\.9/)
  })
})

describe('the settings panel does not cover the ball it belongs to', () => {
  it('opens beside the ball, not above it', () => {
    // The panel used to sit at bottom: calc(100% + 10px), which is exactly where the arc
    // of tool buttons is. Opening the pen settings hid the ball and the buttons it was
    // opened from, so the control the reader had just pressed vanished under its own
    // settings.
    const popover = ruleBody(readerCss, '.fab-root .ink-popover')
    expect(popover).not.toMatch(/bottom:\s*calc\(100%/)
    expect(popover).toMatch(/top:\s*50%/)
  })

  it('is pushed clear of the arc on either side', () => {
    const left = ruleBody(readerCss, ".fab-root[data-side='left'] .ink-popover")
    const right = ruleBody(readerCss, ".fab-root[data-side='right'] .ink-popover")
    // The arc radius is 90px, so the panel must clear more than that from the ball.
    expect(left).toMatch(/left:\s*calc\(100% \+ \d+px\)/)
    expect(right).toMatch(/right:\s*calc\(100% \+ \d+px\)/)
  })

  it('cannot run off the window', () => {
    const popover = ruleBody(readerCss, '.fab-root .ink-popover')
    expect(popover).toMatch(/max-width:\s*min\(\d+px,\s*calc\(100vw/)
  })
})

describe('the floating ball offers fullscreen instead of ending the show', () => {
  it('toggles fullscreen and says which way it will go', () => {
    const toolbar = readCode('src/renderer/src/components/FloatingBallToolbar.tsx')
    const start = toolbar.indexOf("id: 'end'")
    const action = toolbar.slice(start, toolbar.indexOf('    }', start))
    expect(action).toMatch(/fullscreen \? '退出全屏' : '全屏'/)
    expect(action).toMatch(/onToggleFullscreen/)
    // Ending the show outright was the one action that could not be undone.
    expect(action).not.toMatch(/props\.onEnd\)/)
  })
})