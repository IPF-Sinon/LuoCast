import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

/**
 * A text box is sized to its text, not to the text plus its outer margins.
 *
 * PowerPoint drops the space before the first paragraph and the space after the last one.
 * Applying both made a four-question block about 1.5 lines taller than the box it was drawn
 * for, which pushed the later questions down and left the fixed-position answer marks
 * floating above the brackets they belong in.
 *
 * Asserted against the component source rather than a rendered node because jsdom does not
 * compute layout: it reports every element as 0x0, so a rendering test would pass whatever
 * the margins said. Comments are stripped first — the explanatory comment beside this fix
 * mentions marginTop, and a test that reads its own prose passes with the fix deleted.
 */
const source = readFileSync(
  resolve(__dirname, '../../src/renderer/src/components/PptxElement.tsx'),
  'utf8'
)
const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')

describe('paragraph box model', () => {
  it('gives the first paragraph no space above', () => {
    expect(code).toMatch(/marginTop:\s*first\s*\?\s*undefined\s*:/)
  })

  it('gives the last paragraph no space below', () => {
    expect(code).toMatch(/marginBottom:\s*last\s*\?\s*undefined\s*:/)
  })

  it('is told which paragraph is first and which is last', () => {
    // Without these the component cannot apply the rule, however right the rule is.
    expect(code).toMatch(/first=\{index === 0\}/)
    expect(code).toMatch(/last=\{index === body\.paragraphs\.length - 1\}/)
  })

  it('declares both flags on the paragraph props', () => {
    expect(code).toMatch(/first:\s*boolean/)
    expect(code).toMatch(/last:\s*boolean/)
  })
})

describe('default line height', () => {
  const text = readFileSync(resolve(__dirname, '../../src/renderer/src/lib/pptx/text.ts'), 'utf8')
  const textCode = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')

  it('states one rather than leaving it to the browser', () => {
    // The browser's 'normal' varies with the font's own metrics, so multi-paragraph boxes
    // drifted a little taller than the box they were drawn in.
    expect(textCode).toMatch(/style\?\.lineHeight \?\? DEFAULT_LINE_HEIGHT/)
  })

  it('uses a value near PowerPoint single spacing', () => {
    const match = /const DEFAULT_LINE_HEIGHT = ([\d.]+)/.exec(textCode)
    expect(match).not.toBeNull()
    const value = Number(match![1])
    expect(value).toBeGreaterThan(1.1)
    expect(value).toBeLessThan(1.25)
  })
})
