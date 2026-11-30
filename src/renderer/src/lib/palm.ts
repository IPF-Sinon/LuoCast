import type { PointerEvent as ReactPointerEvent } from 'react'

/**
 * Palm and eraser behaviour shared by the slide ink layer and the whiteboard.
 *
 * Both surfaces let a teacher rest a hand on the screen while writing, and both need the same
 * answer to three questions: is this contact a palm, how wide does a palm erase, and where
 * does the eraser ring go. Keeping that in one module is the difference between fixing a
 * recognition bug once and fixing it twice, differently.
 */

/** The smallest contact area that can be treated as a palm, in CSS pixels. */
export const PALM_MIN = 16
/** The largest contact area that can still be treated as a palm. */
export const PALM_MAX = 80
/**
 * Default palm threshold.
 *
 * Lowered from 40. A hand on a touch panel usually reports a contact well under 40px once the
 * browser has taken its own smoothing off, and at 40 the palm was being read as a pen and
 * leaving a smudge before anyone could lift it.
 */
export const PALM_DEFAULT = 28

/** Clamp a stored threshold into the range the setting allows. */
export function clampPalmThreshold(value: number): number {
  if (!Number.isFinite(value)) return PALM_DEFAULT
  return Math.min(PALM_MAX, Math.max(PALM_MIN, Math.round(value)))
}

/**
 * How wide a palm erases, in CSS pixels.
 *
 * Follows the contact area so a bigger hand wipes more, bounded so that a panel reporting an
 * implausible contact size cannot erase half the slide in one touch.
 */
export function palmEraseWidth(contact: number): number {
  return Math.min(160, Math.max(48, contact * 1.6))
}

/**
 * Whether a pointer event is a palm rather than a deliberate mark.
 *
 * Two ways a classroom screen produces one: a whole hand resting on it, which arrives as a
 * touch with a large contact area, and the eraser end of a stylus, which the platform reports
 * as a pen with button 32 held.
 */
export function isPalmContact(
  event: Pick<ReactPointerEvent<HTMLCanvasElement>, 'pointerType' | 'buttons' | 'width' | 'height'>,
  threshold: number
): boolean {
  if (event.pointerType === 'pen' && (event.buttons & 32) !== 0) return true
  if (event.pointerType !== 'touch') return false
  return Math.max(event.width, event.height) >= threshold
}

/**
 * The largest contact size in an event.
 *
 * Pointer events report a rectangle; a hand covers more of one axis than the other depending
 * on how it landed, so the larger side is the honest measure of what is touching the screen.
 */
export function contactSize(
  event: Pick<ReactPointerEvent<HTMLCanvasElement>, 'width' | 'height'>
): number {
  return Math.max(event.width, event.height)
}

/**
 * Whether enough fingers are down for this to be a resting hand rather than a fingertip.
 *
 * The contact rectangle alone misses a palm that landed edge-on and reported a narrow width.
 * Three or more simultaneous touches is not how anyone draws.
 */
export const MULTI_TOUCH_PALM = 3

/** How many frames after the start of a stroke a late palm is still worth undoing. */
export const LATE_PALM_FRAMES = 4

/** The ring that shows what the eraser is about to remove. */
export interface EraserCue {
  /** Viewport x of the pointer, in CSS pixels. */
  x: number
  /** Viewport y of the pointer, in CSS pixels. */
  y: number
  /** Diameter of the ring, matching the width the eraser actually removes. */
  size: number
}

/**
 * How many touches are currently down.
 *
 * Read from the native event's touch list rather than from the pointer event itself: a
 * pointer event describes one contact, and the count of contacts is a property of the list.
 * The list is not on the DOM PointerEvent interface, so it is reached through a cast rather
 * than by widening the parameter type — widening it is what made every caller fail to match.
 *
 * Returns 1 when the platform does not expose a list, which is the harmless answer: "not
 * obviously a palm" rather than a false positive.
 */
export function touchCount(event: { nativeEvent: Event }): number {
  const touches = (event.nativeEvent as Event & { touches?: ArrayLike<unknown> }).touches
  if (!touches) return 1
  return touches.length
}
