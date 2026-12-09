import { describe, expect, it } from 'vitest'
import { readCode, readSource } from '../helpers/source'

/**
 * The slide surface must not out-guess the deck.
 *
 * Every slide used to be forced to Microsoft YaHei at 1.25 leading. That beat the
 * presentation's own default text style, so a deck authored in 宋体 / Times New Roman
 * wrapped at different words than PowerPoint or WPS. The fix is general — the authored
 * values win for every deck — and this keeps it that way rather than regressing to a
 * per-page tweak.
 */
describe('pptx slide typography', () => {
  it('leaves font family, leading and colour to the presentation', () => {
    const css = readCode('src/renderer/src/styles/pptx.css')
    const block = css.slice(css.indexOf('.pptx-slide {'), css.indexOf('}', css.indexOf('.pptx-slide {')))
    expect(block).not.toMatch(/font-family:/)
    expect(block).not.toMatch(/line-height:/)
    // Colour keeps a dark fallback on purpose: the slide is white in every theme, so
    // inheriting the reader's light text would make unsized runs invisible.
    expect(block).toMatch(/color:\s*#1f2937/)
  })
})

describe('the show menu element switches', () => {
  const playback = readSource('src/renderer/src/pages/Playback.tsx')

  it('offers resize/rotate only once moving is allowed', () => {
    // Eight grips on a shape you cannot drag is a control that does nothing.
    expect(playback).toMatch(/\{moveAllowed \? \(\s*<button[\s\S]{0,220}stage-menu-transform/)
  })

  it('clears the resize override when moving is turned off', () => {
    expect(playback).toMatch(/if \(allowed\) setTransformAllowed\(false\)/)
  })

  it('keeps both menu items as this-show overrides, not saved defaults', () => {
    // Neither writes settings: the defaults live in 设置.
    expect(playback).not.toMatch(/patch\(\{ allowElementMove/)
    expect(playback).not.toMatch(/patch\(\{ allowElementTransform/)
  })
})
