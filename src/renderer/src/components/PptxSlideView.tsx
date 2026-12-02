import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type {
  AnimationEffect,
  AnimationStep,
  HyperlinkAction,
  SlideElement,
  SlideModel,
  StepState,
  TriggerTrack
} from '../lib/pptx/types'
import { evaluateStep } from '../lib/pptx/animations'
import { syncOverlay, unmirrorText } from '../lib/pptx/rpv-overlay'
import type { HighlightScanner, HighlightRun } from '../lib/pptx/highlight-scan'
import { ReactPptxViewer, type ParsedPresentation } from '@extend-ai/react-pptx'
import { createSampler, easeProgress, pointAt, releaseSampler } from '../lib/pptx/motion-path'
import { PptxElement } from './PptxElement'

interface PptxSlideViewProps {
  slide: SlideModel
  /** Current click step. 0 is the slide as authored. */
  step: number
  /** Preview mode shows the finished slide, ignoring steps. */
  showAll?: boolean
  /** Fit the slide into the parent box by scaling it. */
  fit?: boolean
  /**
   * Explicit scale, bypassing measurement.
   *
   * A thumbnail knows its own width, so measuring would only add a layout round
   * trip and risk a zero-size first pass that renders blank.
   */
  fixedScale?: number
  /** How many steps of each trigger track have run. */
  triggerProgress?: Record<string, number>
  /** Called when the audience clicks a trigger button. */
  onTrigger?: (triggerId: string) => void
  /** True when the ink tool is active, so triggers must not swallow the click. */
  inkActive?: boolean
  /**
   * Navigate to a slide by index, for a shape carrying a hyperlink.
   *
   * Optional: a thumbnail or a preview has nowhere to navigate to, and a link there must
   * be inert rather than moving a deck nobody is presenting.
   */
  onNavigateSlide?: (index: number) => void
  /** Follow a hyperlink's built-in action: next, previous, first, last. */
  onNavigateAction?: (action: HyperlinkAction) => void
  /** Open an external address. */
  onOpenUrl?: (url: string) => void
  onDoubleClick?: () => void
  /**
   * Which renderer draws this slide.
   *
   * Defaults to the native engine. The react-pptx path exists so the two can be put
   * side by side on the same page: the native engine carries a dozen fixes the library
   * does not have, and the library handles some geometry the native one does not, so
   * neither can be dropped until a real deck has been compared page by page.
   */
  engine?: 'native' | 'react-pptx'
  /**
   * The parsed presentation, required by the react-pptx engine.
   *
   * Passed in rather than loaded here because parsing is a per-deck cost: a thumbnail
   * strip would otherwise re-parse the whole archive once per slide.
   */
  presentation?: ParsedPresentation
  /**
   * Reads run-level highlights for this slide, which the library does not parse.
   *
   * Passed as a scanner rather than as a list because the deck is scanned lazily: a
   * 62-page deck should not pay for every slide part before the first paint.
   */
  highlights?: HighlightScanner
  /**
   * Per-slide animation metadata recovered from the library's raw OOXML.
   *
   * Either one slide's entry or the whole deck's, because a caller holding the deck
   * array would otherwise have to index it at every call site.
   */
  timing?:
    | {
        steps: AnimationStep[]
        triggers: Record<string, TriggerTrack>
      }
    | Array<{
        steps: AnimationStep[]
        triggers: Record<string, TriggerTrack>
      }>
}

/**
 * Renders one slide at its authored size and, when asked to fit, scales it into the
 * available box.
 *
 * The inner tree always uses the slide's own logical size and a single transform
 * scales the whole thing. That keeps every element's proportions locked, so text
 * never reflows differently between the thumbnail, the preview and a 4K projector.
 */
export function PptxSlideView({
  slide,
  step,
  showAll = false,
  fit = false,
  fixedScale,
  triggerProgress,
  onTrigger,
  inkActive = false,
  onNavigateSlide,
  onNavigateAction,
  onOpenUrl,
  onDoubleClick,
  engine = 'native',
  presentation,
  timing,
  highlights
}: PptxSlideViewProps) {
  const holderRef = useRef<HTMLDivElement | null>(null)
  const [scale, setScale] = useState(1)
  const [animating, setAnimating] = useState<Map<string, AnimationEffect>>(new Map())
  /** Accumulated translation per shape, so successive paths chain from each other. */
  const [offsets, setOffsets] = useState<Map<string, { x: number; y: number }>>(new Map())
  const rafRef = useRef<number | null>(null)

  const state: StepState = useMemo(() => {
    if (showAll) {
      return {
        visible: new Set<string>(),
        entering: new Map(),
        leaving: new Map(),
        moving: new Map(),
        hiddenParagraphs: new Map()
      }
    }
    return evaluateStep(slide.steps, step, { triggers: slide.triggers, triggerProgress })
  }, [slide, step, showAll, triggerProgress])

  const animatedIds = useMemo(() => {
    const ids = new Set<string>()
    for (const s of slide.steps) for (const e of s.effects) ids.add(e.targetId)
    for (const track of Object.values(slide.triggers)) {
      for (const s of track.steps) for (const e of s.effects) ids.add(e.targetId)
    }
    return ids
  }, [slide])

  const triggerIds = useMemo(() => new Set(Object.keys(slide.triggers)), [slide])

  // Fit: measure the holder and scale the fixed-size slide into it. Measuring the
  // holder (not the slide) keeps this a one-way dependency, so it cannot feed back
  // into its own layout the way an earlier version did.
  useLayoutEffect(() => {
    if (fixedScale !== undefined) {
      setScale(fixedScale)
      return
    }
    if (!fit) {
      setScale(1)
      return
    }
    const holder = holderRef.current
    if (!holder) return
    const measure = (): void => {
      // clientWidth/Height, not getBoundingClientRect: the incoming layer can be mid
      // animation, and pptx-tr-zoom-in starts at scale(0.82). getBoundingClientRect
      // reports the transformed box, so measuring during the animation would compute a
      // scale from a shrunken rectangle and settle on the wrong value.
      const width = holder.clientWidth
      const height = holder.clientHeight
      if (width < 8 || height < 8) return
      const next = Math.min(width / slide.size.width, height / slide.size.height)
      setScale(next > 0 ? next : 1)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(holder)
    return () => observer.disconnect()
  }, [fit, fixedScale, slide.size.width, slide.size.height])

  // Play the effects belonging to the step just reached, then clear them so a
  // re-render does not replay an animation the audience already saw.
  useEffect(() => {
    if (showAll) {
      setAnimating(new Map())
      return
    }
    const next = new Map<string, AnimationEffect>()
    for (const [id, effect] of state.entering) next.set(id, effect)
    for (const [id, effect] of state.leaving) next.set(id, effect)
    setAnimating(next)
    if (next.size === 0) return
    const longest = Math.max(...Array.from(next.values()).map((e) => e.delay + e.duration))
    const timer = window.setTimeout(() => setAnimating(new Map()), longest + 60)
    return () => window.clearTimeout(timer)
  }, [state, showAll, step])

  /**
   * Drive motion paths with requestAnimationFrame.
   *
   * The path is sampled through an offscreen SVGPathElement, so curves follow their
   * real geometry rather than a polyline approximation. Progress is absolute per
   * step: landing on a step sets the final offset, which is what makes rewinding
   * land exactly where the shape started.
   */
  useEffect(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current)
      rafRef.current = null
    }
    if (showAll || state.moving.size === 0) return

    const targets = Array.from(state.moving.values()).filter((effect) => effect.motion)
    if (targets.length === 0) return

    const samplers = new Map<string, SVGPathElement>()
    for (const effect of targets) {
      const sampler = createSampler(effect.motion!.d)
      if (sampler) samplers.set(effect.targetId, sampler)
    }

    const started = performance.now()
    const total = Math.max(...targets.map((e) => e.delay + e.duration))

    const frame = (now: number): void => {
      const elapsed = now - started
      const next = new Map<string, { x: number; y: number }>()
      for (const effect of targets) {
        const sampler = samplers.get(effect.targetId)
        if (!sampler) continue
        const local = Math.max(0, elapsed - effect.delay)
        const raw = effect.duration > 0 ? Math.min(1, local / effect.duration) : 1
        const eased = easeProgress(raw, effect.motion!.accel ?? 0, effect.motion!.decel ?? 0)
        const point = pointAt(sampler, eased)
        next.set(effect.targetId, point)
      }
      setOffsets(next)
      if (elapsed < total) {
        rafRef.current = requestAnimationFrame(frame)
      } else {
        rafRef.current = null
      }
    }

    rafRef.current = requestAnimationFrame(frame)

    return () => {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current)
        rafRef.current = null
      }
      for (const sampler of samplers.values()) releaseSampler(sampler)
    }
  }, [state.moving, showAll])

  // Leaving a step that had motion must reset the offsets, otherwise a shape stays
  // where the path left it after the presenter rewinds.
  useEffect(() => {
    if (state.moving.size === 0) setOffsets(new Map())
  }, [state.moving.size, step])

  const isVisible = (id: string): boolean => {
    if (showAll) return true
    if (!animatedIds.has(id)) return true
    return state.visible.has(id)
  }

  const handleTrigger = (id: string): void => {
    if (inkActive) return
    if (!triggerIds.has(id)) return
    onTrigger?.(id)
  }

  // The react-pptx branch returns before any of the native tree is constructed, so the
  // native path is untouched when the other engine is selected.
  if (engine === 'react-pptx') {
    return (
      <ReactPptxSlide
        slide={slide}
        presentation={presentation}
        timing={Array.isArray(timing) ? timing[slide.index] : timing}
        highlights={highlights}
        step={step}
        showAll={showAll}
        triggerProgress={triggerProgress}
        onTrigger={onTrigger}
        inkActive={inkActive}
        onNavigateSlide={onNavigateSlide}
        onDoubleClick={onDoubleClick}
      />
    )
  }

  return (
    <div className="pptx-stage" ref={holderRef}>
      <div
        className="pptx-scale"
        style={{
          width: slide.size.width,
          height: slide.size.height,
          transform: 'scale(' + scale + ')'
        }}
      >
        <div
          className="pptx-slide"
          data-testid="pptx-slide"
          data-role={fixedScale === undefined ? 'stage' : 'thumb'}
          onDoubleClick={onDoubleClick}
          role="presentation"
          style={{
            width: slide.size.width,
            height: slide.size.height,
            background: paintToCss(slide.background)
          }}
        >
          {slide.elements.map((element) => (
            <PptxElement
              key={element.id || String(element.rect.x) + '-' + String(element.rect.y)}
              element={element}
              visible={isVisible(element.id)}
              animation={animating.get(element.id)}
              offset={offsets.get(element.id)}
              hiddenParagraphs={state.hiddenParagraphs.get(element.id)}
              showAll={showAll}
              isTrigger={triggerIds.has(element.id)}
              onTrigger={handleTrigger}
              onNavigateSlide={onNavigateSlide}
              onNavigateAction={onNavigateAction}
              onOpenUrl={onOpenUrl}
              inkActive={inkActive}
            />
          ))}
        </div>
      </div>
    </div>
  )
}

/**
 * The same slide, drawn by react-pptx, with Luoying's animation engine layered on top.
 *
 * The library renders geometry and text and knows nothing about click steps; the native
 * engine computes the step state and knows nothing about drawing the library's way. This
 * component is the seam: it feeds the library the presentation, then applies the state
 * that evaluateStep produced to the nodes the library emitted.
 *
 * The join key is data-rpv-node-id, which carries the OOXML shape id — the same id the
 * animation targets. The documented "data-rpv-source-id" and "data-rpv-text-body" are
 * not written by the shipped build, so the overlay uses the names the bundle actually
 * uses; a selector on a name that never appears finds nothing and fails silently.
 */
function ReactPptxSlide({
  slide,
  presentation,
  timing,
  step,
  showAll,
  triggerProgress,
  onTrigger,
  inkActive,
  onNavigateSlide,
  onDoubleClick,
  highlights
}: {
  slide: SlideModel
  presentation?: ParsedPresentation
  timing?: { steps: AnimationStep[]; triggers: Record<string, TriggerTrack> }
  highlights?: HighlightScanner
  step: number
  showAll: boolean
  triggerProgress?: Record<string, number>
  onTrigger?: (triggerId: string) => void
  inkActive: boolean
  onNavigateSlide?: (index: number) => void
  onDoubleClick?: () => void
}): React.JSX.Element {
  const rootRef = useRef<HTMLDivElement | null>(null)
  const [ready, setReady] = useState(false)
  const [runHighlights, setRunHighlights] = useState<HighlightRun[]>([])

  // The library does not parse a:highlight, so the slide part is scanned for it. This is
  // what stops page 44's white-on-highlight answer from being white on white.
  useEffect(() => {
    if (!highlights) return
    let cancelled = false
    void highlights.highlightsFor(slide.index).then((found) => {
      if (!cancelled) setRunHighlights(found)
    })
    return () => {
      cancelled = true
    }
  }, [highlights, slide.index])

  // The step state is computed by the native engine, so both renderers agree on what a
  // step means. Falling back to the slide's own steps keeps this working even when the
  // caller did not supply timing from the library's sourceXml.
  const steps = timing?.steps ?? slide.steps
  const triggers = timing?.triggers ?? slide.triggers
  const triggerIds = useMemo(() => new Set(Object.keys(triggers)), [triggers])

  const state: StepState = useMemo(() => {
    if (showAll) {
      return {
        visible: new Set<string>(),
        entering: new Map(),
        leaving: new Map(),
        moving: new Map(),
        hiddenParagraphs: new Map()
      }
    }
    return evaluateStep(steps, step, { triggers, triggerProgress })
  }, [steps, step, triggers, triggerProgress, showAll])

  // Apply the step whenever it changes, and whenever the library finishes rendering a
  // slide: the two events are independent, and syncing on only one leaves a step applied
  // to nodes that have since been replaced.
  useLayoutEffect(() => {
    const root = rootRef.current
    if (!root) return
    syncOverlay({
      root,
      state,
      showAll,
      triggerIds,
      inkActive,
      onTrigger,
      highlights: runHighlights
    })
    unmirrorText(root)
  }, [state, showAll, triggerIds, inkActive, onTrigger, ready, step, runHighlights])

  if (!presentation) {
    // No parsed deck: nothing can be drawn. Saying so beats an empty white box that
    // looks like a blank slide.
    return (
      <div className="pptx-stage" data-testid="pptx-slide-rpv-missing">
        <div className="pptx-rpv-empty">未提供 react-pptx 演示文稿</div>
      </div>
    )
  }

  return (
    <div
      className="pptx-stage pptx-rpv-stage"
      data-testid="pptx-slide-rpv"
      onDoubleClick={onDoubleClick}
      ref={rootRef}
    >
      <ReactPptxViewer
        source={presentation}
        mode="slide"
        zoom="fit-page"
        slideIndex={slide.index}
        showThumbnails={false}
        showToolbar={false}
        showSlideLabels={false}
        onSlideChange={(index: number) => onNavigateSlide?.(index)}
        onViewportReady={() => setReady(true)}
        /*
          Font mapping for a Chinese deck.

          These only matter when the deck names a face this machine does not have. The
          library's own stack already handles the Latin side well — Times New Roman falls
          through to Tinos, Calibri to Carlito, and so on — and it keeps the CJK families
          intact, which is the part that decides where a line breaks.

          Note what is deliberately NOT here: useOfficeFallbacks is left at its default
          (on). Turning it off would drop "Noto Serif CJK SC" from the SimSun stack, and a
          serif Chinese face falling through to a sans one is a different set of advance
          widths — exactly the class of change that made 判 wrap early on page 44. The
          5.6 MB this task saves comes from the duplicate copy in public/, not from
          disabling the fallback stacks.
        */
        fonts={{
          fallbacks: {
            宋体: ['SimSun', 'NSimSun'],
            楷体: ['KaiTi', 'FangSong'],
            仿宋: ['FangSong', 'FangSong_GB2312', 'SimSun'],
            黑体: ['SimHei', 'Microsoft YaHei'],
            微软雅黑: ['Microsoft YaHei', 'PingFang SC'],
            方正中等线简体: ['SimSun', 'Microsoft YaHei'],
            'Times New Roman': ['Times New Roman', 'Tinos', 'SimSun']
          }
        }}
        // The ink layer owns the pointer while a tool is active, so the viewer must not
        // treat a stroke as a click on a link underneath it.
        style={inkActive ? { pointerEvents: 'none' } : undefined}
      />
    </div>
  )
}

/** A colour with an alpha folded in, as CSS rgba(). */
function withAlpha(color: string, alpha: number | undefined): string {
  // Fully opaque needs no rgba: leaving the hex alone keeps the common case unchanged
  // and the value short. Only a real transparency is worth converting.
  if (alpha === undefined || alpha >= 1) return color
  const hex = /^#([0-9a-f]{6})$/i.exec(color)
  if (!hex) return color
  const value = parseInt(hex[1], 16)
  return (
    'rgba(' +
    ((value >> 16) & 255) +
    ', ' +
    ((value >> 8) & 255) +
    ', ' +
    (value & 255) +
    ', ' +
    alpha +
    ')'
  )
}

/**
 * Turn a background paint into a CSS value.
 *
 * A slide background is usually opaque, but it can carry alpha and a gradient's stops
 * certainly can. Ignoring it here drew a translucent background as solid, which hides
 * whatever the deck meant to show through.
 */
export function paintToCss(paint: SlideModel['background']): string {
  if (!paint) return '#ffffff'
  if (paint.kind === 'solid') return withAlpha(paint.color ?? '#ffffff', paint.alpha)
  if (paint.kind === 'gradient' && paint.stops && paint.stops.length >= 2) {
    const angle = paint.angle ?? 90
    const stops = paint.stops
      .map((s) => withAlpha(s.color, s.alpha) + ' ' + Math.round(s.offset * 100) + '%')
      .join(', ')
    return 'linear-gradient(' + angle + 'deg, ' + stops + ')'
  }
  if (paint.kind === 'image' && paint.imageRef) return 'url("' + paint.imageRef + '")'
  return '#ffffff'
}

export type { SlideElement, TriggerTrack }