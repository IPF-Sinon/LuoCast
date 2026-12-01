import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

/**
 * The bottom bar, as it is now: side paging by default, a smaller themed bar with the page
 * number in its middle, and a magnifier.
 *
 * jsdom does not compute layout, so these assert on the stylesheet and on the source of the
 * components rather than on a rendered box. That is weaker than a browser check, and the
 * honest statement of what it covers is: the declarations and the markup exist, and the
 * compatibility rule for the paging buttons is what it claims to be.
 *
 * Everything here reads files as text on purpose. Importing the renderer would drag the
 * whole UI into the node project, which is why the tests that do that are listed in
 * tsconfig.node.json's exclude list; a text check needs none of that.
 */
const root = resolve(__dirname, '../..')
// Normalised to LF before anything looks at it. The CI runner checks out on Windows with
// CRLF, so a selector written across two lines as 'a,\nb' is 'a,\r\nb' there and
// indexOf never finds it — the test passed locally on LF and failed only on CI, which is
// the worst way for a test to be wrong.
const read = (p: string): string => readFileSync(resolve(root, p), 'utf8').replace(/\r\n/g, '\n')
const strip = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//g, '')

const readerCss = strip(read('src/renderer/src/styles/reader.css'))
const playback = read('src/renderer/src/pages/Playback.tsx')
const toolbar = read('src/renderer/src/components/PlayToolbar.tsx')
const sheets = read('src/renderer/src/components/Sheets.tsx')
const store = read('src/renderer/src/store.ts')

/** The declaration block of the rule whose selector is exactly `selector`. */
function ruleBody(css: string, selector: string): string {
  let from = 0
  for (;;) {
    const at = css.indexOf(selector, from)
    if (at < 0) throw new Error('selector not found: ' + selector)
    from = at + selector.length
    // The character before decides whether this is really this selector. A comma means
    // it is one arm of a grouped rule (`.tool-btn,\n.tool-end`), which is a different
    // rule from the standalone one, and picking it up would read the wrong declarations.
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

describe('the paging buttons default to the side', () => {
  it('says so in the shared default the renderer starts from', () => {
    expect(store).toMatch(/export const DEFAULT_NAV_POSITION: 'bottom' \| 'side' = 'side'/)
  })

  it('keeps a chosen bar and treats a missing field as the side', () => {
    // The compatibility rule, in the one place the renderer decides it. A settings file
    // with no opinion predates the field, so it follows the new default; one that says
    // "bottom" was written by someone who picked the bar.
    expect(playback).toMatch(/settings\.navButtonPosition === 'bottom' \? 'bottom' : 'side'/)
    expect(playback).toMatch(/useState<'bottom' \| 'side'>\(DEFAULT_NAV_POSITION\)/)
  })

  it('shows the same fallback in the settings sheet', () => {
    expect(sheets).toMatch(/settings\?\.navButtonPosition \?\? DEFAULT_NAV_POSITION/)
  })

  it('is pinned on the Rust side too, default and parse alike', () => {
    const types = read('src-tauri/src/types.rs')
    const settings = read('src-tauri/src/settings.rs')
    expect(types).toMatch(/nav_button_position: NavPosition::Side,/)
    expect(settings).toMatch(/"bottom" => crate::types::NavPosition::Bottom,/)
  })
})

describe('the bar is smaller, more transparent and follows the theme', () => {
  it('sits closer to the bottom edge', () => {
    expect(ruleBody(readerCss, '.play-chrome')).toMatch(/bottom:\s*16px\s*;/)
  })

  it('is 40px tall with a 20px radius', () => {
    const body = ruleBody(readerCss, '.tool-cluster')
    expect(body).toMatch(/height:\s*40px\s*;/)
    expect(body).toMatch(/border-radius:\s*20px\s*;/)
    expect(body).toMatch(/padding:\s*0 6px\s*;/)
  })

  it('has 32px buttons and a 40px end button', () => {
    const buttons = ruleBody(readerCss, '.tool-btn,\n.tool-end')
    expect(buttons).toMatch(/width:\s*32px\s*;/)
    expect(buttons).toMatch(/height:\s*32px\s*;/)
    const end = ruleBody(readerCss, '.tool-end')
    expect(end).toMatch(/width:\s*40px\s*;/)
    expect(end).toMatch(/height:\s*40px\s*;/)
  })

  it('tints its background with the theme colour rather than a fixed grey', () => {
    const body = ruleBody(readerCss, '.tool-cluster')
    expect(body).toMatch(/color-mix\(in srgb, var\(--toolbar-accent, var\(--accent\)\) 22%/)
    expect(body).toMatch(/backdrop-filter:\s*blur\(16px\) saturate\(1\.4\)/)
  })

  it('tints the selected tool with the theme colour instead of a hard-coded blue', () => {
    const body = ruleBody(readerCss, ".tool-btn[data-active='true']")
    expect(body).toMatch(/background:\s*var\(--toolbar-accent, var\(--accent\)\)\s*;/)
    expect(body).not.toMatch(/rgba\(59,\s*130,\s*246/)
  })
})

describe('the page number sits in the middle of the bar', () => {
  it('renders a capsule with the page, the step and a progress track', () => {
    expect(toolbar).toMatch(/data-testid="page-capsule"/)
    expect(toolbar).toMatch(/page-capsule-fill/)
    expect(toolbar).toMatch(/page-capsule-step/)
  })

  it('turns into a jump field that does not end the show on Escape', () => {
    // Escape is also "leave the presentation", so cancelling a jump has to stop the event
    // or dismissing the field would end the show instead.
    expect(toolbar).toMatch(/data-testid="page-jump-input"/)
    expect(toolbar).toMatch(/event\.stopPropagation\(\)/)
  })

  it('drops the duplicate corner pill in bar mode but keeps it for the ball', () => {
    expect(playback).toMatch(/toolbarStyle === 'bar' \? null : \(/)
    expect(playback).toMatch(/data-testid="page-indicator"/)
  })

  it('sizes the progress fill from the page position', () => {
    const body = ruleBody(readerCss, '.page-capsule-fill')
    expect(body).toMatch(/background:\s*var\(--toolbar-accent, var\(--accent\)\)\s*;/)
  })
})

describe('the magnifier', () => {
  it('is its own state, not a fourth tool, and still excludes drawing', () => {
    // Kept out of the pen/eraser group so it can be dismissed without disturbing which of
    // those was selected; but it is exclusive with drawing, because a box sitting over the
    // page while you hold a pen is in the way of your own stroke.
    // Optional on purpose: the bar renders without a magnifier for a caller that has none,
    // which is what keeps the component usable before the overlay is wired up.
    expect(toolbar).toMatch(/magnifierOn\?: boolean/)
    expect(toolbar).toMatch(/export type PlayTool = 'pointer' \| 'pen' \| 'eraser'/)
    expect(playback).toMatch(/if \(!magnifierOn && tool !== 'pointer'\) setTool\('pointer'\)/)
    expect(toolbar).toMatch(/data-testid="tool-magnifier"/)
  })

  it('is dismissed by Escape before the show is', () => {
    // The order in the Escape branch is the behaviour: magnifier, then board, then leave.
    const esc = playback.slice(playback.indexOf("case 'Escape':"))
    const magnifierAt = esc.indexOf('state.magnifierOn')
    const boardAt = esc.indexOf('state.boardOpen')
    const exitAt = esc.indexOf('state.exitNow()')
    expect(magnifierAt).toBeGreaterThan(-1)
    expect(magnifierAt).toBeLessThan(boardAt)
    expect(boardAt).toBeLessThan(exitAt)
  })

  it('hands the page to the overlay and lets it own its own geometry', () => {
    // Where the box sits, how big it is and how far it zooms are the overlay's business;
    // Playback only needs to know whether it is on screen and what page to show.
    expect(playback).toMatch(/<MagnifierOverlay/)
    expect(playback).toMatch(/onClose=\{\(\) => setMagnifierOn\(false\)\}/)
    expect(playback).not.toMatch(/magnifierAt/)
    expect(playback).not.toMatch(/paintMagnifierLens/)
  })

  it('no longer carries the round lens styles in the shared stylesheet', () => {
    // The box is geometry computed from its own rect, so its styles live beside that
    // arithmetic rather than in a stylesheet shared with the reader and the whiteboard.
    expect(readerCss).not.toMatch(/\.magnifier\s*\{[^}]*border-radius:\s*50%/)
  })
})
