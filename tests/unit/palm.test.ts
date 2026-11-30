import { describe, expect, it } from 'vitest'
import {
  PALM_DEFAULT,
  PALM_MAX,
  PALM_MIN,
  clampPalmThreshold,
  contactSize,
  isPalmContact,
  palmEraseWidth,
  touchCount
} from '../../src/renderer/src/lib/palm'

/** The fields the guards read, typed as the DOM reports them. */
interface Contact {
  pointerType: 'pen' | 'mouse' | 'touch'
  buttons: number
  width: number
  height: number
}

/** A pointer event as the guards see it. */
function contact(overrides: Partial<Contact> = {}): Contact {
  return { pointerType: 'touch', buttons: 1, width: 0, height: 0, ...overrides }
}

describe('clampPalmThreshold', () => {
  it('keeps a value inside the allowed range', () => {
    expect(clampPalmThreshold(28)).toBe(28)
  })

  it('raises a value below the minimum', () => {
    expect(clampPalmThreshold(4)).toBe(PALM_MIN)
  })

  it('lowers a value above the maximum', () => {
    expect(clampPalmThreshold(400)).toBe(PALM_MAX)
  })

  it('falls back to the default for a non-number', () => {
    // A settings file hand-edited to something unparseable must not make every touch a palm.
    expect(clampPalmThreshold(Number.NaN)).toBe(PALM_DEFAULT)
  })
})

describe('palmEraseWidth', () => {
  it('never erases narrower than the floor', () => {
    expect(palmEraseWidth(0)).toBe(48)
  })

  it('never erases wider than the ceiling', () => {
    // A panel reporting an implausible contact must not wipe half the slide in one touch.
    expect(palmEraseWidth(1000)).toBe(160)
  })

  it('scales with the contact in between', () => {
    expect(palmEraseWidth(60)).toBeCloseTo(96, 5)
  })
})

describe('isPalmContact', () => {
  it('treats a wide touch as a palm', () => {
    expect(isPalmContact(contact({ width: 40, height: 30 }), 28)).toBe(true)
  })

  it('treats a narrow touch as a fingertip', () => {
    expect(isPalmContact(contact({ width: 12, height: 9 }), 28)).toBe(false)
  })

  it('measures the larger side, not the width alone', () => {
    // A hand landing edge-on reports a narrow width and a tall height. Judging by width
    // alone is how a palm gets read as a pen.
    expect(isPalmContact(contact({ width: 10, height: 44 }), 28)).toBe(true)
  })

  it('treats the eraser end of a stylus as a palm', () => {
    // Button 32 is the eraser end. It arrives as a pen, so the contact size says nothing.
    expect(isPalmContact(contact({ pointerType: 'pen', buttons: 32, width: 2, height: 2 }), 28)).toBe(
      true
    )
  })

  it('does not treat a pen tip as a palm', () => {
    expect(isPalmContact(contact({ pointerType: 'pen', buttons: 1, width: 2, height: 2 }), 28)).toBe(
      false
    )
  })

  it('never treats a mouse as a palm', () => {
    expect(
      isPalmContact(contact({ pointerType: 'mouse', buttons: 1, width: 100, height: 100 }), 28)
    ).toBe(false)
  })
})

describe('contactSize', () => {
  it('returns the larger dimension', () => {
    expect(contactSize({ width: 30, height: 70 })).toBe(70)
  })
})

describe('touchCount', () => {
  it('counts the touches on the native event', () => {
    const nativeEvent = { touches: [1, 2, 3] } as unknown as Event
    expect(touchCount({ nativeEvent })).toBe(3)
  })

  it('reports one when the platform exposes no list', () => {
    // The harmless answer: "not obviously a palm" rather than a false positive.
    expect(touchCount({ nativeEvent: {} as Event })).toBe(1)
  })
})
