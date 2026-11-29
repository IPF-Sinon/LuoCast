import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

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
const source = readFileSync(
  resolve(__dirname, '../../src/renderer/src/styles/home.css'),
  'utf8'
)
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
})
