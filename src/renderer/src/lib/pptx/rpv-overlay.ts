/**
 * Puts Luoying's own animation engine on top of react-pptx's rendering.
 *
 * react-pptx draws a slide as static markup: it has no notion of a click step, a
 * trigger, or a partially revealed text box. Luoying's engine already computes all of
 * that from the raw OOXML (animations.ts / evaluateStep), so the two are joined here:
 * the library renders the geometry and the text, and this module hides, shows and
 * animates the nodes it produced.
 *
 * Everything below works off the attributes react-pptx actually emits. They were read
 * off the shipped bundle rather than from documentation, because the documented names
 * do not all exist:
 *
 *   data-rpv-node-id         a node's id — this is the join key, NOT "data-rpv-source-id"
 *   data-rpv-text-paragraph  a paragraph index inside a text box (0-based)
 *   data-rpv-text-content    the box wrapping those paragraphs — NOT "data-rpv-text-body"
 *
 * The difference matters: a selector built on a name that is never written returns an
 * empty list, and an overlay that finds nothing fails silently, looking exactly like a
 * slide with no animations.
 */

import type { AnimationEffect, StepState } from './types'
import { applyHighlights, type HighlightRun } from './highlight-scan'

/** The attribute react-pptx writes a node id into. */
export const NODE_ID_ATTR = 'data-rpv-node-id'
/** The attribute react-pptx writes a paragraph index into. */
export const PARAGRAPH_ATTR = 'data-rpv-text-paragraph'
/** The wrapper react-pptx puts around a text box's paragraphs. */
export const TEXT_CONTENT_ATTR = 'data-rpv-text-content'

/**
 * The CSS animation for an effect, or null when the effect is not a CSS one.
 *
 * The keyframes are the ones pptx.css defines. Motion is null because a path is driven by
 * requestAnimationFrame, not by a keyframe.
 */
export function animationNameFor(effect: AnimationEffect): string | null {
  if (effect.preset === 'path') return null
  const prefix = effect.kind === 'exit' ? 'pptx-exit-' : 'pptx-'
  switch (effect.preset) {
    case 'appear':
      return effect.kind === 'exit' ? 'pptx-exit-fade' : 'pptx-appear'
    case 'fade':
      return prefix + 'fade'
    case 'fly':
      return prefix + 'fly-' + (effect.direction ?? 'left')
    case 'wipe':
      return prefix + 'wipe-' + (effect.direction ?? 'left')
    case 'zoom':
      return prefix + 'zoom'
    case 'spin':
      return prefix + 'spin'
    case 'pulse':
      return 'pptx-pulse'
    default:
      return null
  }
}

/** Inline style for one effect. */
export function animationStyle(effect: AnimationEffect): Record<string, string> {
  const name = animationNameFor(effect)
  if (!name) return {}
  return {
    animationName: name,
    animationDuration: (effect.duration > 0 ? effect.duration : 400) + 'ms',
    animationDelay: (effect.delay > 0 ? effect.delay : 0) + 'ms',
    // forwards holds the final frame; without it the element snaps back to its
    // pre-animation opacity the instant the animation ends.
    animationFillMode: 'forwards',
    animationTimingFunction: 'ease-out'
  }
}

/**
 * The paragraph indices an effect hides on one shape.
 *
 * The ranges are inclusive on both ends, which is what animations.ts produces from
 * pRg@st / pRg@end and what the native TextBlock compares against.
 */
export function isParagraphHidden(
  ranges: Array<{ start: number; end: number }> | undefined,
  index: number
): boolean {
  if (!ranges || ranges.length === 0) return false
  return ranges.some((range) => index >= range.start && index <= range.end)
}

/**
 * How many mirrors an element sits inside.
 *
 * PowerPoint's flipH/flipV mirror a shape's geometry, not its glyphs: a flipped group
 * still shows its text the right way round. react-pptx implements the flip as a CSS
 * scale on the node, which mirrors every character inside it — the reason a question
 * mark inside a flipped group came out as "؟".
 *
 * Counting is what makes this correct rather than merely better: two nested flips
 * cancel, so only an odd total needs unmirroring, and a rule that fired on the first
 * scaleX(-1) it met would unmirror the text of a double-flipped group back into
 * mirror image.
 */
export function countFlips(element: Element | null): { h: number; v: number } {
  let h = 0
  let v = 0
  let node: Element | null = element
  while (node) {
    const transform = readTransform(node)
    if (transform) {
      // Both spellings occur: scaleX(-1) / scaleY(-1), and the two-argument scale(a, b)
      // that a browser reports from getComputedStyle. Matching only the first left a
      // scale(-1, -1) counted as no flip at all.
      if (/scaleX\(\s*-/.test(transform)) h++
      if (/scaleY\(\s*-/.test(transform)) v++
      const pair = /scale\(\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*\)/.exec(transform)
      if (pair) {
        if (pair[1].startsWith('-')) h++
        if (pair[2].startsWith('-')) v++
      } else {
        // A one-argument scale(s) is uniform: it flips both axes. Browsers normalise
        // scale(-1, -1) to exactly this form, so ignoring it would miss a full flip.
        const uniform = /scale\(\s*(-?[\d.]+)\s*\)/.exec(transform)
        if (uniform && uniform[1].startsWith('-')) {
          h++
          v++
        }
      }
    }
    node = node.parentElement
  }
  return { h, v }
}

/**
 * A node's transform, as written.
 *
 * The raw style attribute is read first because a browser normalises the parsed value:
 * setting "scale(-1, -1)" and reading style.transform back yields "scale(-1)", which
 * loses the axis information this function exists to recover.
 */
function readTransform(node: Element): string {
  const attr = node.getAttribute?.('style') ?? ''
  const declared = /transform\s*:\s*([^;]+)/i.exec(attr)
  if (declared) return declared[1].trim()
  const inline = (node as HTMLElement).style?.transform
  if (inline) return inline
  const view = node.ownerDocument?.defaultView
  if (!view) return ''
  try {
    return view.getComputedStyle(node as HTMLElement).transform || ''
  } catch {
    return ''
  }
}

/**
 * The transform that cancels an odd number of flips, or null when there is nothing
 * to cancel.
 *
 * The origin has to be the centre: any other origin would translate the text as well
 * as unmirror it.
 */
export function unmirrorTransform(flips: { h: number; v: number }): string | null {
  const sx = flips.h % 2 === 1 ? -1 : 1
  const sy = flips.v % 2 === 1 ? -1 : 1
  if (sx === 1 && sy === 1) return null
  return 'scale(' + sx + ', ' + sy + ')'
}

/** Everything one synchronisation pass needs. */
export interface OverlayOptions {
  /** The container react-pptx handed to onViewportReady. */
  root: HTMLElement | null
  /** The computed state for the current step. */
  state: StepState
  /** True in a preview: every node visible, nothing animating. */
  showAll: boolean
  /** Shape ids that start a trigger track. */
  triggerIds: Set<string>
  /** Only shapes with a visibility effect are governed by state.visible. */
  visibilityTargets?: ReadonlySet<string>
  /** True while an ink tool owns the pointer. */
  inkActive: boolean
  /** Called when the audience clicks a trigger button. */
  onTrigger?: (triggerId: string) => void
  /** Translation already applied per node by a motion path, in px. */
  offsets?: Map<string, { x: number; y: number }>
  /** Shapes that should carry a pointer cursor because they are links or triggers. */
  linkedIds?: Set<string>
  /**
   * Run-level highlights for this slide.
   *
   * The library does not parse a:highlight, so white text on a highlight renders white on
   * white. These are read from the slide part and painted onto the spans here.
   */
  highlights?: readonly HighlightRun[]
}

/**
 * The most recent synchronisation options.
 *
 * A listener is bound once but must read the current ink state and trigger callback on
 * every click; closing over the options object from the pass that bound it would keep
 * calling the first render's callback forever.
 */
const currentByRoot = new WeakMap<HTMLElement, OverlayOptions>()

/** CSS.escape, with a fallback for a runtime that lacks it. */
function escapeId(id: string): string {
  const css = (globalThis as { CSS?: { escape?: (value: string) => string } }).CSS
  if (css && typeof css.escape === 'function') return css.escape(id)
  return id.replace(/["\\]/g, '\\$&')
}

/** Every rendered node for one slide shape id. */
export function nodesFor(root: HTMLElement, id: string): HTMLElement[] {
  if (!root || !id) return []
  return Array.from(root.querySelectorAll<HTMLElement>('[' + NODE_ID_ATTR + '="' + escapeId(id) + '"]'))
}

/** Every paragraph element of one text node, keyed by its index. */
export function paragraphsFor(node: HTMLElement): HTMLElement[] {
  return Array.from(node.querySelectorAll<HTMLElement>('[' + PARAGRAPH_ATTR + ']'))
}

/** Clear the animation and visibility a previous step put on a node. */
export function resetNode(node: HTMLElement): void {
  node.style.visibility = ''
  node.style.animationName = ''
  node.style.animationDuration = ''
  node.style.animationDelay = ''
  node.style.animationFillMode = ''
  node.style.animationTimingFunction = ''
  for (const paragraph of paragraphsFor(node)) paragraph.style.visibility = ''
}

/**
 * Apply one step to the rendered DOM.
 *
 * Pure with respect to its inputs apart from the DOM it is handed: it reads the state
 * and writes styles, and never consults the slide model. That is what lets the native
 * renderer and this overlay be driven by the exact same evaluateStep result.
 */
export function syncOverlay(options: OverlayOptions): void {
  const { root, state, showAll } = options
  if (!root) return
  currentByRoot.set(root, options)

  const rootNode = root as HTMLElement
  const all = Array.from(rootNode.querySelectorAll<HTMLElement>('[' + NODE_ID_ATTR + ']'))

  for (const node of all) {
    const id = node.getAttribute(NODE_ID_ATTR) ?? ''
    if (!id) continue

    // Static shapes are absent from evaluateStep's visible set, not authored as hidden.
    const visible = showAll || !options.visibilityTargets?.has(id) || state.visible.has(id)
    resetNode(node)

    if (!visible) {
      node.style.visibility = 'hidden'
      continue
    }

    if (showAll) continue

    // A partially revealed text box keeps its frame and hides only the paragraphs the
    // current step has not reached yet.
    const ranges = state.hiddenParagraphs.get(id)
    if (ranges) {
      for (const paragraph of paragraphsFor(node)) {
        const index = Number(paragraph.getAttribute(PARAGRAPH_ATTR))
        if (!Number.isFinite(index)) continue
        if (isParagraphHidden(ranges, index)) paragraph.style.visibility = 'hidden'
      }
    }

    const effect = state.entering.get(id) ?? state.leaving.get(id)
    if (effect) applyAnimation(node, effect)

    const offset = options.offsets?.get(id)
    if (offset) applyOffset(node, offset)

    const linked = options.linkedIds?.has(id) ?? false
    if (linked || options.triggerIds.has(id) || node.matches('a[href], [role="link"]')) {
      node.style.cursor = 'pointer'
    } else {
      node.style.cursor = ''
    }

    bindTrigger(node, id, options)
  }

  // Run-level highlights belong to the text, not to any one node's step, so they are
  // applied once per sync rather than inside the per-node loop. The library does not parse
  // a:highlight at all, and a white run on a grey highlight renders as nothing — page 44's
  // "考向 2" badge was invisible for exactly this reason.
  if (options.highlights?.length) applyHighlights(rootNode, options.highlights)

  // Script size is a property of the run, like a highlight, and the library gets it wrong
  // for any run that states its own size. Guarded by an attribute so repeated syncs do not
  // compound the shrink.
  scaleScriptRuns(rootNode)
}

/** Apply an effect's CSS animation without losing an existing transform. */
function applyAnimation(node: HTMLElement, effect: AnimationEffect): void {
  const style = animationStyle(effect)
  for (const [key, value] of Object.entries(style)) {
    ;(node.style as unknown as Record<string, string>)[key] = value
  }
}

/** Apply a motion-path translation, composing with any transform already present. */
export function applyOffset(node: HTMLElement, offset: { x: number; y: number }): void {
  const base = node.style.transform || ''
  const translate = 'translate(' + offset.x + 'px, ' + offset.y + 'px)'
  node.style.transform = base ? base + ' ' + translate : translate
}

/**
 * Bind a click handler to a trigger button, once.
 *
 * The handler is stored on the element rather than tracked in a map so that a node
 * re-rendered by the library starts clean, and so that two synchronisation passes
 * cannot stack two listeners and fire a track twice per click.
 */
export function bindTrigger(node: HTMLElement, id: string, options: OverlayOptions): void {
  const { root } = options
  if (!root || !options.triggerIds.has(id)) return

  const bound = node as HTMLElement & { rpvTriggerBound?: boolean }
  if (bound.rpvTriggerBound) return
  bound.rpvTriggerBound = true
  node.addEventListener('click', (event) => {
    // While an ink tool owns the pointer the stroke must land on the canvas, not on a
    // button underneath it. Read at click time, not bind time: the tool can be picked up
    // after this listener was attached.
    const current = currentByRoot.get(root)
    if (!current?.onTrigger || current.inkActive || !current.triggerIds.has(id)) return
    event.stopPropagation()
    event.preventDefault()
    current.onTrigger(id)
  })
}

/**
 * Undo the mirror react-pptx's CSS flip puts on text.
 *
 * Only text is touched: the geometry is supposed to be mirrored, and correcting it
 * would move the shape instead of the glyphs.
 */
export function unmirrorText(root: HTMLElement): void {
  const boxes = Array.from(root.querySelectorAll<HTMLElement>('[' + TEXT_CONTENT_ATTR + ']'))
  for (const box of boxes) {
    const flips = countFlips(box)
    const transform = unmirrorTransform(flips)
    if (transform) {
      box.style.transform = transform
      box.style.transformOrigin = 'center center'
    } else {
      box.style.transform = ''
      box.style.transformOrigin = ''
    }
  }
}

/** Marks a run whose script size has already been corrected. */
const SCRIPT_SCALED_ATTR = 'data-luocast-script-scaled'

/**
 * The factor a superscript or subscript is drawn at, relative to its own run size.
 *
 * PowerPoint's own figure is about two thirds; 0.68 is the value that makes a 28pt run's
 * superscript measure the same width as the authored one in the reference deck.
 */
export const SCRIPT_SCALE = 0.68

/**
 * Shrink superscripts and subscripts that the library left at full size.
 *
 * The library intends to do this itself, but the line is
 * `span.style.fontSize = span.style.fontSize || '0.75em'` and it runs *after* the run's own
 * size has been written, so the left operand is always truthy and the fallback never
 * applies. Every scripted run that states a size — which is most of them — renders at full
 * height instead of raised or lowered small text.
 *
 * The width cost is what makes this visible: "¹⁵N" set at full size is about a character
 * wider than it should be, which pushed 验， onto the next line on page 57 and 判 on page 44,
 * taking the bracket row and the red answer letter with it.
 *
 * The size is read back rather than assumed, because a run may inherit its size from the
 * paragraph instead of stating one.
 */
export function scaleScriptRuns(root: HTMLElement): void {
  const spans = Array.from(root.querySelectorAll<HTMLElement>('span'))
  for (const span of spans) {
    const align = span.style.verticalAlign
    if (align !== 'super' && align !== 'sub') continue
    if (span.getAttribute(SCRIPT_SCALED_ATTR) === '1') continue

    const raw = span.style.fontSize.trim()
    const unit = raw.endsWith('pt') ? 'pt' : raw.endsWith('px') ? 'px' : null

    // Only absolute units are ours to correct. An em here means the library's own 0.75em
    // fallback did apply — there was nothing for its || to short-circuit on — so the run is
    // already small and scaling it again would halve it. Scaling by unit-blind parseFloat
    // was worse still: 0.75em parses as the number 0.75 and was rewritten as "0.51px",
    // which is not a smaller superscript but an invisible one.
    const current = unit === null ? Number.NaN : Number.parseFloat(raw)
    if (unit === null || !Number.isFinite(current) || current <= 0) {
      span.setAttribute(SCRIPT_SCALED_ATTR, '1')
      continue
    }

    span.style.fontSize = current * SCRIPT_SCALE + unit
    // A raised run must not add to the line box, or correcting the size would trade a
    // wrapped line for a taller paragraph.
    span.style.lineHeight = '0'
    span.setAttribute(SCRIPT_SCALED_ATTR, '1')
  }
}