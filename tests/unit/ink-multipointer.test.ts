import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PointerStrokes } from '../../src/renderer/src/lib/palm'
import type { InkStroke } from '../../src/shared/types'

/**
 * Multi-touch annotation: two fingers, one palm, and the eraser's real size.
 *
 * The zigzag bug was a single current-stroke slot shared by every pointer: two fingers
 * alternated writes into one points array, so the drawn line jumped between them. The
 * tracker is keyed by pointerId, and these tests are written against that key.
 */

function stroke(width = 4): InkStroke {
  return { tool: 'pen', color: '#000', width, points: [0, 0] }
}

describe('1. each pointer keeps its own stroke', () => {
  it('does not let two fingers share one points array', () => {
    // This is the bug in one assertion: interleaved moves used to land in one stroke,
    // producing a line that ran back and forth between the two fingers.
    const live = new PointerStrokes()
    live.begin(1, stroke())
    live.begin(2, stroke())

    live.get(1)!.points.push(0.1, 0.1)
    live.get(2)!.points.push(0.9, 0.9)
    live.get(1)!.points.push(0.2, 0.2)
    live.get(2)!.points.push(0.8, 0.8)

    expect(live.get(1)!.points).toEqual([0, 0, 0.1, 0.1, 0.2, 0.2])
    expect(live.get(2)!.points).toEqual([0, 0, 0.9, 0.9, 0.8, 0.8])
    expect(live.size).toBe(2)
  })

  it('commits only the pointer that lifted', () => {
    const live = new PointerStrokes()
    live.begin(1, stroke())
    live.begin(2, stroke())

    const lifted = live.end(1)
    expect(lifted).toBeDefined()
    // The other finger is still drawing.
    expect(live.get(2)).toBeDefined()
    expect(live.size).toBe(1)
  })

  it('returns nothing for a pointer that never drew', () => {
    // A pointer that only hovered must not commit an empty stroke.
    const live = new PointerStrokes()
    expect(live.end(99)).toBeUndefined()
  })
})

describe('1b. the palm takes priority over the other fingers', () => {
  it('drops every other stroke when a palm claims the surface', () => {
    // Those points were drawn at the pen's width by a finger the reader did not mean to
    // use; committing them leaves stray marks under the palm's erasing.
    const live = new PointerStrokes()
    live.begin(1, stroke())
    live.begin(2, stroke())
    live.begin(3, stroke())

    const dropped = live.claimPalm(3)
    expect(dropped.sort()).toEqual([1, 2])
    // Only the other fingers are gone. The palm keeps its own stroke — it is the one
    // doing the erasing, so dropping it too would leave the hand doing nothing.
    expect(live.size).toBe(1)
    expect(live.get(3)).toBeDefined()
    expect(live.palmActive).toBe(true)
  })

  it('ignores other pointers while the palm is down', () => {
    // The fingertips of the same resting hand must not draw.
    const live = new PointerStrokes()
    live.begin(7, stroke())
    live.claimPalm(7)

    expect(live.accepts(7)).toBe(true)
    expect(live.accepts(8)).toBe(false)
    expect(live.accepts(9)).toBe(false)
  })

  it('accepts everyone again once the palm lifts', () => {
    const live = new PointerStrokes()
    live.begin(7, stroke())
    live.claimPalm(7)
    live.end(7)

    expect(live.palmActive).toBe(false)
    expect(live.accepts(8)).toBe(true)
  })

  it('keeps the palm lock when a mis-started stroke is dropped', () => {
    // The late-palm path discards the pen stroke it had already started. Using end() there
    // released the claim, so the same hand's other contacts immediately started drawing.
    const live = new PointerStrokes()
    live.begin(4, stroke())
    live.claimPalm(4)
    live.drop(4)

    expect(live.get(4)).toBeUndefined()
    expect(live.palmActive).toBe(true)
    expect(live.accepts(5)).toBe(false)
  })

  it('locks out a second finger that arrives while the palm is erasing', () => {
    const live = new PointerStrokes()
    live.begin(1, stroke())
    live.claimPalm(1)
    expect(live.accepts(2)).toBe(false)
  })
})

describe('1c. frame counting is per pointer', () => {
  it('counts each pointer separately, so one finger cannot age another out', () => {
    // A shared counter meant a second finger starting mid-stroke inherited the first's
    // frame count and lost its own late-palm window.
    const live = new PointerStrokes()
    live.begin(1, stroke())
    live.begin(2, stroke())

    live.countFrame(1)
    live.countFrame(1)
    live.countFrame(1)

    expect(live.framesOf(1)).toBe(3)
    expect(live.framesOf(2)).toBe(0)
  })

  it('starts counting from zero for a fresh pointer', () => {
    const live = new PointerStrokes()
    live.begin(5, stroke())
    expect(live.framesOf(5)).toBe(0)
  })
})

describe('2 and 3 are wiring rules, asserted against the components', () => {
  /**
   * jsdom has no canvas implementation, so the eraser width and the palm growth cannot be
   * observed by rendering. They are asserted against the source with comments stripped, so
   * the test cannot pass on its own prose.
   */
  const root = resolve(__dirname, '../..')
  const read = (p: string): string =>
    readFileSync(resolve(root, p), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/.*$/gm, '')

  const files = [
    ['InkLayer', 'src/renderer/src/components/InkLayer.tsx'],
    ['Whiteboard', 'src/renderer/src/components/Whiteboard.tsx']
  ]

  for (const [name, path] of files) {
    describe(name, () => {
      const code = read(path)

      it('sizes an ordinary eraser stroke from the eraser setting, not the pen', () => {
        // The ring showed one size and the eraser removed another. Both components now
        // take the eraser width from eraserSize; only the default differs in shape, since
        // Whiteboard destructures it with a default and InkLayer coalesces at the use site.
        expect(code).toMatch(/tool === 'eraser' \? [^:]*eraserSize/)
        expect(code).toMatch(/eraserSize/)
      })

      it('never narrows a palm stroke as the hand rolls off', () => {
        // Assigning the width directly saved a smaller value on the last frame, so a
        // repaint brought the erased edges back.
        expect(code).toMatch(/width = Math\.max\(\w+\.width, width\)/)
      })

      it('keys the strokes by pointer id', () => {
        expect(code).toMatch(/new PointerStrokes\(\)/)
        expect(code).not.toMatch(/drawingRef/)
      })

      it('checks the palm lock before acting on a pointer', () => {
        expect(code).toMatch(/accepts\(pointerId\)/)
      })

      it('passes the pointer id to the tracker rather than ignoring it', () => {
        // The original bug: pointerId was used exactly once, for setPointerCapture.
        expect(code).toMatch(/begin\(pointerId/)
        expect(code).toMatch(/end\(pointerId\)/)
      })
    })
  }
})
