import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type {
  AnimationStep,
  HyperlinkAction,
  SlideModel,
  StepState,
  TriggerTrack
} from '../lib/pptx/types'
import { evaluateStep } from '../lib/pptx/animations'
import { syncOverlay, unmirrorText } from '../lib/pptx/rpv-overlay'
import type { HighlightScanner, HighlightRun } from '../lib/pptx/highlight-scan'
import { ReactPptxViewer, type ParsedPresentation } from '@extend-ai/react-pptx'

interface PptxSlideViewProps {
  slide: SlideModel
  /** Current click step. 0 is the slide as authored. */
  step: number
  /** Preview mode shows the finished slide, ignoring steps. */
  showAll?: boolean
  /** Accepted for call-site compatibility; the library owns fitting now. */
  fit?: boolean
  /** Accepted for call-site compatibility; the library owns fitting now. */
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
   * The parsed presentation.
   *
   * Required in practice: without it there is nothing to draw. It stays optional so a
   * missing deck shows a message rather than throwing during render.
   */
  presentation?: ParsedPresentation
  /**
   * Per-slide animation metadata recovered from the library's raw OOXML.
   *
   * Either one slide's entry or the whole deck's, because a caller holding the deck array
   * would otherwise have to index it at every call site.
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
  /** Reads run-level highlights for this slide, which the library does not parse. */
  highlights?: HighlightScanner
}

/**
 * Renders one slide through react-pptx, with Luoying's animation engine layered on top.
 *
 * The library draws geometry and text and knows nothing about click steps. The animation
 * engine computes the step state and knows nothing about drawing the library's way. This
 * component is the seam: it feeds the library the presentation, then applies the state
 * that evaluateStep produced to the nodes the library emitted.
 *
 * The join key is data-rpv-node-id, which carries the OOXML shape id — the same id the
 * animation targets.
 */
export function PptxSlideView({
  slide,
  step,
  showAll = false,
  triggerProgress,
  onTrigger,
  inkActive = false,
  onNavigateSlide,
  onDoubleClick,
  presentation,
  timing,
  highlights
}: PptxSlideViewProps): React.JSX.Element {
  const rootRef = useRef<HTMLDivElement | null>(null)
  // A counter, not a boolean: the library renders slides asynchronously and re-renders
  // them on every page change, so the overlay has to be re-applied each time rather than
  // once. See the onSlideRendered handler below for why a boolean was not enough.
  const [renderTick, setRenderTick] = useState(0)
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

  const timingForSlide = Array.isArray(timing) ? timing[slide.index] : timing
  // Falling back to the slide's own steps keeps this working when the caller did not
  // supply timing parsed from the library's sourceXml.
  const steps = timingForSlide?.steps ?? slide.steps
  const triggers = timingForSlide?.triggers ?? slide.triggers
  const triggerIds = useMemo(() => new Set(Object.keys(triggers)), [triggers])

  const state: StepState = useMemo(() => {
    if (showAll) {
      return {
        visible: new Set<string>(),
        entering: new Map(),
        exiting: new Map(),
        leaving: new Map(),
        moving: new Map(),
        hiddenParagraphs: new Map()
      } as StepState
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
  }, [state, showAll, triggerIds, inkActive, onTrigger, renderTick, step, runHighlights])

  if (!presentation) {
    // No parsed deck: nothing can be drawn. Saying so beats an empty white box that looks
    // like a blank slide.
    return (
      <div className="pptx-stage" data-testid="pptx-slide-rpv-missing">
        <div className="pptx-rpv-empty">未提供演示文稿数据</div>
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
        // onSlideRendered, not onViewportReady: the latter fires once, when the container
        // div is first mounted, which is before any slide has been drawn — its effect
        // depends only on the callback identity, so it never runs again. The overlay was
        // therefore applied to an empty container and never to the slide that replaced it,
        // which is why highlights, script sizes and un-mirroring all worked on page 1 and
        // silently did nothing elsewhere.
        //
        // onSlideRendered fires after each slide is rendered, including on every page
        // change, so the tick advances whenever there is new DOM to correct.
        onSlideRendered={() => setRenderTick((n) => n + 1)}
        /*
          Font mapping for a Chinese deck.

          These only matter when the deck names a face this machine does not have. The
          library's own stack already handles the Latin side well — Times New Roman falls
          through to Tinos, Calibri to Carlito, and so on — and it keeps the CJK families
          intact, which is the part that decides where a line breaks.

          Note what is deliberately NOT here: useOfficeFallbacks is left at its default
          (on). Turning it off would drop "Noto Serif CJK SC" from the SimSun stack, and a
          serif Chinese face falling through to a sans one is a different set of advance
          widths — exactly the class of change that made 判 wrap early on page 44.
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
        // The size is stated here as well as in the stylesheet because this element is a
        // flex item: without it the viewer measures the slide's own 1280x720 as its
        // container, fit-page computes a scale of 1, and only the middle of the page shows.
        //
        // The ink layer owns the pointer while a tool is active, so the viewer must not
        // treat a stroke as a click on a link underneath it.
        style={{
          width: '100%',
          height: '100%',
          minWidth: 0,
          minHeight: 0,
          ...(inkActive ? { pointerEvents: 'none' as const } : {})
        }}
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
