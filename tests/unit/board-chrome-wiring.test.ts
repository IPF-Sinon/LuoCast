import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

/**
 * Four interaction faults, all of them things that are present in the source but wired to
 * nothing: a handler never passed, a node in the wrong parent, a prop never set, and one
 * element drawn twice. None could be caught by a rendering test, because each one renders
 * perfectly well — it just renders the wrong thing.
 *
 * jsdom does not compute layout or run pointer gestures, so these read the sources. What
 * that covers honestly: the wiring exists and points at the right thing.
 */
const root = resolve(__dirname, '../..')
const read = (p: string): string => readFileSync(resolve(root, p), 'utf8')
const strip = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//g, '')

const playback = read('src/renderer/src/pages/Playback.tsx')
const readerCss = strip(read('src/renderer/src/styles/reader.css'))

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

describe('the board can be put away from its own handle', () => {
  it('passes onCollapse, so the ^ on the roll bar does something', () => {
    // Whiteboard calls onCollapse?.() — optional, so without this prop the button is
    // present, pressable, and does nothing at all.
    expect(playback).toMatch(/onCollapse=\{\(\) => setBoardOpen\(false\)\}/)
  })

  it('does not pass a callback that leaves the board open', () => {
    expect(playback).not.toMatch(/onCollapse=\{\(\) => \{\}\}/)
  })
})

describe('the board page pill sits on the paper', () => {
  it('is a child of Whiteboard, not a sibling', () => {
    // As a sibling it was positioned against the window and floated outside the sheet it
    // belongs to — over the slide behind the board. Sliced to include the closing tag, so
    // that a BoardPager placed after </Whiteboard> is not counted as inside it.
    const open = playback.indexOf('<Whiteboard')
    const close = playback.indexOf('</Whiteboard>', open)
    expect(open).toBeGreaterThan(-1)
    expect(close).toBeGreaterThan(open)
    const board = playback.slice(open, close)
    expect(board).toContain('<BoardPager')
    expect(board).not.toContain('</Whiteboard>')
  })

  it('is no longer rendered beside the board', () => {
    // The old shape was <Whiteboard/><BoardPager/> inside one fragment.
    expect(playback).not.toMatch(/\/>\s*<BoardPager/)
  })

  it('keeps its handlers', () => {
    const board = playback.slice(playback.indexOf('<Whiteboard'), playback.indexOf('</Whiteboard>'))
    expect(board).toMatch(/onPrev=/)
    expect(board).toMatch(/onNext=/)
    expect(board).toMatch(/onAdd=/)
  })
})

describe('the page number is shown once, not twice', () => {
  it('hides the bar capsule when the buttons are on the side', () => {
    // The side column shows the page number and the progress bar itself; the capsule in
    // the bar showed the same "14 / 62" again on the same screen.
    expect(playback).toMatch(/hidePageCapsule=\{navPosition === 'side'\}/)
  })

  it('uses the same condition as the side buttons themselves', () => {
    // Two different conditions would let a state exist where both are shown or neither.
    expect(playback).toMatch(/hidePaging=\{navPosition === 'side'\}/)
  })
})

describe('one eraser cursor, not two', () => {
  it('draws no cursor of its own', () => {
    // InkLayer draws one that knows the contact size and whether it is a palm, and the
    // board draws its own. A third copy at the pointer put two rings on the same spot,
    // offset by however far apart the two handlers last fired.
    expect(playback).not.toMatch(/className="eraser-cursor"/)
    expect(playback).not.toMatch(/data-testid="eraser-cursor"/)
  })

  it('keeps no dead tracking state behind', () => {
    // Removing the element left the position state written and never read.
    expect(playback).not.toMatch(/eraserAt/)
  })
})

describe('the eraser ring and the ink panels follow the theme', () => {
  it('tints the ring from the accent', () => {
    const body = ruleBody(readerCss, '.eraser-cursor')
    expect(body).toMatch(/border:\s*2px solid var\(--toolbar-accent, var\(--accent\)\)\s*;/)
    expect(body).toMatch(/color:\s*var\(--toolbar-accent, var\(--accent\)\)\s*;/)
    expect(body).not.toMatch(/rgba\(15, 23, 42/)
  })

  it('keeps a white halo so the ring reads on any background', () => {
    // A themed ring alone vanishes into a slide that happens to share the accent colour.
    const body = ruleBody(readerCss, '.eraser-cursor')
    expect(body).toMatch(/0 0 0 1\.5px rgba\(255, 255, 255, 0\.92\)/)
  })

  it('tints the pen and eraser panels the same way as the bar', () => {
    const body = ruleBody(readerCss, '.ink-popover')
    expect(body).toMatch(/background:\s*color-mix\(in srgb, var\(--toolbar-accent, var\(--accent\)\) 22%/)
    expect(body).toMatch(/border:\s*1px solid\s+color-mix\(in srgb, var\(--toolbar-accent, var\(--accent\)\) 38%/)
  })

  it('no longer hard-codes the panel background', () => {
    const body = ruleBody(readerCss, '.ink-popover')
    expect(body).not.toMatch(/rgba\(20, 24, 32, 0\.82\)/)
  })

  it('lets the floating ball inherit the same panel colours', () => {
    // The ball re-anchors the panel but must not restate its colours, or the two modes
    // would drift apart again.
    const body = ruleBody(readerCss, '.fab-root .ink-popover')
    expect(body).not.toMatch(/background:/)
    expect(body).not.toMatch(/border:/)
  })
})
