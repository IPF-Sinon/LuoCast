// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { paintToCss } from '../../src/renderer/src/components/PptxElement'
import { paintToCss as backgroundToCss } from '../../src/renderer/src/components/PptxSlideView'
import { readCode } from '../helpers/source'

/**
 * Three faults that only show on a real screen.
 *
 * 1. A translucent fill was drawn opaque, burying what was behind it.
 * 2. The incoming slide layer had no size of its own when no transition was running,
 *    so it was stretched by the fixed-size slide inside it and never scaled down.
 * 3. A double click selected a run of text, which a presenter cannot have.
 */

describe('1. a paint carries its alpha', () => {
  /**
   * page 4 of the deck has a 25% mask over a green-grey background. Painting it opaque
   * turned the green-grey into a near-black blue.
   */
  const solid = (alpha: number | undefined): string =>
    paintToCss({ kind: 'solid', color: '#3f7f5f', alpha })

  it('converts a translucent colour to rgba', () => {
    expect(solid(0.25)).toBe('rgba(63, 127, 95, 0.25)')
    expect(solid(0.25)).not.toBe('#3f7f5f')
  })

  it('honours alpha 0 as fully transparent rather than ignoring it', () => {
    // The trap: `if (alpha)` treats 0 as absent and paints the colour solid, which is
    // the opposite of what a zero alpha asks for.
    expect(solid(0)).toBe('rgba(63, 127, 95, 0)')
    expect(solid(0)).not.toBe('#3f7f5f')
  })

  it('leaves an absent alpha as the plain colour', () => {
    expect(solid(undefined)).toBe('#3f7f5f')
  })

  it('leaves a fully opaque alpha as the plain colour', () => {
    // alpha 1 is the same picture as no alpha, and the shorter value is the better one.
    expect(solid(1)).toBe('#3f7f5f')
  })

  it('applies the alpha of each gradient stop', () => {
    const css = paintToCss({
      kind: 'gradient',
      angle: 90,
      stops: [
        { offset: 0, color: '#ff0000', alpha: 0.5 },
        { offset: 1, color: '#0000ff' }
      ]
    })
    expect(css).toContain('rgba(255, 0, 0, 0.5)')
    // A stop without an alpha keeps its plain colour.
    expect(css).toContain('#0000ff')
  })

  it('applies a zero alpha on a gradient stop too', () => {
    const css = paintToCss({
      kind: 'gradient',
      stops: [
        { offset: 0, color: '#ff0000', alpha: 0 },
        { offset: 1, color: '#0000ff' }
      ]
    })
    expect(css).toContain('rgba(255, 0, 0, 0)')
  })

  it('still renders a plain solid and a none fill as before', () => {
    expect(paintToCss({ kind: 'solid', color: '#abcdef' })).toBe('#abcdef')
    expect(paintToCss({ kind: 'none' })).toBe('transparent')
    expect(paintToCss(undefined)).toBe('transparent')
  })

  it('leaves a colour it cannot parse alone rather than emitting broken rgba', () => {
    // A gradient or a named colour reaching here must not become rgba(NaN).
    const css = paintToCss({ kind: 'solid', color: 'transparent', alpha: 0.5 })
    expect(css).toBe('transparent')
  })

  it('does the same for a slide background', () => {
    // The background has its own resolver, and it ignored alpha in exactly the same way.
    expect(backgroundToCss({ kind: 'solid', color: '#3f7f5f', alpha: 0.25 })).toBe(
      'rgba(63, 127, 95, 0.25)'
    )
    expect(backgroundToCss({ kind: 'solid', color: '#3f7f5f' })).toBe('#3f7f5f')
  })
})

describe('2. the incoming slide layer always has the stage size', () => {
  /**
   * The bug: className was `outgoing ? 'transition-layer transition-in' : undefined`.
   * In the resting state the div had no sizing rule at all, so the fixed 1280x720 slide
   * inside it set its size, PptxSlideView measured a box as large as the slide, and the
   * computed scale was always 1 — a full-screen slide overflowed on every side.
   */
  const transition = readCode('src/renderer/src/components/PptxTransition.tsx')

  it('keeps the sizing class in the resting state', () => {
    expect(transition).toMatch(/className="transition-layer"/)
  })

  it('no longer makes the class conditional', () => {
    expect(transition).not.toMatch(/className=\{outgoing \?/)
  })

  it('keeps only the animation conditional', () => {
    // The style is still applied only while a transition runs; the box is not.
    expect(transition).toMatch(/outgoing && transition/)
    expect(transition).toMatch(/animationName:/)
  })
})

describe('2b. the fit is measured without the animation in the way', () => {
  const view = readCode('src/renderer/src/components/PptxSlideView.tsx')

  it('measures the layout box rather than the transformed box', () => {
    // pptx-tr-zoom-in starts at scale(0.82); getBoundingClientRect reports the
    // transformed rectangle, so measuring mid-animation computed a wrong scale.
    expect(view).toMatch(/holder\.clientWidth/)
    expect(view).toMatch(/holder\.clientHeight/)
    expect(view).not.toMatch(/holder\.getBoundingClientRect\(\)\.width/)
  })

  it('lets the scaled slide keep its own width inside a flex parent', () => {
    const css = readCode('src/renderer/src/styles/pptx.css')
    const rule = /\.pptx-scale\s*\{([^}]*)\}/.exec(css)
    expect(rule).not.toBeNull()
    expect(rule![1]).toMatch(/flex-shrink:\s*0/)
  })
})

describe('3. presenting does not select text', () => {
  const pptxCss = readCode('src/renderer/src/styles/pptx.css')
  const playbackCss = readCode('src/renderer/src/styles/playback.css')

  function ruleBody(css: string, selector: string): string {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const match = new RegExp(escaped + '\\s*\\{([^}]*)\\}').exec(css)
    if (!match) throw new Error('selector not found: ' + selector)
    return match[1]
  }

  it('turns selection off on the slide', () => {
    const slide = ruleBody(pptxCss, '.pptx-slide')
    expect(slide).toMatch(/user-select:\s*none/)
    expect(slide).toMatch(/-webkit-user-select:\s*none/)
  })

  it('turns selection off on the playback view', () => {
    const playback = ruleBody(playbackCss, '.playback')
    expect(playback).toMatch(/user-select:\s*none/)
  })

  it('gives it back to text fields inside playback', () => {
    // The side pager's jump field is inside the playback view; text that cannot be
    // selected cannot be edited.
    expect(playbackCss).toMatch(/\.playback input/)
    expect(playbackCss).toMatch(/\.playback textarea/)
    const fields = /\.playback input,\s*\n\.playback textarea\s*\{([^}]*)\}/.exec(playbackCss)
    expect(fields).not.toBeNull()
    expect(fields![1]).toMatch(/user-select:\s*text/)
  })

  it('does not disable selection globally', () => {
    // A blanket rule on the document would break every input in the app.
    expect(playbackCss).not.toMatch(/^\s*\*\s*\{[^}]*user-select/m)
    expect(pptxCss).not.toMatch(/^\s*\*\s*\{[^}]*user-select/m)
  })
})
