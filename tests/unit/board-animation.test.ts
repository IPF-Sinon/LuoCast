import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const css = readFileSync('src/renderer/src/styles/reader.css', 'utf8')
const board = readFileSync('src/renderer/src/components/Whiteboard.tsx', 'utf8')

function block(selector: string): string {
  const start = css.indexOf(selector + ' {')
  if (start < 0) throw new Error('no block for ' + selector)
  return css.slice(start, css.indexOf('}', start))
}

describe('the whiteboard unrolls visibly', () => {
  it('reveals the board by clipping instead of animating its height', () => {
    // A height transition resizes the canvas on every frame, so the drawing surface is
    // rebuilt mid-motion; the reveal has to be a paint-level effect.
    const rule = block('.whiteboard')
    expect(rule).toContain('clip-path')
    expect(rule).not.toMatch(/transition:\s*height/)
    expect(rule).not.toMatch(/will-change:\s*height/)
  })

  it('starts rolled up and ends fully open', () => {
    const frames = css.slice(css.indexOf('@keyframes board-unroll'))
    expect(frames).toContain('inset(0 0 100% 0)')
    // Fully open means "not clipped at all": the inset goes negative so the paper's own
    // drop shadow is not cut off at the border box.
    expect(frames).toContain('inset(-48px -48px -48px -48px)')
    // No fill mode: a filling animation would own clip-path after it ends and the roll-up
    // transition could not interpolate away from it.
    expect(block('.whiteboard')).toMatch(/animation:\s*board-unroll[^;]*;/)
    expect(block('.whiteboard')).not.toMatch(/animation:\s*board-unroll[^;]*\bboth\b/)
  })

  it('rolls up by the same property, and does not fight the mount animation', () => {
    const closing = block(".whiteboard[data-closing='true']")
    expect(closing).toContain('inset(0 0 100% 0)')
    expect(closing).toContain('transition: clip-path')
    expect(closing).toContain('animation: none')
  })

  it('does not rely on a single frame to paint the starting state', () => {
    // One requestAnimationFrame can run before the first paint, which is why the unroll was
    // invisible; the animation is declared in CSS now, so no such flag is needed.
    expect(board).not.toContain('data-entering')
    expect(board).not.toContain('setEntered')
  })

  it('shows the board whole when the system asks for reduced motion', () => {
    const reduce = css.slice(css.indexOf('@media (prefers-reduced-motion: reduce)'))
    expect(reduce).toContain('animation: none')
    expect(reduce).toMatch(/\.whiteboard\[data-closing='true'\][\s\S]{0,160}clip-path: inset\(-48px/)
  })
})
