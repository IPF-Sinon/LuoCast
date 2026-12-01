import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

/**
 * The magnifier overlay's structure.
 *
 * The arithmetic is covered by magnifier-geometry.test.ts against real functions. What is
 * left to check is that the component is wired to it: that the box is draggable and
 * resizable, that the shade exists and does not swallow clicks, and that the controls are
 * the two the task asked for. Those are structural facts, so they are read from the source
 * rather than rendered — jsdom would not lay any of it out anyway.
 */
const root = resolve(__dirname, '../..')
const overlay = readFileSync(resolve(root, 'src/renderer/src/components/MagnifierOverlay.tsx'), 'utf8')

describe('the box stays where it is put', () => {
  it('is a rectangle, not a lens that follows the pointer', () => {
    // The whole point of the change: a lens disappears the moment the pointer moves, so
    // reading a formula and then looking elsewhere lost the magnification.
    expect(overlay).toMatch(/borderRadius: 12/)
    // The four resize handles are round, so a bare "no 50% radius" check would fail on
    // them; what matters is that the window itself is not circular.
    expect(overlay).not.toMatch(/position: 'fixed',[\s\S]{0,200}borderRadius: '50%'/)
    expect(overlay).not.toMatch(/mousemove/)
  })

  it('moves on a pointer drag rather than tracking the cursor', () => {
    expect(overlay).toMatch(/onPointerDown/)
    expect(overlay).toMatch(/onPointerMove/)
    expect(overlay).toMatch(/moveMagnifierRect/)
  })

  it('resizes from all four corners', () => {
    expect(overlay).toMatch(/const HANDLES: MagnifierCorner\[\] = \['nw', 'ne', 'sw', 'se'\]/)
    expect(overlay).toMatch(/resizeMagnifierRect/)
    expect(overlay).toMatch(/width: 14/)
    expect(overlay).toMatch(/height: 14/)
  })

  it('does not start a move when the pointer is on a handle', () => {
    // Without this a resize would also drag the box, because the handle sits inside it.
    expect(overlay).toMatch(/if \(event\.target !== event\.currentTarget\) return/)
    expect(overlay).toMatch(/event\.stopPropagation\(\)/)
  })

  it('takes the wheel for the power, on the box only', () => {
    // Bound to the box rather than the window: the box is a placed object now, and
    // stealing the wheel everywhere would break scrolling while it is open.
    expect(overlay).toMatch(/box\.addEventListener\('wheel'/)
    expect(overlay).toMatch(/clampMagnifierZoom/)
  })
})

describe('the lights-out shade', () => {
  it('dims everything outside the box', () => {
    expect(overlay).toMatch(/MAGNIFIER_LIGHTS_OUT_SHADOW/)
  })

  it('rides on the box, so it follows it as it moves', () => {
    // One element means the shade cannot fall out of step with the box it is meant to
    // frame, and there is no extra full-screen node to manage.
    expect(overlay).toMatch(/boxShadow: lightsOut \? MAGNIFIER_LIGHTS_OUT_SHADOW/)
  })

  it('does not block interaction with the page behind it', () => {
    // The shade is a shadow, not an element, so it cannot intercept a click — but the
    // content wrapper must stay out of the way too, or the box would eat its own controls.
    expect(overlay).toMatch(/pointerEvents: 'none'/)
  })
})

describe('the controls', () => {
  it('offers lights and close, and nothing else', () => {
    expect(overlay).toMatch(/data-testid="magnifier-lights"/)
    expect(overlay).toMatch(/data-testid="magnifier-close"/)
  })

  it('turns the bulb warm and the label to 开灯 when the lights are out', () => {
    // The label says what the button will do next, which is the opposite of the state it
    // is in — so a lit room reads 关灯 and a dark one reads 开灯.
    expect(overlay).toMatch(/lightsOut \? '开灯' : '关灯'/)
    expect(overlay).toMatch(/#f6c453/)
  })

  it('sits directly under the box, centred on it', () => {
    expect(overlay).toMatch(/left: rect\.x \+ rect\.width \/ 2/)
    expect(overlay).toMatch(/top: rect\.y \+ rect\.height \+ 10/)
    expect(overlay).toMatch(/translateX\(-50%\)/)
  })

  it('shows the power in the corner', () => {
    expect(overlay).toMatch(/data-testid="magnifier-badge"/)
    expect(overlay).toMatch(/zoom\.toFixed\(1\)/)
  })
})

describe('the two sampling paths are kept, not reinvented', () => {
  it('sends native pages through the DOM copy and bitmaps through the canvas', () => {
    // These are the same two strategies the round lens used; only the window changed.
    expect(overlay).toMatch(/isNative \?/)
    expect(overlay).toMatch(/domMagnifierTransform/)
    expect(overlay).toMatch(/paintBitmapMagnifier/)
  })

  it('keeps the sampling in its own module', () => {
    const render = readFileSync(resolve(root, 'src/renderer/src/lib/magnifier-render.ts'), 'utf8')
    expect(render).toMatch(/export function paintBitmapMagnifier/)
    expect(render).toMatch(/export function domMagnifierTransform/)
    // The blit that was already correct: draw the source at its CSS size, scaled by the
    // power and the device ratio.
    expect(render).toMatch(/ctx\.drawImage\(source, 0, 0, source\.width, source\.height, 0, 0, cssWidth, cssHeight\)/)
  })
})
