/** PowerPoint's single-line factor, kept in step with the renderer patch. */
export const POWERPOINT_SINGLE_LINE_HEIGHT = 1.2

/** How much a formula line must grow, and how far its other runs must move. */
export interface MathLineTarget {
  /** The line height the paragraph states, in CSS pixels. */
  lineHeight: number
  /** The line height PowerPoint gives this line, in CSS pixels. */
  target: number
  /** Half the growth: the distance the other runs move down. */
  shift: number
  /** False when the formula fits the stated line height and nothing should change. */
  changed: boolean
}

/**
 * The target line height for a line whose tallest inline formula is `inkHeight` tall.
 *
 * `inlineLineHeight` is the paragraph's own inline style. A unitless number is a
 * percentage of the single line (PowerPoint multiplies the content height by it); a value
 * in pt or px is absolute, and then the line only has to be as tall as the formula.
 */
export function mathLineTarget(
  inkHeight: number,
  lineHeight: number,
  fontSize: number,
  inlineLineHeight: string
): MathLineTarget {
  const unchanged = { lineHeight, target: lineHeight, shift: 0, changed: false }
  if (!(inkHeight > 0) || !(lineHeight > 0) || !(fontSize > 0)) return unchanged
  const inline = inlineLineHeight.trim()
  // The library writes percentages as a unitless multiplier (1.8) and points as `36pt`.
  // A percentage may also arrive with its sign (180%); both are relative to the single line.
  const percent = inline.length === 0 || /^[\d.]+$/.test(inline) || /^[\d.]+%$/.test(inline)
  if (!percent) {
    const target = Math.max(lineHeight, inkHeight)
    if (target <= lineHeight + 0.5) return unchanged
    return { lineHeight, target, shift: (target - lineHeight) / 2, changed: true }
  }
  const single = fontSize * POWERPOINT_SINGLE_LINE_HEIGHT
  const spacing = lineHeight / single
  const target = spacing * inkHeight
  if (target <= lineHeight + 0.5) return unchanged
  return { lineHeight, target, shift: (target - lineHeight) / 2, changed: true }
}
