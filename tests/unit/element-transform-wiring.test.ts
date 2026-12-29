import { describe, expect, it } from 'vitest'
import { readCode } from '../helpers/source'

/**
 * The wiring around element transforms.
 *
 * The arithmetic is tested in element-transform.test.ts and the gesture contract in
 * element-transform-pointer.test.ts. What is left is the host decisions: a transform is
 * one undo step, a restore is one undo step, and none of it is ink.
 */

const PLAYBACK = 'src/renderer/src/pages/Playback.tsx'
const SLIDE_VIEW = 'src/renderer/src/components/PptxSlideView.tsx'
const TRANSITION = 'src/renderer/src/components/PptxTransition.tsx'
const TABS = 'src/renderer/src/lib/tabs.ts'

/** The code between a marker and the next line that closes a two-space block. */
function bodyOf(source: string, marker: string): string {
  const at = source.indexOf(marker)
  if (at < 0) throw new Error('marker not found: ' + marker)
  const end = source.indexOf('\n  )', at)
  return source.slice(at, end < 0 ? undefined : end)
}

describe('1. a transform is view state, not ink', () => {
  it('does not save ink when a shape is committed', () => {
    const commit = bodyOf(readCode(PLAYBACK), 'const commitTransform = useCallback(')
    expect(commit).not.toMatch(/persistInk/)
    expect(commit).not.toMatch(/saveInk/)
    expect(commit).not.toMatch(/setInkDirty/)
  })

  it('records the gesture as one undo step, whatever its frame count', () => {
    const commit = bodyOf(readCode(PLAYBACK), 'const commitTransform = useCallback(')
    expect(commit.match(/pushOp\(/g)).toHaveLength(1)
    expect(commit).toContain("kind: 'transform'")
  })
})

describe('2. a restore is one step, not one per shape', () => {
  it('pushes a single batch entry', () => {
    const reset = bodyOf(readCode(PLAYBACK), 'const resetTransforms = useCallback(')
    expect(reset.match(/pushOp\(/g)).toHaveLength(1)
    expect(reset).toContain("kind: 'transforms'")
    expect(reset).toContain('writeMany')
  })

  it('undoes a batch by writing every before value at once', () => {
    const undo = bodyOf(readCode(PLAYBACK), 'const undoStroke = useCallback(')
    expect(undo).toContain("last.kind === 'transform' || last.kind === 'transforms'")
    expect(undo).toContain('writeMany')
    expect(undo).toContain('last.changes.map')
  })
})

describe('3. the host hands the slide view a session, not a tab field', () => {
  const playback = readCode(PLAYBACK)

  it('keeps transforms in their own registry', () => {
    expect(playback).toContain("import { ElementTransformSession } from '../lib/element-transform-session'")
    expect(playback).toContain('new ElementTransformSession()')
    // The transform data is not part of the tab shape the store serialises.
    expect(readCode(TABS)).not.toMatch(/ElementTransform|transform/)
  })

  it('binds the gesture to the tab and the page it began on', () => {
    expect(playback).toContain("sessionKey={tab.tabId + ':' + pageIndex}")
  })

  it('takes the setting defaulting to off, and only asks for grips with the pointer tool', () => {
    expect(playback).toContain('settings.allowElementTransform === true')
    // The grips also follow the tab's "缩放" visibility switch: a hidden transform must not
    // offer an invisible edit.
    expect(playback).toMatch(
      /allowElementTransform=\{transformAllowed && tool === 'pointer' && !boardOpen && decorations\?\.scale !== false\}/
    )
  })
})

describe('4. the slide view accepts the feature without switching it on', () => {
  const view = readCode(SLIDE_VIEW)

  it('defaults allowElementTransform to false', () => {
    expect(view).toContain('allowElementTransform = false')
    expect(view).toMatch(/data-transform-enabled=\{allowElementTransform \? 'true' : 'false'\}/)
  })

  it('takes the pointer capture, and survives losing it', () => {
    expect(view).toContain('setPointerCapture')
    expect(view).toContain('releasePointerCapture')
    expect(view).toContain('onPointerCancelCapture')
    expect(view).toContain('onLostPointerCapture')
    // The gestures run in the capture phase, like the link routing they must beat.
    expect(view).toContain('onPointerDownCapture={onPointerDownCapture}')
    expect(view).toContain('onClickCapture={onClickCapture}')
  })

  it('writes scale and rotation as independent properties, never into transform', () => {
    expect(view).not.toMatch(/style\.transform\s*=/)
    expect(view).toContain("node.style.setProperty('rotate'")
    expect(view).toContain("node.style.setProperty('scale'")
  })

  it('stops the click that follows a drop before the link sees it', () => {
    const click = bodyOf(view, 'function onClickCapture(')
    expect(click).toContain('justDragged.current')
    expect(click).toContain('event.preventDefault()')
    expect(click).toContain('event.stopPropagation()')
  })
})

describe('5. the leaving page keeps its shapes but loses its grips', () => {
  const transition = readCode(TRANSITION)
  const at = transition.indexOf('slide={outgoing}')
  const outgoing = transition.slice(at, transition.indexOf('/>', at))
  const incoming = transition.slice(transition.indexOf('slide={slide}'))

  it('freezes the outgoing copy', () => {
    expect(outgoing).toContain('elementTransforms={elementTransforms}')
    expect(outgoing).toContain('allowElementTransform={false}')
    expect(outgoing).toContain('moveEnabled={false}')
  })

  it('keeps the incoming layer interactive', () => {
    expect(incoming).toContain('elementTransforms={elementTransforms}')
    expect(incoming).toContain('onTransformCommit={onTransformCommit}')
    expect(incoming).toContain('sessionKey={sessionKey}')
  })
})

describe('6. the drop that navigates nothing still records a transform', () => {
  it('commits through the transform callback and keeps the x/y shortcut for movers', () => {
    const view = readCode(SLIDE_VIEW)
    const up = bodyOf(view, 'function onPointerUpCapture(')
    expect(up).toContain('onTransformCommit?.(active.nodeId, before, after)')
    expect(up).toContain('onMoveCommit')
    // The commit happens after the session and generation checks, not before them.
    expect(up.indexOf('gestureStillValid(active)')).toBeLessThan(
      up.indexOf('onTransformCommit?.(active.nodeId, before, after)')
    )
  })
})

describe('7. the two-finger show gesture and its opt-out', () => {
  const playback = readCode(PLAYBACK)
  const transition = readCode(TRANSITION)
  const sheets = readCode('src/renderer/src/components/Sheets.tsx')

  it('defaults to two fingers and reads the saved choice', () => {
    expect(playback).toContain('useState(true)')
    expect(playback).toContain('setTwoFingerMove(settings.twoFingerElementMove !== false)')
    expect(playback).toContain("touchMoveMode={twoFingerMove ? 'two-finger' : 'single-finger'}")
    expect(playback).toContain('onTouchMoveBlocked={showTouchMoveHint}')
  })

  it('shows the exact hint at the bottom, not the top', () => {
    expect(playback).toContain('双指拖动元素可移动，当前缩放旋转未启用')
    expect(playback).toContain("'bottom'")
    expect(playback).toContain("data-position={toastAtBottom ? 'bottom' : 'top'}")
    expect(readCode('src/renderer/src/styles/reader.css')).toContain('.play-toast-bottom')
  })

  it('forwards the mode through the transition to the live layer', () => {
    expect(transition).toContain('touchMoveMode={touchMoveMode}')
    expect(transition).toContain('onTouchMoveBlocked={onTouchMoveBlocked}')
    const incoming = transition.slice(transition.indexOf('slide={slide}'))
    expect(incoming).toContain('touchMoveMode={touchMoveMode}')
    expect(incoming).toContain('onTouchMoveBlocked={onTouchMoveBlocked}')
  })

  it('offers a setting that restores single-finger dragging', () => {
    expect(sheets).toContain('twoFingerElementMove')
    expect(sheets).toContain('two-finger-move')
    expect(sheets).toContain('关闭后恢复单指拖动')
  })
})

describe('8. the hanging-tab pass runs before the overlay', () => {
  it('applies tab indents on every rendered slide', () => {
    const view = readCode(SLIDE_VIEW)
    expect(view).toContain('applyHangingTabIndents(element)')
    const tab = view.indexOf('applyHangingTabIndents(element)')
    expect(tab).toBeLessThan(view.indexOf('applyMathLineHeights(element,', tab))
    expect(tab).toBeLessThan(view.indexOf('applyTableRowHeights(element,', tab))
    expect(tab).toBeLessThan(view.indexOf('applyOverlay(element)', tab))
  })
})
