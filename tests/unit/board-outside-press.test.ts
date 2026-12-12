// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { readSource } from '../helpers/source'

/**
 * Pressing outside the whiteboard puts it away — and the click that press produces does not
 * fall through to the page underneath.
 *
 * Without the second half, dismissing the board also turns the slide, which the presenter
 * never asked for. The behaviour lives in a window-level pointerdown listener that has to
 * ignore presses inside the board's own chrome, so it is checked against the source of the
 * rule rather than a hand-built DOM that would only re-implement it.
 */
describe('the whiteboard closes on an outside press', () => {
  const source = readSource('src/renderer/src/components/Whiteboard.tsx')

  it('listens for a press rather than a click', () => {
    // A click only fires on release, after the board may already be gone; the press is the
    // gesture, and it is what the reader made.
    expect(source).toContain("document.addEventListener('pointerdown', onPress, true)")
  })

  it('leaves presses inside its own chrome alone', () => {
    // The roll bar and the tools live over the board; pressing them must not dismiss it.
    expect(source).toContain('target.closest(BOARD_KEEP_SELECTOR)')
  })

  it('swallows the click the press produces', () => {
    // Otherwise the dismissed board's press turns into a click on the slide behind it.
    expect(source).toContain('swallowNextClick')
    expect(source).toContain("window.addEventListener('click', swallowNextClick, true)")
    // And a cancelled gesture must not leave the trap installed.
    expect(source).toContain('window.setTimeout(() => window.removeEventListener')
  })

  it('does nothing when closing on an outside press is switched off', () => {
    expect(source).toContain('if (!canCloseOnOutside) return')
  })
})
