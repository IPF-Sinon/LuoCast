import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const playback = readFileSync('src/renderer/src/pages/Playback.tsx', 'utf8')
const inline = readFileSync('src/renderer/src/components/InlineReader.tsx', 'utf8')

describe('clearing is refused while the ink is hidden', () => {
  it('guards the show\'s clear', () => {
    // Clearing deletes the whole page of strokes, including the hidden ones. Doing that
    // while they are invisible deletes work the presenter cannot see.
    const start = playback.indexOf('const clearInk = useCallback')
    const body = playback.slice(start, playback.indexOf('}, [', start))
    expect(body).toContain("decorations?.ink === false")
    const guard = body.indexOf("decorations?.ink === false")
    const clears = body.indexOf('persistInk(')
    expect(guard).toBeGreaterThan(-1)
    expect(clears).toBeGreaterThan(guard)
  })

  it('guards the reader\'s clear', () => {
    const start = inline.indexOf('onClear={() => {')
    const body = inline.slice(start, inline.indexOf('onToggleBoard=', start))
    expect(body).toContain('decorations.ink === false')
    expect(body.indexOf('decorations.ink === false')).toBeLessThan(body.indexOf('writeInk('))
  })

  it('says why, instead of failing silently', () => {
    expect(playback).toContain('批注已隐藏')
    expect(inline).toContain('批注已隐藏')
  })
})
