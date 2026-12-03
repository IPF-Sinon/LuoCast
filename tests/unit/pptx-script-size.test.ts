// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { SCRIPT_SCALE, scaleScriptRuns } from '../../src/renderer/src/lib/pptx/rpv-overlay'

/**
 * Superscript and subscript sizes.
 *
 * The library intends to shrink these itself, but the line is
 *   span.style.fontSize = span.style.fontSize || '0.75em'
 * and it runs after the run's own size has been written, so the left side is always
 * truthy and the fallback never fires. Every scripted run that states a size renders at
 * full height — which is a width problem, not a cosmetic one: it pushed 验， and 判 onto
 * the next line on pages 57 and 44 and took the answer row with them.
 */

const root = (html: string): HTMLElement => {
  const div = document.createElement('div')
  div.innerHTML = html
  return div
}

describe('script runs', () => {
  it('shrinks a superscript that states its own size', () => {
    const div = root('<span style="font-size:28pt;vertical-align:super">15</span>')
    scaleScriptRuns(div)
    const span = div.querySelector('span')!
    expect(Number.parseFloat(span.style.fontSize)).toBeCloseTo(28 * SCRIPT_SCALE, 3)
    // The unit is preserved: 19.04 would be 19px, which is a different size entirely.
    expect(span.style.fontSize.endsWith('pt')).toBe(true)
  })

  it('shrinks a subscript the same way', () => {
    const div = root('<span style="font-size:20px;vertical-align:sub">4</span>')
    scaleScriptRuns(div)
    const span = div.querySelector('span')!
    expect(Number.parseFloat(span.style.fontSize)).toBeCloseTo(20 * SCRIPT_SCALE, 3)
    expect(span.style.fontSize.endsWith('px')).toBe(true)
  })

  it('leaves a scripted run with no stated size alone', () => {
    // Nothing to short-circuit on, so the library's own 0.75em did apply. Scaling again
    // would make it 0.51em and shrink the run twice.
    const div = root('<span style="vertical-align:super">15</span>')
    scaleScriptRuns(div)
    const span = div.querySelector('span')!
    expect(span.style.fontSize).toBe('')
  })

  it('leaves the library 0.75em fallback alone rather than reading it as a number', () => {
    // This is the case that shipped broken. parseFloat('0.75em') is 0.75 — finite and
    // positive — so a unit-blind implementation accepted it and wrote "0.51px", turning a
    // correctly-sized superscript into an invisible one. The unit decides, not the number.
    const div = root('<span style="font-size:0.75em;vertical-align:super">15</span>')
    scaleScriptRuns(div)
    const span = div.querySelector('span')!
    expect(span.style.fontSize).toBe('0.75em')
  })

  it('leaves any em size alone, whatever its value', () => {
    const div = root('<span style="font-size:1.5em;vertical-align:sub">4</span>')
    scaleScriptRuns(div)
    expect(div.querySelector('span')!.style.fontSize).toBe('1.5em')
  })

  it('does not compound when sync runs again', () => {
    // syncOverlay runs on every step change, so the same span is visited repeatedly.
    const div = root('<span style="font-size:28pt;vertical-align:super">15</span>')
    scaleScriptRuns(div)
    scaleScriptRuns(div)
    scaleScriptRuns(div)
    const span = div.querySelector('span')!
    expect(Number.parseFloat(span.style.fontSize)).toBeCloseTo(28 * SCRIPT_SCALE, 3)
  })

  it('zeroes the line box so correcting the size does not raise the paragraph', () => {
    const div = root('<span style="font-size:28pt;vertical-align:super">15</span>')
    scaleScriptRuns(div)
    expect(div.querySelector('span')!.style.lineHeight).toBe('0')
  })

  it('ignores ordinary runs', () => {
    const div = root('<span style="font-size:28pt">N</span>')
    scaleScriptRuns(div)
    const span = div.querySelector('span')!
    expect(span.style.fontSize).toBe('28pt')
    expect(span.getAttribute('data-luocast-script-scaled')).toBeNull()
  })

  it('handles a page with several scripted runs', () => {
    const div = root(
      '<span style="font-size:28pt;vertical-align:super">15</span>' +
        '<span style="font-size:28pt">N</span>' +
        '<span style="font-size:28pt;vertical-align:sub">4</span>'
    )
    scaleScriptRuns(div)
    const spans = Array.from(div.querySelectorAll('span'))
    expect(Number.parseFloat(spans[0].style.fontSize)).toBeCloseTo(28 * SCRIPT_SCALE, 3)
    expect(spans[1].style.fontSize).toBe('28pt')
    expect(Number.parseFloat(spans[2].style.fontSize)).toBeCloseTo(28 * SCRIPT_SCALE, 3)
  })
})