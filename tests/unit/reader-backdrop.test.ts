import { describe, expect, it } from 'vitest'
import { readerBackdrop } from '../../src/renderer/src/App'

/**
 * The reading backdrop.
 *
 * The one behaviour worth pinning is that follow-theme returns an empty string rather than a
 * colour. The stylesheet mixes the backdrop from --accent-base, so it has to stay a live
 * expression; writing a resolved hex here would freeze it at whatever the accent happened to
 * be when the app started, and changing the accent would then leave the page behind.
 */
describe('readerBackdrop', () => {
  it('leaves follow-theme to the stylesheet', () => {
    expect(readerBackdrop('follow-theme', '')).toBe('')
    // Even when a custom colour is also stored, follow-theme wins.
    expect(readerBackdrop('follow-theme', '#123456')).toBe('')
  })

  it('resolves the three named choices', () => {
    expect(readerBackdrop('grey', '')).toBe('#eef0f4')
    expect(readerBackdrop('white', '')).toBe('#ffffff')
    expect(readerBackdrop('night', '')).toBe('#1b1f26')
  })

  it('uses the custom colour when asked for one', () => {
    expect(readerBackdrop('custom', '#2b2b2b')).toBe('#2b2b2b')
    expect(readerBackdrop('custom', '  #2b2b2b  ')).toBe('#2b2b2b')
  })

  it('falls back to follow-theme for a value it does not know', () => {
    // A settings file written by a newer build must not leave the page with no backdrop.
    expect(readerBackdrop('chartreuse', '')).toBe('')
  })
})
