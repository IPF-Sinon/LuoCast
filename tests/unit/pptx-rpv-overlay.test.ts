// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import {
  PARAGRAPH_ATTR,
  NODE_ID_ATTR,
  animationNameFor,
  animationStyle,
  applyOffset,
  countFlips,
  isParagraphHidden,
  nodesFor,
  resetNode,
  syncOverlay,
  unmirrorText,
  unmirrorTransform
} from '../../src/renderer/src/lib/pptx/rpv-overlay'
import { timingFromSourceXml } from '../../src/renderer/src/lib/pptx/deck'
import type { AnimationEffect, StepState } from '../../src/renderer/src/lib/pptx/types'

/**
 * The overlay that puts Luoying's animation engine on react-pptx's rendering.
 *
 * Two things are worth stating up front, because both were verified against the
 * shipped bundle rather than taken on trust:
 *
 *   - react-pptx writes data-rpv-node-id, data-rpv-text-paragraph and
 *     data-rpv-text-content. It does NOT write data-rpv-source-id or data-rpv-text-body,
 *     which is what the integration plan named. A selector on a name that is never
 *     written returns an empty list, and the overlay then fails silently — exactly like
 *     a slide with no animations at all.
 *   - The library implements flipH/flipV as a CSS scale, which mirrors the glyphs too.
 *     PowerPoint mirrors geometry only, so text inside a flip has to be reflected back.
 */

function effect(over: Partial<AnimationEffect> = {}): AnimationEffect {
  return {
    targetId: '7',
    kind: 'enter',
    preset: 'fade',
    delay: 0,
    duration: 500,
    ...over
  }
}

function emptyState(over: Partial<StepState> = {}): StepState {
  return {
    visible: new Set<string>(),
    entering: new Map(),
    leaving: new Map(),
    moving: new Map(),
    hiddenParagraphs: new Map(),
    ...over
  }
}

/** A root holding two nodes, the way react-pptx would emit them. */
function makeRoot(ids: string[]): HTMLDivElement {
  const root = document.createElement('div')
  for (const id of ids) {
    const node = document.createElement('div')
    node.setAttribute(NODE_ID_ATTR, id)
    root.append(node)
  }
  document.body.append(root)
  return root
}

describe('1. the animation names match the native engine', () => {
  /**
   * Both renderers must move a slide identically, so the overlay reuses the keyframes
   * pptx.css already defines rather than inventing a second set.
   */
  it('maps an entrance to the pptx- keyframes', () => {
    expect(animationNameFor(effect({ preset: 'fade' }))).toBe('pptx-fade')
    expect(animationNameFor(effect({ preset: 'fly', direction: 'up' }))).toBe('pptx-fly-up')
    expect(animationNameFor(effect({ preset: 'wipe', direction: 'right' }))).toBe('pptx-wipe-right')
    expect(animationNameFor(effect({ preset: 'zoom' }))).toBe('pptx-zoom')
    expect(animationNameFor(effect({ preset: 'spin' }))).toBe('pptx-spin')
    expect(animationNameFor(effect({ preset: 'pulse' }))).toBe('pptx-pulse')
  })

  it('maps an exit to the pptx-exit- keyframes', () => {
    // Using the entrance keyframes for an exit made a cover block fade back in and
    // stay opaque over the answer it had just left.
    expect(animationNameFor(effect({ kind: 'exit', preset: 'fade' }))).toBe('pptx-exit-fade')
    expect(animationNameFor(effect({ kind: 'exit', preset: 'fly', direction: 'left' }))).toBe(
      'pptx-exit-fly-left'
    )
    expect(animationNameFor(effect({ kind: 'exit', preset: 'appear' }))).toBe('pptx-exit-fade')
  })

  it('gives appear its own entrance keyframe', () => {
    expect(animationNameFor(effect({ preset: 'appear' }))).toBe('pptx-appear')
  })

  it('returns nothing for motion, which CSS cannot drive', () => {
    expect(animationNameFor(effect({ preset: 'path' }))).toBeNull()
  })

  it('defaults a directionless fly to the left, as the native engine does', () => {
    expect(animationNameFor(effect({ preset: 'fly' }))).toBe('pptx-fly-left')
  })

  it('builds a style with forwards so the last frame holds', () => {
    const style = animationStyle(effect({ duration: 300, delay: 120 }))
    expect(style.animationName).toBe('pptx-fade')
    expect(style.animationDuration).toBe('300ms')
    expect(style.animationDelay).toBe('120ms')
    expect(style.animationFillMode).toBe('forwards')
  })

  it('falls back to a real duration for a zero one', () => {
    // A 0ms animation never plays, so the element would jump rather than move.
    expect(animationStyle(effect({ duration: 0 })).animationDuration).toBe('400ms')
  })
})

describe('2. hidden paragraphs', () => {
  /**
   * A partially revealed text box keeps its frame and hides the paragraphs the current
   * step has not reached. The ranges are inclusive at both ends, which is what
   * animations.ts produces from pRg@st / pRg@end.
   */
  it('treats the range as inclusive at both ends', () => {
    const ranges = [{ start: 1, end: 2 }]
    expect(isParagraphHidden(ranges, 0)).toBe(false)
    expect(isParagraphHidden(ranges, 1)).toBe(true)
    expect(isParagraphHidden(ranges, 2)).toBe(true)
    expect(isParagraphHidden(ranges, 3)).toBe(false)
  })

  it('handles several ranges', () => {
    const ranges = [
      { start: 0, end: 0 },
      { start: 2, end: 3 }
    ]
    expect(isParagraphHidden(ranges, 1)).toBe(false)
    expect(isParagraphHidden(ranges, 3)).toBe(true)
  })

  it('hides nothing when there are no ranges', () => {
    expect(isParagraphHidden(undefined, 0)).toBe(false)
    expect(isParagraphHidden([], 0)).toBe(false)
  })

  it('hides the matching paragraph elements in the DOM', () => {
    const root = makeRoot(['7'])
    const node = root.firstElementChild as HTMLElement
    for (let i = 0; i < 4; i++) {
      const p = document.createElement('div')
      p.setAttribute(PARAGRAPH_ATTR, String(i))
      node.append(p)
    }
    const state = emptyState({
      visible: new Set(['7']),
      hiddenParagraphs: new Map([['7', [{ start: 1, end: 2 }]]])
    })
    syncOverlay({ root, state, showAll: false, triggerIds: new Set(), inkActive: false })
    const paragraphs = Array.from(node.querySelectorAll<HTMLElement>('[' + PARAGRAPH_ATTR + ']'))
    expect(paragraphs.map((p) => p.style.visibility)).toEqual(['', 'hidden', 'hidden', ''])
  })

  it('shows every paragraph again when the step is rewound', () => {
    const root = makeRoot(['7'])
    const node = root.firstElementChild as HTMLElement
    const p = document.createElement('div')
    p.setAttribute(PARAGRAPH_ATTR, '1')
    node.append(p)
    const hidden = emptyState({
      visible: new Set(['7']),
      hiddenParagraphs: new Map([['7', [{ start: 1, end: 1 }]]])
    })
    syncOverlay({ root, state: hidden, showAll: false, triggerIds: new Set(), inkActive: false })
    expect(p.style.visibility).toBe('hidden')
    syncOverlay({
      root,
      state: emptyState({ visible: new Set(['7']) }),
      showAll: false,
      triggerIds: new Set(),
      inkActive: false
    })
    expect(p.style.visibility).toBe('')
  })
})

describe('3. visibility follows the step', () => {
  it('hides a node that has not entered yet', () => {
    const root = makeRoot(['7'])
    syncOverlay({
      root, state: emptyState(), showAll: false, triggerIds: new Set(),
      visibilityTargets: new Set(['7']), inkActive: false
    })
    expect((root.firstElementChild as HTMLElement).style.visibility).toBe('hidden')
  })

  it('shows a node the current step has reached', () => {
    const root = makeRoot(['7'])
    syncOverlay({
      root,
      state: emptyState({ visible: new Set(['7']) }),
      showAll: false,
      triggerIds: new Set(),
      inkActive: false
    })
    expect((root.firstElementChild as HTMLElement).style.visibility).toBe('')
  })

  it('shows everything in a preview and animates nothing', () => {
    const root = makeRoot(['7', '8'])
    syncOverlay({ root, state: emptyState(), showAll: true, triggerIds: new Set(), inkActive: false })
    for (const node of Array.from(root.children) as HTMLElement[]) {
      expect(node.style.visibility).toBe('')
      expect(node.style.animationName).toBe('')
    }
  })

  it('clears a previous animation when the node is hidden again', () => {
    const root = makeRoot(['7'])
    const node = root.firstElementChild as HTMLElement
    syncOverlay({
      root,
      state: emptyState({ visible: new Set(['7']), entering: new Map([['7', effect()]]) }),
      showAll: false,
      triggerIds: new Set(),
      inkActive: false
    })
    expect(node.style.animationName).toBe('pptx-fade')
    syncOverlay({
      root, state: emptyState(), showAll: false, triggerIds: new Set(),
      visibilityTargets: new Set(['7']), inkActive: false
    })
    expect(node.style.animationName).toBe('')
    expect(node.style.visibility).toBe('hidden')
  })

  it('applies the leaving animation to a node that is on its way out', () => {
    const root = makeRoot(['7'])
    const node = root.firstElementChild as HTMLElement
    syncOverlay({
      root,
      state: emptyState({
        visible: new Set(['7']),
        leaving: new Map([['7', effect({ kind: 'exit' })]])
      }),
      showAll: false,
      triggerIds: new Set(),
      inkActive: false
    })
    expect(node.style.animationName).toBe('pptx-exit-fade')
  })

  it('does nothing when there is no root yet', () => {
    expect(() =>
      syncOverlay({ root: null, state: emptyState(), showAll: false, triggerIds: new Set(), inkActive: false })
    ).not.toThrow()
  })

  it('finds nodes by the id attribute the bundle actually writes', () => {
    const root = makeRoot(['42'])
    expect(nodesFor(root, '42')).toHaveLength(1)
    expect(nodesFor(root, 'nope')).toHaveLength(0)
  })
})

describe('4. flips are counted, not just detected', () => {
  /**
   * PowerPoint's flip mirrors geometry, not glyphs. react-pptx applies it as a CSS
   * scale, so text inside a flipped group comes out mirrored. Two nested flips cancel,
   * which is why the parity matters and a first-match rule is wrong.
   */
  function flipped(transform: string, depth = 1): HTMLDivElement {
    let current = document.createElement('div')
    current.style.transform = transform
    for (let i = 1; i < depth; i++) {
      const outer = document.createElement('div')
      outer.style.transform = transform
      outer.append(current)
      current = outer
    }
    return current
  }

  it('counts a single horizontal flip', () => {
    expect(countFlips(flipped('scaleX(-1)'))).toEqual({ h: 1, v: 0 })
  })

  it('counts both axes', () => {
    expect(countFlips(flipped('scaleX(-1) scaleY(-1)'))).toEqual({ h: 1, v: 1 })
  })

  it('counts a scale with both signs written together', () => {
    expect(countFlips(flipped('scale(-1, -1)'))).toEqual({ h: 1, v: 1 })
  })

  it('counts nested flips by walking up from the text', () => {
    // countFlips walks towards the root, because the text box is the innermost element
    // and the flips are on its ancestors.
    const outer = document.createElement('div')
    outer.style.transform = 'scaleX(-1)'
    const inner = document.createElement('div')
    inner.style.transform = 'scaleX(-1)'
    const box = document.createElement('div')
    inner.append(box)
    outer.append(inner)
    expect(countFlips(box)).toEqual({ h: 2, v: 0 })
  })

  it('reports no flip for an ordinary transform', () => {
    expect(countFlips(flipped('rotate(45deg)'))).toEqual({ h: 0, v: 0 })
  })

  it('reports no flip for no transform', () => {
    expect(countFlips(document.createElement('div'))).toEqual({ h: 0, v: 0 })
  })

  it('unmirrors only an odd count', () => {
    // An even count is already the right way round; reflecting it would break it.
    expect(unmirrorTransform({ h: 1, v: 0 })).toBe('scale(-1, 1)')
    expect(unmirrorTransform({ h: 0, v: 1 })).toBe('scale(1, -1)')
    expect(unmirrorTransform({ h: 1, v: 1 })).toBe('scale(-1, -1)')
    expect(unmirrorTransform({ h: 2, v: 0 })).toBeNull()
    expect(unmirrorTransform({ h: 0, v: 0 })).toBeNull()
    expect(unmirrorTransform({ h: 2, v: 3 })).toBe('scale(1, -1)')
  })

  it('reflects a text box inside a flipped ancestor back the right way', () => {
    const outer = document.createElement('div')
    outer.style.transform = 'scaleX(-1)'
    const box = document.createElement('div')
    box.setAttribute('data-rpv-text-content', '')
    outer.append(box)
    document.body.append(outer)
    unmirrorText(outer)
    expect(box.style.transform).toBe('scale(-1, 1)')
    expect(box.style.transformOrigin).toBe('center center')
  })

  it('leaves text alone when two flips cancel', () => {
    const outer = document.createElement('div')
    outer.style.transform = 'scaleX(-1)'
    const inner = document.createElement('div')
    inner.style.transform = 'scaleX(-1)'
    const box = document.createElement('div')
    box.setAttribute('data-rpv-text-content', '')
    inner.append(box)
    outer.append(inner)
    document.body.append(outer)
    unmirrorText(outer)
    expect(box.style.transform).toBe('')
  })

  it('leaves unflipped text alone', () => {
    const box = document.createElement('div')
    box.setAttribute('data-rpv-text-content', '')
    document.body.append(box)
    unmirrorText(box.parentElement as HTMLElement)
    expect(box.style.transform).toBe('')
  })
})

describe('5. triggers', () => {
  it('binds a click that stops at the trigger', () => {
    const root = makeRoot(['3'])
    const node = root.firstElementChild as HTMLElement
    const onTrigger = vi.fn()
    syncOverlay({
      root,
      state: emptyState({ visible: new Set(['3']) }),
      showAll: false,
      triggerIds: new Set(['3']),
      inkActive: false,
      onTrigger
    })
    node.click()
    expect(onTrigger).toHaveBeenCalledWith('3')
    expect(node.style.cursor).toBe('pointer')
  })

  it('keeps triggers isolated when the preview redraws a matching shape ID', () => {
    const playback = makeRoot(['3'])
    const preview = makeRoot(['3'])
    const onTrigger = vi.fn()
    const state = emptyState({ visible: new Set(['3']) })
    syncOverlay({ root: playback, state, showAll: false, triggerIds: new Set(['3']), inkActive: false, onTrigger })
    syncOverlay({ root: preview, state, showAll: true, triggerIds: new Set(), inkActive: false })
    ;(playback.firstElementChild as HTMLElement).click()
    ;(preview.firstElementChild as HTMLElement).click()
    expect(onTrigger).toHaveBeenCalledExactlyOnceWith('3')
  })

  it('does not fire while an ink tool owns the pointer', () => {
    // A stroke must land on the canvas, not on a button underneath it.
    const root = makeRoot(['3'])
    const node = root.firstElementChild as HTMLElement
    const onTrigger = vi.fn()
    syncOverlay({
      root,
      state: emptyState({ visible: new Set(['3']) }),
      showAll: false,
      triggerIds: new Set(['3']),
      inkActive: true,
      onTrigger
    })
    node.click()
    expect(onTrigger).not.toHaveBeenCalled()
  })

  it('fires again after the ink tool is put away', () => {
    // The listener reads the ink state at click time; closing over the value from the
    // pass that bound it would leave the trigger dead for the rest of the session.
    const root = makeRoot(['3'])
    const node = root.firstElementChild as HTMLElement
    const onTrigger = vi.fn()
    const base = { root, state: emptyState({ visible: new Set(['3']) }), showAll: false }
    syncOverlay({ ...base, triggerIds: new Set(['3']), inkActive: true, onTrigger })
    syncOverlay({ ...base, triggerIds: new Set(['3']), inkActive: false, onTrigger })
    node.click()
    expect(onTrigger).toHaveBeenCalledWith('3')
  })

  it('does not bind twice across passes', () => {
    const root = makeRoot(['3'])
    const node = root.firstElementChild as HTMLElement
    const onTrigger = vi.fn()
    const opts = {
      root,
      state: emptyState({ visible: new Set(['3']) }),
      showAll: false,
      triggerIds: new Set(['3']),
      inkActive: false,
      onTrigger
    }
    syncOverlay(opts)
    syncOverlay(opts)
    syncOverlay(opts)
    node.click()
    // One listener, one call: stacking them would advance the track three times.
    expect(onTrigger).toHaveBeenCalledTimes(1)
  })

  it('leaves a non-trigger node inert', () => {
    const root = makeRoot(['4'])
    const node = root.firstElementChild as HTMLElement
    const onTrigger = vi.fn()
    syncOverlay({
      root,
      state: emptyState({ visible: new Set(['4']) }),
      showAll: false,
      triggerIds: new Set(['3']),
      inkActive: false,
      onTrigger
    })
    node.click()
    expect(onTrigger).not.toHaveBeenCalled()
    expect(node.style.cursor).toBe('')
  })
})

describe('6. motion offsets compose', () => {
  it('appends a translation to an existing transform', () => {
    const node = document.createElement('div')
    node.style.transform = 'rotate(10deg)'
    applyOffset(node, { x: 12, y: -4 })
    expect(node.style.transform).toContain('rotate(10deg)')
    expect(node.style.transform).toContain('translate(12px, -4px)')
  })

  it('sets a translation when there is no other transform', () => {
    const node = document.createElement('div')
    applyOffset(node, { x: 5, y: 6 })
    expect(node.style.transform).toBe('translate(5px, 6px)')
  })

  it('clears everything on reset', () => {
    const node = document.createElement('div')
    node.style.visibility = 'hidden'
    node.style.animationName = 'pptx-fade'
    resetNode(node)
    expect(node.style.visibility).toBe('')
    expect(node.style.animationName).toBe('')
  })
})

describe('7. animation metadata comes from the raw OOXML the library returns', () => {
  /**
   * The whole reason the animation engine survives the swap: react-pptx hands back the
   * original <p:timing> and <p:transition> as strings, and the existing parser already
   * understands them. Nothing is reimplemented, so the two renderers cannot disagree
   * about what a step is.
   */
  const NS =
    'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" ' +
    'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"'
  const size = { width: 1280, height: 720 }

  it('reads a transition out of the source XML', () => {
    const timing = timingFromSourceXml(
      '<p:transition ' + NS + '><p:fade/></p:transition>',
      undefined,
      size
    )
    expect(timing.transition).toBeDefined()
    expect(timing.steps).toEqual([])
  })

  it('returns empty steps for a slide with no timing', () => {
    // An ordinary static slide, not an error.
    const timing = timingFromSourceXml(undefined, undefined, size)
    expect(timing.steps).toEqual([])
    expect(timing.triggers).toEqual({})
    expect(timing.transition).toBeUndefined()
  })

  it('survives malformed XML instead of throwing', () => {
    const timing = timingFromSourceXml('<p:transition', '<p:timing', size)
    expect(timing.steps).toEqual([])
  })

  it('parses a real main sequence', () => {
    // A click group is delimited by nodeType="clickEffect", not by nesting depth;
    // without it the parser finds no steps at all.
    const timingXml =
      '<p:timing ' + NS + '><p:tnLst><p:par>' +
      '<p:cTn id="1" dur="indefinite" nodeType="tmRoot"><p:childTnLst>' +
      '<p:seq concurrent="1" nextAc="seek"><p:cTn id="2" dur="indefinite" nodeType="mainSeq">' +
      '<p:childTnLst>' +
      '<p:par><p:cTn id="3" presetID="1" presetClass="entr" fill="hold" nodeType="clickEffect">' +
      '<p:stCondLst><p:cond delay="0"/></p:stCondLst><p:childTnLst>' +
      '<p:par><p:cTn id="4" presetID="10" presetClass="entr" fill="hold" nodeType="withEffect">' +
      '<p:stCondLst><p:cond delay="0"/></p:stCondLst><p:childTnLst>' +
      '<p:set><p:cBhvr><p:cTn id="5" dur="1" fill="hold">' +
      '<p:stCondLst><p:cond delay="0"/></p:stCondLst></p:cTn>' +
      '<p:tgtEl><p:spTgt spid="7"/></p:tgtEl>' +
      '<p:attrNameLst><p:attrName>style.visibility</p:attrName></p:attrNameLst>' +
      '</p:cBhvr><p:to><p:strVal val="visible"/></p:to></p:set>' +
      '</p:childTnLst></p:cTn></p:par>' +
      '</p:childTnLst></p:cTn></p:par>' +
      '</p:childTnLst></p:cTn></p:seq>' +
      '</p:childTnLst></p:cTn></p:par></p:tnLst></p:timing>'
    const timing = timingFromSourceXml(undefined, timingXml, size)
    expect(timing.steps.length).toBeGreaterThan(0)
    const targets = timing.steps.flatMap((s) => s.effects.map((e) => e.targetId))
    expect(targets).toContain('7')
  })
})
