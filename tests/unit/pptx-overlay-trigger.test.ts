import { describe, expect, it } from 'vitest'
import { readCode } from '../helpers/source'

/**
 * When the overlay runs.
 *
 * This is the bug that made highlights, script sizes, animation and un-mirroring all
 * appear to work on the first slide and silently do nothing on every other page. The
 * overlay was re-applied from a useEffect keyed on a `ready` boolean, set by
 * onViewportReady.
 *
 * onViewportReady is not a render callback. In the library it is a useEffect whose
 * dependency list is [onViewportReady] alone, so it fires once when the container div is
 * first mounted — before any slide exists — and never again. The slide that is drawn
 * afterwards replaced an empty container that had already been corrected.
 *
 * onSlideRendered is the per-slide callback, and it fires again on every page change.
 */

const view = readCode('src/renderer/src/components/PptxSlideView.tsx')

describe('overlay trigger', () => {
  it('re-applies on every rendered slide, not once on mount', () => {
    expect(view).toContain('onSlideRendered')
    // A boolean cannot express "again": the second render sets it to the same value and
    // React skips the effect.
    expect(view).toContain('setRenderTick((n) => n + 1)')
  })

  it('does not drive the overlay from onViewportReady', () => {
    // Asserting on the callback wiring rather than the identifier: onViewportReady may
    // still be passed for other purposes, but it must not be what advances the tick.
    expect(view).not.toContain('onViewportReady={() => setReady')
    expect(view).not.toContain('const [ready, setReady]')
  })

  it('keys the overlay effect on the tick', () => {
    // The dependency array of the syncOverlay effect, found by its own closing bracket
    // rather than by position, so the assertion survives the effect being edited.
    const start = view.indexOf('useLayoutEffect')
    // The effect that calls syncOverlay, not the first useLayoutEffect in the file.
    const sync = view.indexOf('syncOverlay({', start)
    expect(sync).toBeGreaterThan(start)
    const match = /\}, \[([^\]]*)\]\)/.exec(view.slice(sync))
    expect(match).not.toBeNull()
    const deps = match![1]
    expect(deps).toContain('renderTick')
    expect(deps).toContain('step')
    // A stale boolean in the deps would be the same bug in a different shape.
    expect(deps).not.toContain('ready')
  })
})