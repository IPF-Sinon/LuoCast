import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pageProgress, parsePageJump } from '../../src/renderer/src/components/SideNav'
import { clampBoardHeight, BOARD_MIN_VH, BOARD_BOTTOM_GAP_PX } from '../../src/renderer/src/components/BoardRoll'

/**
 * The geometry of the side pager and the board blind.
 *
 * The arithmetic is tested directly and the structure is asserted against the source,
 * because jsdom computes no layout: a test that rendered these and read a box would pass
 * whatever the stylesheet said, which is exactly the failure mode these rules exist to
 * prevent.
 */
const root = resolve(__dirname, '../..')
const read = (p: string): string => readFileSync(resolve(root, p), 'utf8')
const strip = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//g, '')

const readerCss = strip(read('src/renderer/src/styles/reader.css'))
const sideNav = read('src/renderer/src/components/SideNav.tsx')
const whiteboard = read('src/renderer/src/components/Whiteboard.tsx')
const boardRoll = read('src/renderer/src/components/BoardRoll.tsx')

/** The declaration block of the rule whose selector is exactly `selector`. */
function ruleBody(css: string, selector: string): string {
  let from = 0
  for (;;) {
    const at = css.indexOf(selector, from)
    if (at < 0) throw new Error('selector not found: ' + selector)
    from = at + selector.length
    const before = at === 0 ? '' : css[at - 1]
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

describe('the page progress bar', () => {
  it('is the fraction of pages reached, not the index', () => {
    // The off-by-one that matters: on the last page of a 62-page deck the bar must be
    // full, not 61/62. Anything else reads as a bug to whoever looks at it.
    expect(pageProgress(0, 62)).toBeCloseTo(1 / 62)
    expect(pageProgress(61, 62)).toBe(1)
    expect(pageProgress(30, 62)).toBeCloseTo(31 / 62)
  })

  it('is empty rather than NaN for a deck with no pages', () => {
    // A deck that has not finished loading reports zero pages, and NaN% is a broken style.
    expect(pageProgress(0, 0)).toBe(0)
    expect(pageProgress(0, -3)).toBe(0)
    expect(pageProgress(0, Number.NaN)).toBe(0)
  })

  it('clamps an index past either end rather than overflowing the bar', () => {
    // Past the last page the bar is full, not wider than full.
    expect(pageProgress(99, 10)).toBe(1)
    // Before the first page there is nothing to show. This is the empty case, not the
    // first page: pageIndex 0 is page one and is already 1/10 of the way through.
    expect(pageProgress(-1, 10)).toBe(0)
  })
})

describe('jumping to a page', () => {
  it('reads a typed page number as a zero-based index', () => {
    expect(parsePageJump('14', 62)).toBe(13)
    expect(parsePageJump('  7 ', 62)).toBe(6)
  })

  it('clamps a number past the end to the last page', () => {
    // Typing 99 into a 62-page deck means the last page. Doing nothing would be read as a
    // broken field, which is how it was described when it did nothing.
    expect(parsePageJump('99', 62)).toBe(61)
  })

  it('rejects what is not a page number', () => {
    expect(parsePageJump('', 62)).toBeNull()
    expect(parsePageJump('abc', 62)).toBeNull()
    expect(parsePageJump('0', 62)).toBeNull()
    expect(parsePageJump('1.5', 62)).toBeNull()
    expect(parsePageJump('-2', 62)).toBeNull()
  })
})

describe('the side nav structure', () => {
  it('renders three tiles per side, mirrored', () => {
    // Two stacks, each previous / page / next. A single stack would leave a left-handed
    // presenter reaching across the screen.
    expect(sideNav).toMatch(/stack\('left'\)/)
    expect(sideNav).toMatch(/stack\('right'\)/)
    expect(sideNav).toMatch(/side-prev-/)
    expect(sideNav).toMatch(/side-page-/)
    expect(sideNav).toMatch(/side-next-/)
  })

  it('carries the progress bar inside the page tile', () => {
    expect(sideNav).toMatch(/side-nav-progress-fill/)
    expect(sideNav).toMatch(/width:\s*progress \* 100/)
  })

  it('offers a jump field rather than only repeated taps', () => {
    expect(sideNav).toMatch(/side-jump-input-/)
    expect(sideNav).toMatch(/parsePageJump/)
  })

  it('is 44 by 42 with a 12px radius, tinted from the accent over white', () => {
    const tile = ruleBody(readerCss, '.side-nav-tile')
    expect(tile).toMatch(/width:\s*44px/)
    expect(tile).toMatch(/height:\s*42px/)
    expect(tile).toMatch(/border-radius:\s*12px/)
    // Tinted rather than dark: white glyphs on a pale slide were invisible.
    expect(tile).toMatch(/color-mix\(in srgb, var\(--toolbar-accent, var\(--accent\)\)/)
    expect(tile).toMatch(/backdrop-filter:\s*blur\(12px\)/)
    // Dark text, not white.
    expect(tile).toMatch(/color:\s*#1f2937/)
  })

  it('spaces the tiles 6px apart', () => {
    const stack = ruleBody(readerCss, '.side-nav')
    expect(stack).toMatch(/gap:\s*6px/)
    expect(stack).toMatch(/flex-direction:\s*column/)
  })

  it('presses with a scale and returns', () => {
    const active = ruleBody(readerCss, '.side-nav-tile:active')
    expect(active).toMatch(/scale\(0\.94\)/)
  })
})

describe('the board blind', () => {
  it('hangs from the top edge with the side margins the design asks for', () => {
    const blind = ruleBody(readerCss, '.whiteboard')
    expect(blind).toMatch(/top:\s*0/)
    expect(blind).toMatch(/left:\s*clamp\(56px,\s*5\.5vw,\s*80px\)/)
    expect(blind).toMatch(/right:\s*clamp\(56px,\s*5\.5vw,\s*80px\)/)
    // No bottom: the height is set inline by the drag, and a bottom would fight it.
    expect(blind).not.toMatch(/bottom:/)
  })

  it('measures the canvas against the paper, not the window', () => {
    // The bug this prevents: strokes are stored as a fraction of the canvas, so a canvas
    // taller than the paper stretches every stroke vertically.
    expect(whiteboard).not.toMatch(/sizeCanvasToBox\(canvas,\s*window\.innerWidth/)
    expect(whiteboard).toMatch(/ResizeObserver/)
    expect(whiteboard).toMatch(/box\.clientHeight/)
  })

  it('repaints on a size change so the ink keeps its place', () => {
    expect(whiteboard).toMatch(/paintStrokes\(canvas, strokesRef\.current/)
  })

  it('rolls up in 220ms with the design easing, and not at all when motion is reduced', () => {
    expect(readerCss).toMatch(/220ms cubic-bezier\(0\.22, 1, 0\.36, 1\)/)
    const reduced = /@media \(prefers-reduced-motion: reduce\) \{([\s\S]*?)\n\}/.exec(readerCss)
    expect(reduced).not.toBeNull()
    expect(reduced ? reduced[1] : '').toMatch(/\.whiteboard/)
  })

  it('puts the pager on the paper rather than over the slide', () => {
    const pager = ruleBody(readerCss, '.board-pager')
    expect(pager).toMatch(/position:\s*absolute/)
    expect(pager).toMatch(/right:\s*12px/)
    expect(pager).toMatch(/bottom:\s*10px/)
    // Dark text on a pale pill, matching the tiles.
    expect(pager).toMatch(/color:\s*#1f2937/)
  })
})

describe('the board height clamp', () => {
  it('floors at 22vh', () => {
    // Below this the roll bar is taller than the paper it is holding up.
    const viewport = 1000
    const floor = (viewport * BOARD_MIN_VH) / 100
    expect(clampBoardHeight(0, viewport)).toBe(floor)
    expect(clampBoardHeight(10, viewport)).toBe(floor)
    expect(clampBoardHeight(-500, viewport)).toBe(floor)
  })

  it('ceils at the window less the bottom gap', () => {
    const viewport = 1000
    expect(clampBoardHeight(5000, viewport)).toBe(viewport - BOARD_BOTTOM_GAP_PX)
    expect(clampBoardHeight(viewport, viewport)).toBe(viewport - BOARD_BOTTOM_GAP_PX)
  })

  it('passes a height inside the range straight through', () => {
    expect(clampBoardHeight(600, 1000)).toBe(600)
  })

  it('never returns a ceiling below its floor on a very short window', () => {
    // A 200px window: 22vh is 44px and the ceiling would be 124px, but a shorter one would
    // invert the range and the board would jump to the ceiling on every drag.
    const tiny = 200
    const result = clampBoardHeight(50, tiny)
    expect(result).toBeGreaterThanOrEqual((tiny * BOARD_MIN_VH) / 100)
  })

  it('is wired to the drag, not to a fixed height', () => {
    expect(boardRoll).toMatch(/clampBoardHeight/)
    expect(boardRoll).toMatch(/setPointerCapture/)
  })
})
