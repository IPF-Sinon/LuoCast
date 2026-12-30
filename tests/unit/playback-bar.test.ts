import { describe, expect, it } from 'vitest'
import { readCode, readSource } from '../helpers/source'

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
// Normalised to LF before anything looks at it. The CI runner checks out on Windows with
// CRLF, so a selector written across two lines as 'a,\nb' is 'a,\r\nb' there and
// indexOf never finds it — the test passed locally on LF and failed only on CI, which is
// the worst way for a test to be wrong.

const readerCss = readCode('src/renderer/src/styles/reader.css')
const playbackCss = readCode('src/renderer/src/styles/playback.css')
const playback = readSource('src/renderer/src/pages/Playback.tsx')
const toolbar = readSource('src/renderer/src/components/PlayToolbar.tsx')
const sheets = readSource('src/renderer/src/components/Sheets.tsx')
const store = readSource('src/renderer/src/store.ts')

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

  it('lets a file type override the playback rows, defaulting to the app-wide value', () => {
    // 每种文件类型单独绑定放映设置：per-category values win where present, and the
    // app-wide row is the fallback for a binding that never chose anything.
    expect(playback).toMatch(/resolved\.navPosition \?\? \(settings\.navButtonPosition === 'bottom' \? 'bottom' : 'side'\)/)
    expect(playback).toMatch(/resolved\.toolbarAutoHide \?\? settings\.toolbarAutoHide \?\? DEFAULT_TOOLBAR_AUTO_HIDE/)
    expect(playback).toMatch(/resolved\.sideNavAutoHide \?\? settings\.sideNavAutoHide \?\? DEFAULT_SIDE_NAV_AUTO_HIDE/)
    expect(playback).toMatch(/resolved\.keepToolbarInInkMode \?\? settings\.keepToolbarInInkMode !== false/)
  })

  it('matches the per-category override in the Rust settings parser', () => {
    const settings = readSource('src-tauri/src/settings.rs')
    const types = readSource('src-tauri/src/types.rs')
    expect(settings).toMatch(/entry\.get\("navPosition"\)/)
    expect(settings).toMatch(/slot\.toolbar_auto_hide = Some\(parse_auto_hide/)
    expect(types).toMatch(/pub nav_position: Option<NavPosition>,/)
  })

  it('is pinned on the Rust side too, default and parse alike', () => {
    const types = readSource('src-tauri/src/types.rs')
    const settings = readSource('src-tauri/src/settings.rs')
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

  it('has 32px buttons, and the end button is one of them', () => {
    const buttons = ruleBody(readerCss, '.tool-btn,\n.tool-end')
    expect(buttons).toMatch(/width:\s*32px\s*;/)
    expect(buttons).toMatch(/height:\s*32px\s*;/)
    // The end button used to be a 40px red disc floating beside the bar. It is a button
    // inside the bar now, so it carries the bar's own metrics and only its glyph turns
    // red on hover — there is no standalone .tool-end surface rule left.
    const end = ruleBody(readerCss, '.tool-btn.tool-end:hover:not(:disabled)')
    expect(end).toMatch(/color:\s*#fca5a5/)
    expect(end).not.toMatch(/rgba\(220,\s*38,\s*38/)
  })

  it('takes its background from the pre-blended chrome colour', () => {
    // Blended in App.tsx so the alpha is exactly the opacity setting; a color-mix here
    // would harden it again.
    const body = ruleBody(readerCss, '.tool-cluster')
    expect(body).toMatch(/background:\s*var\(--toolbar-bg/)
  })

  it('is a plain translucent surface, with no backdrop filter on it', () => {
    // The frosted version re-mixed whatever was behind the bar, so the same 40% setting
    // came out denser over a photo than over a white slide. Every transparent control now
    // uses the same recipe: pre-blended colour, themed hairline, shadow.
    const body = ruleBody(readerCss, '.tool-cluster')
    expect(body).not.toMatch(/backdrop-filter/)
    expect(body).not.toMatch(/saturate/)
  })

  it('says "selected" with the theme colour, not a solid accent disc', () => {
    // A filled pill was the one control the opacity setting could not reach, sitting next
    // to buttons that followed their own background alpha.
    const body = ruleBody(readerCss, ".tool-btn[data-active='true']")
    expect(body).toMatch(/background:\s*var\(--toolbar-bg-strong/)
    expect(body).toMatch(/box-shadow:\s*inset 0 0 0 1px var\(--toolbar-accent-border/)
    expect(body).not.toMatch(/background:\s*var\(--toolbar-accent\)\s*;/)
    expect(body).not.toMatch(/rgba\(59,\s*130,\s*246/)
  })

  it('does not raise a surface alpha on hover', () => {
    // Hover is a tint change at the same alpha. Raising it made a 40% bar look 48% under
    // the pointer, so the slider stopped meaning what it showed the moment the pointer
    // arrived.
    const app = readCode('src/renderer/src/App.tsx')
    expect(app).toMatch(/'--toolbar-bg-hover',\s*rgba\(mix\(accentRgb, dark, 0\.5\), alpha\)/)
    expect(app).not.toMatch(/alpha \+ 0\.08/)
    expect(app).not.toMatch(/sideAlpha \+ 0\.08/)
  })

  it('keeps one continuous bar, with nothing floating beside it', () => {
    expect(toolbar).toMatch(/className="tool-btn tool-end"/)
    expect(toolbar).not.toMatch(/className="tool-collapse"/)
  })

  it('shows the pull tab only while the bar is away, and a collapse button inside it', () => {
    // The tab is the way back for a touch screen, which has no edge to hover — but while
    // the bar is on screen it sat on the slide for no reason and duplicated the bar's own
    // control. Collapsing is a button in the bar now; expanding is the tab.
    expect(toolbar).toMatch(/\{visible \? null : \(/)
    expect(toolbar).toMatch(/className="chrome-grab"/)
    expect(toolbar).toMatch(/data-testid="chrome-grab"/)
    expect(toolbar).toMatch(/onToggleVisible/)
    expect(toolbar).toMatch(/data-testid="tool-collapse"/)
    expect(toolbar).toMatch(/<ChevronUp/)
    const body = ruleBody(playbackCss, '.chrome-grab')
    expect(body).toMatch(/position:\s*absolute\s*;/)
    expect(body).toMatch(/bottom:\s*0\s*;/)
    // Protrudes upward from the bottom edge rather than hanging below it.
    expect(body).toMatch(/border-radius:\s*9px 9px 0 0\s*;/)
    // A tap, not the start of a scroll.
    expect(body).toMatch(/touch-action:\s*manipulation\s*;/)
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

/**
 * The preview stage the bar sits under.
 *
 * This lives here because the two files that cover the preview's chrome are this one and
 * the side nav's: there is no preview suite, and the fit and the bar's pull tab are one
 * piece of work. jsdom computes no layout, so these read the source and the stylesheet.
 */
const previewSource = readSource('src/renderer/src/pages/Preview.tsx')
const previewCss = readCode('src/renderer/src/styles/preview.css')

describe('the preview stage: pinch, pan and fit', () => {
  it('tracks every pointer, so a pinch has a second finger to measure', () => {
    expect(previewSource).toMatch(/pointers\.current\.set\(event\.pointerId/)
    expect(previewSource).toMatch(/pointers\.current\.delete\(event\.pointerId\)/)
    expect(previewSource).toMatch(/Math\.hypot/)
  })

  it('captures only once a gesture is real, so a press is still a click', () => {
    // A captured pointer retargets the click that follows it. Capturing on every press
    // would take away the double click that starts the show.
    expect(previewSource).toMatch(/setPointerCapture/)
    expect(previewSource).toMatch(/travelled > 3/)
    expect(previewSource).toMatch(/onLostPointerCapture/)
    expect(previewSource).toMatch(/onPointerCancel/)
  })

  it('listens in the capture phase, so the slide cannot swallow the gesture', () => {
    // The page renders its own DOM; a listener on a shape inside it could take the
    // pointerdown before it reached the stage and the whole page would refuse to drag.
    expect(previewSource).toMatch(/onPointerDownCapture={onStagePointerDown}/)
    expect(previewSource).toMatch(/onPointerMoveCapture={onStagePointerMove}/)
    expect(previewSource).toMatch(/onPointerUpCapture={onStagePointerEnd}/)
    expect(previewSource).not.toMatch(/onPointerDown={onStagePointerDown}/)
  })

  it('starts a drag whenever the page can actually move', () => {
    // Asking "is zoom above 1" blocked a page that already overflows its stage, and gave
    // no way to tell why the drag did nothing. The pan limit answers the real question.
    expect(previewSource).toMatch(/const limit = stagePanLimit\(box, fit, stage\.zoom\)/)
    expect(previewSource).toMatch(/if \(limit\.x <= 0 && limit\.y <= 0\) return/)
  })

  it('bounds the drag by the fitted page, not by the stage box', () => {
    // A fitted page is smaller than the stage in one direction, so the stage's own size
    // let the reader drag it off-centre and stare at empty space.
    expect(previewSource).toMatch(/export function stagePanLimit/)
    expect(previewSource).toMatch(/fit\.width \* zoom - box\.width/)
    expect(previewSource).toMatch(/fit\.height \* zoom - box\.height/)
  })

  it('fits against the stage content box, so its padding is subtracted', () => {
    expect(previewSource).toMatch(/width: element\.clientWidth, height: element\.clientHeight/)
  })

  it('sizes the page from the holder box and centres it both ways', () => {
    const card = ruleBody(previewCss, '.slide-card')
    expect(card).toMatch(/width:\s*min\(100cqw, calc\(100cqh \* var\(--stage-ratio/)
    const holder = ruleBody(previewCss, '.stage-zoom-holder')
    // The container is what makes cqw/cqh mean the room actually available.
    expect(holder).toMatch(/container-type:\s*size/)
    expect(holder).toMatch(/place-items:\s*center/)
    // The second inset that made the fit measure 56px too much room.
    expect(holder).not.toMatch(/padding:\s*28px/)
  })

  it('gives the Word stage the same inset the fit uses', () => {
    const docx = ruleBody(previewCss, '.stage-wrap > .docx-stage')
    expect(docx).toMatch(/inset:\s*var\(--stage-inset/)
  })

  it('keeps the thumbnail column between 150 and 210px, with pages sized to it', () => {
    const rail = ruleBody(previewCss, '.rail')
    expect(rail).toMatch(/width:\s*clamp\(150px, 13vw, 210px\)/)
    const thumb = readSource('src/renderer/src/components/ThumbRail.tsx')
    // Measured from the rail, not assumed: the column is a clamp now.
    expect(thumb).toMatch(/rail\.clientWidth/)
    expect(thumb).toMatch(/width=\{thumbWidth\}/)
    // Each page its own height, so a mixed deck does not force every page into page one's
    // shape.
    expect(thumb).toMatch(/size=\{tab\.pageSizes\[i\] \?\? firstSize\}/)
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
