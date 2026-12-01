import { describe, expect, it } from 'vitest'
import { AUTO_HIDE_MAX_SECONDS, AUTO_HIDE_MIN_SECONDS } from '@shared/types'
import {
  clampAutoHideSeconds,
  filterAutoHideInput,
  parseAutoHideDraft
} from '../../src/renderer/src/lib/auto-hide'

/**
 * The delay field's awkward cases.
 *
 * These exist because the field cannot be bound straight to the saved value: typing into a
 * controlled number input means passing through states the saved value can never hold (
 * empty, a single digit, a value above the maximum). jsdom cannot show whether the field
 * flickers, but it can show that the commit decision is right, which is the part that was
 * wrong in the first draft.
 */

describe('clampAutoHideSeconds', () => {
  it('keeps a value inside the range', () => {
    expect(clampAutoHideSeconds(3)).toBe(3)
  })

  it('raises a value below the minimum', () => {
    expect(clampAutoHideSeconds(0)).toBe(AUTO_HIDE_MIN_SECONDS)
    expect(clampAutoHideSeconds(-5)).toBe(AUTO_HIDE_MIN_SECONDS)
  })

  it('lowers a value above the maximum', () => {
    expect(clampAutoHideSeconds(99)).toBe(AUTO_HIDE_MAX_SECONDS)
    expect(clampAutoHideSeconds(100000)).toBe(AUTO_HIDE_MAX_SECONDS)
  })

  it('rounds a fractional value', () => {
    // A paste or a wheel event can produce one; the saved value is whole seconds.
    expect(clampAutoHideSeconds(3.4)).toBe(3)
    expect(clampAutoHideSeconds(3.6)).toBe(4)
  })
})

describe('parseAutoHideDraft', () => {
  it('commits a plain number', () => {
    expect(parseAutoHideDraft('7', 3)).toBe(7)
  })

  it('leaves the current delay alone when the field is empty', () => {
    // The case the first draft got wrong: clicking away from a cleared field must not
    // quietly rewrite the delay to the minimum.
    expect(parseAutoHideDraft('', 12)).toBe(12)
    expect(parseAutoHideDraft('   ', 12)).toBe(12)
  })

  it('leaves the current delay alone for something unparseable', () => {
    expect(parseAutoHideDraft('abc', 12)).toBe(12)
  })

  it('clamps rather than rejecting an out-of-range entry', () => {
    // Typing 99 and pressing Enter should land on the maximum, not be discarded: the
    // user asked for a long delay, and the honest answer is the longest one allowed.
    expect(parseAutoHideDraft('0', 12)).toBe(AUTO_HIDE_MIN_SECONDS)
    expect(parseAutoHideDraft('99', 12)).toBe(AUTO_HIDE_MAX_SECONDS)
  })

  it('accepts the boundaries themselves', () => {
    expect(parseAutoHideDraft(String(AUTO_HIDE_MIN_SECONDS), 3)).toBe(AUTO_HIDE_MIN_SECONDS)
    expect(parseAutoHideDraft(String(AUTO_HIDE_MAX_SECONDS), 3)).toBe(AUTO_HIDE_MAX_SECONDS)
  })
})

describe('filterAutoHideInput', () => {
  it('keeps digits', () => {
    expect(filterAutoHideInput('30')).toBe('30')
  })

  it('drops everything that is not a digit', () => {
    // Mid-typing the field can receive a minus sign or an exponent; neither can survive
    // into a value that is meant to be a whole number of seconds.
    expect(filterAutoHideInput('-3')).toBe('3')
    expect(filterAutoHideInput('1e5')).toBe('15')
    expect(filterAutoHideInput('3.5')).toBe('35')
    expect(filterAutoHideInput('abc')).toBe('')
  })
})