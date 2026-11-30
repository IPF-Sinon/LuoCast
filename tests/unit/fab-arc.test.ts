import { describe, expect, it } from 'vitest'
import { arcPositions } from '../../src/renderer/src/lib/fab-arc'

/** The button diameter the arc has to keep clear of. */
const BUTTON = 38

/** Distance between the ball's centre and each button's centre, as the component uses it. */
const RADIUS = 90

/** Plenty of room in both directions: a full half circle. */
const ROOMY = { roomUp: 4000, roomDown: 4000 }

describe('arcPositions', () => {
  it('keeps the buttons of a right-edge ball to its left', () => {
    const points = arcPositions({ count: 7, side: 'right', radius: RADIUS, ...ROOMY })
    // A ball on the right edge must grow its fan into the window. Any button with a positive
    // x sits to the right of the ball, which is where the window edge is.
    expect(points.every((point) => point.x <= 0.001)).toBe(true)
  })

  it('keeps the buttons of a left-edge ball to its right', () => {
    const points = arcPositions({ count: 7, side: 'left', radius: RADIUS, ...ROOMY })
    expect(points.every((point) => point.x >= -0.001)).toBe(true)
  })

  it('reaches both ends of the half circle when there is room', () => {
    for (const side of ['left', 'right'] as const) {
      const points = arcPositions({ count: 7, side, radius: RADIUS, ...ROOMY })
      const ys = points.map((point) => point.y)
      // One end above the ball, one below: a half circle, not a quarter.
      expect(Math.min(...ys)).toBeCloseTo(-RADIUS, 0)
      expect(Math.max(...ys)).toBeCloseTo(RADIUS, 0)
    }
  })

  it('never places a button outside the room it was given', () => {
    // The window heights that break a naive arc: the ball near the top, near the bottom, and
    // squeezed between both edges on a short panel.
    const rooms = [
      { roomUp: 60, roomDown: 900 },
      { roomUp: 900, roomDown: 60 },
      { roomUp: 40, roomDown: 40 }
    ]
    for (const side of ['left', 'right'] as const) {
      for (const room of rooms) {
        const points = arcPositions({ count: 7, side, radius: RADIUS, ...room })
        for (const point of points) {
          expect(point.y).toBeGreaterThanOrEqual(-room.roomUp - 0.001)
          expect(point.y).toBeLessThanOrEqual(room.roomDown + 0.001)
        }
      }
    }
  })

  it('spaces seven buttons far enough apart that they do not overlap', () => {
    // The whole reason the radius is 90 rather than 74: at 74 the chord between neighbours
    // is 38.3px against a 38px button, which is touching before the arc shortens at all.
    for (const side of ['left', 'right'] as const) {
      const points = arcPositions({ count: 7, side, radius: RADIUS, ...ROOMY })
      for (let i = 1; i < points.length; i += 1) {
        const chord = Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y)
        expect(chord).toBeGreaterThan(BUTTON)
      }
    }
  })

  it('centres a single button rather than pinning it to one end', () => {
    const points = arcPositions({ count: 1, side: 'right', radius: RADIUS, ...ROOMY })
    expect(points).toHaveLength(1)
    expect(points[0].y).toBeCloseTo(0, 6)
  })

  it('returns nothing for an empty fan', () => {
    expect(arcPositions({ count: 0, side: 'left', radius: RADIUS, ...ROOMY })).toEqual([])
  })

  it('collapses to the centre rather than dividing by zero on a zero radius', () => {
    const points = arcPositions({ count: 3, side: 'left', radius: 0, ...ROOMY })
    expect(points).toEqual([
      { x: 0, y: 0 },
      { x: 0, y: 0 },
      { x: 0, y: 0 }
    ])
  })
})
