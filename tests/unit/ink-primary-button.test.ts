import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const ink = readFileSync('src/renderer/src/components/InkLayer.tsx', 'utf8')

describe('the ink layer only draws with the primary button', () => {
  it('ignores a right press before it starts a stroke', () => {
    // A right press opens the context menu; recording it left a dot under the menu, which
    // the decorations switches then treated as real annotation.
    const start = ink.indexOf('const onDown = ')
    const body = ink.slice(start, ink.indexOf('const onMove = ', start))
    const guard = body.indexOf('event.button !== 0')
    const begins = body.indexOf('strokes.current.begin(')
    expect(guard).toBeGreaterThan(-1)
    expect(begins).toBeGreaterThan(guard)
  })
})
