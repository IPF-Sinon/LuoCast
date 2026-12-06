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

  it('still closes when a stroke starts', () => {
    // The fan must get out of the way when the pen touches the page; that is the one moment
    // it is genuinely in the way.
    expect(inlineReader).toMatch(/onStrokeStart=\{\(\) => setExpanded\(false\)\}/)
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

describe('the ball and its fan follow the theme', () => {
  it('tints the ball from the accent', () => {
    const body = ruleBody(readerCss, '.fab-ball')
    expect(body).toMatch(/background:\s*color-mix\(in srgb, var\(--toolbar-accent, var\(--accent\)\) 24%/)
    expect(body).toMatch(/border:\s*1px solid\s+color-mix\(in srgb, var\(--toolbar-accent, var\(--accent\)\) 42%/)
    // The rgba in the mix is the base the accent is mixed into, not a hard-coded colour:
    // what must not appear is a background that is *only* that rgba.
    expect(body).not.toMatch(/background:\s*rgba\(18, 22, 30, 0\.42\)\s*;/)
  })

  it('tints the ball while it is live, not only at rest', () => {
    // The base rule being themed while this one stayed grey was the trap: the ball only
    // showed its grey version while the pointer was anywhere near it.
    // This state shares one grouped rule with hover and focus-visible, so the selector has
    // to be the whole group rather than one arm of it.
    const group =
      ".fab-root[data-expanded='false'] .fab-ball:hover,\n" +
      ".fab-root[data-expanded='false'] .fab-ball:focus-visible,\n" +
      ".fab-root[data-expanded='true'] .fab-ball"
    const body = ruleBody(readerCss, group)
    expect(body).toMatch(/color-mix\(in srgb, var\(--toolbar-accent, var\(--accent\)\) 34%/)
    // Not the bare grey it used to be.
    expect(body).not.toMatch(/background:\s*rgba\(18, 22, 30, 0\.66\)\s*;/)
  })

  it('covers the collapsed-state rule too, not just the base one', () => {
    // The task called this out and it is the easy miss: a rule scoped to
    // data-expanded='false' wins over the base rule, so theming only the base leaves the
    // ball grey in the state it is in almost all the time.
    const collapsed = ruleBody(readerCss, ".fab-root[data-expanded='false'] .fab-ball")
    // That rule only adjusts scale and opacity, so it inherits the themed background — which
    // is correct, and worth asserting rather than assuming.
    expect(collapsed).not.toMatch(/background:/)
    // The hover/focus/expanded sibling is the one that does set a background, and it is themed.
    const hover = ruleBody(readerCss, ".fab-root[data-expanded='false'] .fab-ball:hover,\n.fab-root[data-expanded='false'] .fab-ball:focus-visible,\n.fab-root[data-expanded='true'] .fab-ball")
    expect(hover).toMatch(/--toolbar-accent/)
    expect(hover).not.toMatch(/background:\s*rgba\(18, 22, 30, 0\.66\)\s*;/)
  })

  it('tints the fan buttons from the accent', () => {
    const body = ruleBody(readerCss, '.fab-item-arc')
    expect(body).toMatch(/background:\s*color-mix\(in srgb, var\(--toolbar-accent, var\(--accent\)\) 24%/)
    expect(body).toMatch(/border:\s*1px solid\s+color-mix\(in srgb, var\(--toolbar-accent, var\(--accent\)\) 40%/)
    expect(body).not.toMatch(/background:\s*rgba\(18, 22, 30, 0\.72\)\s*;/)
  })

  it('tints them on hover as well', () => {
    const body = ruleBody(readerCss, '.fab-item-arc:hover:not(:disabled)')
    expect(body).toMatch(/color-mix\(in srgb, var\(--toolbar-accent, var\(--accent\)\) 40%/)
    expect(body).not.toMatch(/background:\s*rgba\(28, 34, 46, 0\.88\)\s*;/)
  })

  it('leaves the active state as the solid accent it already was', () => {
    // A selected tool is the accent at full strength; that rule was already correct and
    // theming it further would make "selected" and "hover" look the same.
    const body = ruleBody(readerCss, ".fab-item-arc[data-active='true']")
    expect(body).toMatch(/background:\s*var\(--toolbar-accent\)\s*;/)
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
