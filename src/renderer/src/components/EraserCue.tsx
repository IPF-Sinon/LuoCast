import type { CSSProperties } from 'react'
import type { EraserCue as Cue } from '../lib/palm'

/**
 * The eraser's ring, shared by every ink surface.
 *
 * It lives on its own so the show, the whiteboard and a Word page cannot drift apart again:
 * the Word reader once drew a bare circle with no glyph and no palm state, which is why it
 * did not look like the same tool as the one in the slide.
 */
export function EraserCue({
  cue,
  palm,
  testId
}: {
  cue: Cue
  /** True while a palm, rather than the eraser tip, is doing the erasing. */
  palm: boolean
  testId: string
}): React.JSX.Element {
  const style: CSSProperties = {
    left: cue.x,
    top: cue.y,
    width: cue.size,
    height: cue.size
  }
  return (
    <span
      className="eraser-cursor"
      data-testid={testId}
      data-mode={palm ? 'palm' : 'eraser'}
      style={style}
      aria-hidden="true"
    >
      <EraserMark size={Math.min(20, cue.size * 0.42)} />
    </span>
  )
}

/** The eraser glyph shown in the middle of the cue ring. */
export function EraserMark({ size }: { size: number }): React.JSX.Element {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M8.5 20.5 3.8 15.8a1.6 1.6 0 0 1 0-2.3l8.4-8.4a1.6 1.6 0 0 1 2.3 0l4.7 4.7a1.6 1.6 0 0 1 0 2.3l-8.1 8.4z" />
      <path d="m7 12 5 5" />
    </svg>
  )
}
