import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

/**
 * Three things that were reported broken on a real machine, and the CSS or markup that
 * caused each. All three are asserted against the source rather than a rendered box: jsdom
 * does not compute layout, so a rendering test would pass whatever the stylesheet said.
 */
const root = resolve(__dirname, '../..')
const read = (p: string): string => readFileSync(resolve(root, p), 'utf8')
const strip = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//g, '')

const readerCss = strip(read('src/renderer/src/styles/reader.css'))
const playbackCss = strip(read('src/renderer/src/styles/playback.css'))
const inline = read('src/renderer/src/components/InlineReader.tsx')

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

describe('text in the reading column', () => {
  it('does not collapse the line box of a Word page', () => {
    // line-height: 0 on the page box collapsed every line of a paragraph onto the one
    // before it. It was there to remove the gap below an inline child, which is now handled
    // by the child being a block.
    const body = ruleBody(readerCss, '.sc-page-inner')
    expect(body).not.toMatch(/line-height:\s*0\s*[;}]/)
  })

  it('gives the Word page its own line height rather than inheriting one', () => {
    // Belt and braces: even if an ancestor collapses its line box again, the document body
    // states the leading it wants.
    const body = ruleBody(playbackCss, '.docx-page-body')
    expect(body).toMatch(/line-height:\s*1\.55\s*;/)
  })
})

describe('the floating ball', () => {
  it('is never translated off the screen', () => {
    // It used to tuck 54px past the edge, leaving a 14px nub. A nub of a translucent circle
    // does not read as a control, so the tools behind it were effectively gone.
    expect(readerCss).not.toMatch(/--fab-tuck/)
    expect(readerCss).not.toMatch(/translateX\(var\(--fab-tuck/)
  })

  it('stays at full size and near-full opacity at rest', () => {
    // Three reductions stacked — off-screen tuck, scale 0.52, opacity 0.55 — and none of
    // them alone was obviously the culprit.
    const body = ruleBody(readerCss, ".fab-root[data-expanded='false'] .fab-ball")
    expect(body).toMatch(/transform:\s*scale\(1\)\s*;/)
    expect(body).not.toMatch(/scale\(0\.52\)/)
    const opacity = /opacity:\s*([\d.]+)\s*;/.exec(body)
    expect(opacity).not.toBeNull()
    expect(Number(opacity![1])).toBeGreaterThanOrEqual(0.9)
  })
})

describe('the whiteboard in the reader', () => {
  it('is wired to real state rather than a constant', () => {
    // boardOpen={false} and onToggleBoard={() => undefined} made the button dead: it was
    // drawn, and clicking it did nothing at all.
    expect(inline).not.toMatch(/boardOpen=\{false\}/)
    expect(inline).not.toMatch(/onToggleBoard=\{\(\)\s*=>\s*undefined\}/)
    expect(inline).toMatch(/boardOpen=\{boardOpen\}/)
  })

  it('renders the board it toggles', () => {
    expect(inline).toMatch(/import\s+\{\s*Whiteboard\s*\}/)
    expect(inline).toMatch(/<Whiteboard/)
  })
})
