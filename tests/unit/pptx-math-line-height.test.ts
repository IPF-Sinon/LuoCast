import { describe, expect, it } from 'vitest'
import {
  POWERPOINT_SINGLE_LINE_HEIGHT,
  mathLineTarget
} from '../../src/renderer/src/lib/pptx/math-line-target'

describe('PowerPoint line height for a line carrying a formula', () => {
  it('keeps the single-line factor in step with the renderer patch', () => {
    expect(POWERPOINT_SINGLE_LINE_HEIGHT).toBe(1.2)
  })

  it('multiplies a percentage line spacing by the formula ink height', () => {
    // mut page 6: 28pt text, the paragraph states 150% (the library writes the unitless
    // 1.8), and the fraction's ink is 64.6px. PowerPoint draws that line at 1.5 x 64.6,
    // not at the 1.8 x 37.33 = 67.2px Chromium keeps for every line.
    const target = mathLineTarget(64.6, 67.2, 37.3333, '1.8')
    expect(target.changed).toBe(true)
    expect(target.target).toBeCloseTo(96.9, 1)
    expect(target.shift).toBeCloseTo(14.85, 2)
  })

  it('leaves an ordinary line alone', () => {
    const target = mathLineTarget(20, 67.2, 37.3333, '1.8')
    expect(target.changed).toBe(false)
    expect(target.target).toBe(67.2)
    expect(target.shift).toBe(0)
  })

  it('treats point spacing as absolute, so the line only grows to the formula', () => {
    // <a:spcPts> is not a percentage of the content: a 36pt line holding a 64.6px
    // formula is 64.6px tall, not 1.5 x 64.6.
    const target = mathLineTarget(64.6, 48, 37.3333, '36pt')
    expect(target.changed).toBe(true)
    expect(target.target).toBeCloseTo(64.6, 1)
    expect(target.shift).toBeCloseTo(8.3, 1)
  })

  it('reads a percentage written with a percent sign the same way', () => {
    const target = mathLineTarget(64.6, 67.2, 37.3333, '180%')
    expect(target.changed).toBe(true)
    expect(target.target).toBeCloseTo(96.9, 1)
  })

  it('ignores a missing measurement instead of shrinking a line', () => {
    expect(mathLineTarget(0, 67.2, 37.3333, '1.8').changed).toBe(false)
    expect(mathLineTarget(64.6, 0, 37.3333, '1.8').changed).toBe(false)
    expect(mathLineTarget(64.6, 67.2, 0, '1.8').changed).toBe(false)
  })
})
