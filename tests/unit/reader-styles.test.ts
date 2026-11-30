import { describe, expect, it } from 'vitest'
import { readFileSync, existsSync } from 'node:fs'
import { resolve } from 'node:path'

/**
 * The reading workspace must bring its own styles.
 *
 * This is a regression test for a shipped bug: the single-column rules lived in
 * playback.css, which only the lazily loaded Playback page imports. Preview renders the same
 * column for documents, so on a cold start none of those rules existed — .sc-scroller had no
 * overflow and no height, and the document could not be scrolled at all. It started working
 * only after the reader had entered a slide show once and the stylesheet arrived with it.
 *
 * jsdom does not compute layout, so this asserts on the stylesheet and the import graph
 * rather than on a rendered box. That is weaker than a browser check, and the honest
 * statement of what it does cover is: the rules exist, they say overflow: auto, and the
 * module that renders the column imports them.
 */
const root = resolve(__dirname, '../..')
const read = (p: string): string => readFileSync(resolve(root, p), 'utf8')
const strip = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//g, '')

const readerCss = strip(read('src/renderer/src/styles/reader.css'))
const playbackCss = strip(read('src/renderer/src/styles/playback.css'))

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

describe('the reading workspace styles', () => {
  it('exists as its own stylesheet', () => {
    expect(existsSync(resolve(root, 'src/renderer/src/styles/reader.css'))).toBe(true)
  })

  it('gives the column a scroller that actually scrolls', () => {
    // Without these two declarations the column has no height to scroll inside and the
    // document is frozen — the exact bug this file exists to prevent.
    const body = ruleBody(readerCss, '.sc-scroller')
    expect(body).toMatch(/(?:^|[;\s])overflow:\s*auto\s*;/)
    expect(body).toMatch(/(?:^|[;\s])position:\s*absolute\s*;/)
  })

  it('keeps the column and its floating ball together with the column', () => {
    // The ball and the ink layer are drawn over the column; if only half of them arrive the
    // reader gets a working scroll area with no tools.
    expect(readerCss).toMatch(/(?:^|\n)\.single-column\s*\{/)
    expect(readerCss).toMatch(/(?:^|\n)\.fab-root\s*\{/)
    expect(readerCss).toMatch(/(?:^|\n)\.ink-layer\s*\{/)
  })

  it('leaves nothing the reader needs behind in playback.css', () => {
    // A rule left here is a rule that is missing on a cold start.
    for (const selector of ['.sc-scroller', '.sc-track', '.sc-page', '.fab-root', '.ink-layer']) {
      expect(playbackCss).not.toMatch(new RegExp('(?:^|\\n)' + selector.replace(/\./g, '\\.') + '\\s*\\{'))
    }
  })

  it('is imported by the module that renders the column', () => {
    // The rules existing is not enough: a stylesheet nothing imports is dead weight, which
    // is precisely how the bug survived review.
    const inline = read('src/renderer/src/components/InlineReader.tsx')
    expect(inline).toMatch(/import\s+'\.\.\/styles\/reader\.css'/)
  })

  it('is imported by playback too, which draws the same column', () => {
    const playback = read('src/renderer/src/pages/Playback.tsx')
    expect(playback).toMatch(/import\s+'\.\.\/styles\/reader\.css'/)
  })
})
