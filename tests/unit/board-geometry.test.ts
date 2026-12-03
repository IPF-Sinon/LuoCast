// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { readSource } from '../helpers/source'

/**
 * The board's geometry: the blind, the roll bar under it, and the margins at its sides.
 *
 * jsdom does not lay anything out, so these read the stylesheet rather than measure a
 * rendered box. That is the honest limit of this file — it pins the rules that decide the
 * geometry, not the pixels they produce.
 */
const css = readSource('src/renderer/src/styles/reader.css')

/** The declaration block of the rule whose selector is exactly `selector`. */
function ruleBody(source: string, selector: string): string {
  const at = source.indexOf(selector)
  if (at < 0) throw new Error('selector not found: ' + selector)
  const open = source.indexOf('{', at)
  let depth = 1
  for (let i = open + 1; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1
    else if (source[i] === '}') {
      depth -= 1
      if (depth === 0) return source.slice(open + 1, i)
    }
  }
  throw new Error('unbalanced block for ' + selector)
}

describe('the blind and the roll bar share their width', () => {
  it('puts the side margins on the blind, not on the paper or the bar', () => {
    // The paper and the roll bar are both children of the blind and both stretch to it.
    // A margin on either of them instead would pull that one edge in and leave the other
    // flush, which is exactly the kind of misalignment that reads as a rendering fault.
    const blind = ruleBody(css, '.whiteboard {')
    expect(blind).toMatch(/left:\s*clamp\(/)
    expect(blind).toMatch(/right:\s*clamp\(/)
    const paper = ruleBody(css, '.whiteboard-paper {')
    expect(paper).not.toMatch(/\bleft:/)
    expect(paper).not.toMatch(/\bright:/)
    expect(paper).not.toMatch(/\bmargin-left:/)
    expect(paper).not.toMatch(/\bmargin-right:/)
    const roll = ruleBody(css, '.board-roll {')
    expect(roll).not.toMatch(/\bleft:/)
    expect(roll).not.toMatch(/\bright:/)
    expect(roll).not.toMatch(/\bmargin-left:/)
    expect(roll).not.toMatch(/\bmargin-right:/)
  })

  it('gives both sides the same margin', () => {
    // An asymmetric pair is a bug nobody notices until it is projected.
    const blind = ruleBody(css, '.whiteboard {')
    const left = /left:\s*([^;]+);/.exec(blind)
    const right = /right:\s*([^;]+);/.exec(blind)
    expect(left?.[1].trim()).toBe(right?.[1].trim())
  })

  it('does not add padding to the blind, which would inset the children again', () => {
    const blind = ruleBody(css, '.whiteboard {')
    expect(blind).not.toMatch(/\bpadding:/)
  })
})

describe('the paper and the bar meet without a notch', () => {
  it('does not round the paper where the bar is attached', () => {
    // The paper's bottom corners used to be rounded by 14px while the bar's top edge was
    // straight and full width. Between the curve and the straight edge there was a small
    // notch at each end, through which the dimmed slide showed — two slivers of deck at the
    // left and right of the bar, which read as the bar not reaching the board's edges.
    const paper = ruleBody(css, '.whiteboard-paper {')
    expect(paper).toMatch(/border-radius:\s*0;/)
    expect(paper).not.toMatch(/border-radius:[^;]*1[0-9]px/)
  })

  it('rounds only at the true bottom, on the bar', () => {
    const roll = ruleBody(css, '.board-roll {')
    expect(roll).toMatch(/border-radius:\s*0 0 \d+px \d+px/)
  })
})

describe('the roll bar sits flush under the paper', () => {
  it('is a flex item that neither grows nor shrinks', () => {
    // Without flex:none the bar is sized by its content and the paper takes the rest,
    // so the bar's height would change with the handle rather than staying 22px.
    const roll = ruleBody(css, '.board-roll {')
    expect(roll).toMatch(/flex:\s*none/)
  })

  it('is exactly as wide as the paper above it', () => {
    // Both are stretched by the blind's flex column, so neither declares a width of its
    // own. A width here would fight the blind's margins.
    const roll = ruleBody(css, '.board-roll {')
    expect(roll).not.toMatch(/\bwidth:/)
    const paper = ruleBody(css, '.whiteboard-paper {')
    expect(paper).not.toMatch(/\bwidth:/)
  })
})
