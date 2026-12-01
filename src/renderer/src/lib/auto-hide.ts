import { AUTO_HIDE_MAX_SECONDS, AUTO_HIDE_MIN_SECONDS } from '@shared/types'

/**
 * Reading and clamping the auto-hide delay, shared by the settings sheet and its tests.
 *
 * The number field cannot be bound straight to the saved value. Clearing it reads as 0,
 * which clamps to the minimum and is written back before the user reaches the second
 * digit, so a delay can never be changed by typing. The sheet therefore keeps a draft and
 * commits it on blur or Enter; this module is the decision that commit makes, kept apart
 * from the component so the awkward cases are testable without a DOM.
 */

/** Clamp a delay into the range the settings UI offers. */
export function clampAutoHideSeconds(value: number): number {
  return Math.min(AUTO_HIDE_MAX_SECONDS, Math.max(AUTO_HIDE_MIN_SECONDS, Math.round(value)))
}

/**
 * Turn what is in the field into the delay to save.
 *
 * Returns the current value when the field is empty or unusable, because "the user has
 * not finished typing" is not an instruction to set anything. A blank field committed by
 * clicking away must leave the old delay alone rather than silently making it 1.
 */
export function parseAutoHideDraft(draft: string, current: number): number {
  const trimmed = draft.trim()
  if (!trimmed) return current
  const raw = Number(trimmed)
  if (!Number.isFinite(raw)) return current
  return clampAutoHideSeconds(raw)
}

/**
 * The keystrokes a delay field accepts.
 *
 * Digits only. Letting the field hold "-" or "1e5" while it is being typed would mean the
 * saved value could be built from a string that never parses as a whole number.
 */
export function filterAutoHideInput(value: string): string {
  return value.replace(/[^0-9]/g, '')
}