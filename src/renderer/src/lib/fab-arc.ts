/**
 * Where the floating ball's buttons sit when it is expanded.
 *
 * Kept as a pure function in its own module, away from the component, because the geometry
 * is the part that can be wrong in ways nobody notices until a teacher on a 1366x768 panel
 * finds the pen button off the edge of the screen. Here it can be tested without a browser.
 */

/** One button's centre, in CSS pixels from the ball's centre. Positive y is down. */
export interface ArcPoint {
  x: number
  y: number
}

export interface ArcOptions {
  /** How many buttons to place. */
  count: number
  /** Which side of the window the ball is snapped to. */
  side: 'left' | 'right'
  /** Distance from the ball's centre to each button's centre. */
  radius: number
  /** Clear space from the ball's centre to the top edge of the window, in px. */
  roomUp: number
  /** Clear space from the ball's centre to the bottom edge of the window, in px. */
  roomDown: number
}

/**
 * Place `count` buttons on a half circle on the side of the ball that faces the window.
 *
 * The arc opens away from the edge the ball is snapped to: a ball on the right edge grows its
 * buttons to the left. Both halves are expressed as absolute angles measured from +x with y
 * pointing down, so a right-edge ball uses 90deg..270deg and a left-edge one uses -90deg..90deg.
 *
 * The span is then trimmed by however much vertical room exists, so a ball dragged near the
 * top or the bottom grows a shorter arc instead of pushing buttons off the screen. Buttons are
 * spread edge to edge across what is left rather than with a gap at each end: with seven of
 * them, a margin at each end is the difference between 30 degrees of pitch and 22.5, and at
 * 22.5 they overlap.
 */
export function arcPositions(options: ArcOptions): ArcPoint[] {
  const { count, side, radius, roomUp, roomDown } = options
  if (count <= 0) return []
  if (radius <= 0) return Array.from({ length: count }, () => ({ x: 0, y: 0 }))

  // How far up and down the arc may reach. asin of a ratio above 1 is undefined, so a ball
  // with more room than the radius needs is capped at a quarter turn, which is the most a
  // half circle can use anyway.
  const downRatio = Math.max(0, Math.min(1, roomDown / radius))
  const upRatio = Math.max(0, Math.min(1, roomUp / radius))
  const downAngle = Math.asin(downRatio)
  const upAngle = Math.asin(upRatio)

  // Right edge: the arc faces left, centred on 180deg. Left edge: faces right, centred on 0.
  //
  // y grows downwards, so "above the ball" is a negative y. Whether that comes from adding or
  // subtracting the angle depends on which way round the centre faces: sin(pi - a) is positive
  // while sin(a) is positive. Getting this backwards is invisible on a full half circle and
  // wrong the moment the ball sits near an edge, which is exactly when the trim matters.
  const centre = side === 'right' ? Math.PI : 0
  const lo = side === 'right' ? centre - downAngle : centre - upAngle
  const hi = side === 'right' ? centre + upAngle : centre + downAngle

  if (count === 1) {
    const angle = (lo + hi) / 2
    return [{ x: Math.cos(angle) * radius, y: Math.sin(angle) * radius }]
  }

  const points: ArcPoint[] = []
  for (let i = 0; i < count; i += 1) {
    const angle = lo + ((hi - lo) * i) / (count - 1)
    points.push({ x: Math.cos(angle) * radius, y: Math.sin(angle) * radius })
  }
  return points
}
