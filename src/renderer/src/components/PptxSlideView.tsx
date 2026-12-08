import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type {
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent,
  PointerEvent as ReactPointerEvent
} from 'react'
import type {
  AnimationStep,
  HyperlinkAction,
  SlideModel,
  StepState,
  TriggerTrack
} from '../lib/pptx/types'
import { evaluateStep } from '../lib/pptx/animations'
import { adaptMedia, pauseMedia } from '../lib/pptx/media-adapter'
import { syncOverlay, unmirrorText } from '../lib/pptx/rpv-overlay'
import type { HighlightScanner, HighlightRun } from '../lib/pptx/highlight-scan'
import { ReactPptxViewer, type ParsedPresentation } from '@extend-ai/react-pptx'

// The viewer rebuilds its adapter when this prop changes identity. In particular,
// the overlay's render tick must not turn a finished slide into another rebuild.
const VIEWER_FONTS = {
  fallbacks: {
    宋体: ['SimSun', 'NSimSun'],
    楷体: ['KaiTi', 'FangSong'],
    仿宋: ['FangSong', 'FangSong_GB2312', 'SimSun'],
    黑体: ['SimHei', 'Microsoft YaHei'],
    微软雅黑: ['Microsoft YaHei', 'PingFang SC'],
    方正中等线简体: ['SimSun', 'Microsoft YaHei'],
    'Times New Roman': ['Times New Roman', 'Tinos', 'SimSun']
  }
}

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
  /**
   * Element positions the presenter has dragged, in slide pixels, keyed by node id.
   *
   * Purely a view concern: the parsed deck and the file on disk are never touched.
   */
  elementOffsets?: Record<string, { x: number; y: number }>
  /** True when a drag on an element should move it rather than do nothing. */
  moveEnabled?: boolean
  /** Called once, on release, with the node and its offset before and after. */
  onMoveCommit?: (nodeId: string, from: { x: number; y: number }, to: { x: number; y: number }) => void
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
  onNavigateAction,
  onOpenUrl,
  onDoubleClick,
  presentation,
  timing,
  highlights,
  elementOffsets,
  moveEnabled = false,
  onMoveCommit
}: PptxSlideViewProps): React.JSX.Element {
  const renderedSlide = useRef<{ index: number; element: HTMLElement } | null>(null)
  const stageRef = useRef<HTMLDivElement | null>(null)
  const [runHighlights, setRunHighlights] = useState<HighlightRun[]>([])

  /**
   * The zoom to draw at, computed from the box this view was given.
   *
   * The library's own fit measures its viewport, and at a window the size of the screen
   * that measurement came out larger than the stage — so the slide was drawn too wide and
   * clipped on the right. The scale is arithmetic on a box we can see, and the box is
   * watched, so a window resize or a fullscreen transition re-fits instead of relying on
   * the viewer noticing.
   */
  const [zoomPercent, setZoomPercent] = useState<number | null>(null)

  useLayoutEffect(() => {
    const element = stageRef.current
    if (!element || !presentation) return
    const size = presentation.document?.size
    const emuPerPx = 914400 / 96
    const naturalWidth = (size?.widthEmu ?? 0) / emuPerPx
    const naturalHeight = (size?.heightEmu ?? 0) / emuPerPx
    if (!(naturalWidth > 0) || !(naturalHeight > 0)) return
    const measure = (): void => {
      // clientWidth/Height are LAYOUT pixels: they ignore any transform an ancestor applies
      // for the reader's own zoom. Measuring the bounding rect picked that zoom up as if it
      // were the stage's size, so zooming the preview also changed the slide's own fit.
      const width = element.clientWidth
      const height = element.clientHeight
      if (width < 8 || height < 8) return
      const factor = Math.min(width / naturalWidth, height / naturalHeight)
      // Rounded so a sub-pixel change does not re-render the slide.
      setZoomPercent(Math.round(factor * 1000) / 10)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [presentation, slide.index])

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
  /**
   * Every link on this slide, resolved to something the host can act on.
   *
   * Read from the parsed deck rather than from slide.elements: Playback builds its
   * SlideModel with an empty element list, so a map built from it was always empty and
   * every link — the numbered tabs, the corner "back" button — fell through to the
   * library, which navigates its own way and never tells the host.
   */
  const links = useMemo(() => {
    const byId = new Map<string, SlideLink>()
    const parsedSlides = presentation?.document?.slides
    const nodes = parsedSlides?.[slide.index]?.nodes as ParsedNodeLike[] | undefined
    if (!parsedSlides || !nodes) return byId

    const indexOfPart = (part?: string): number =>
      part ? parsedSlides.findIndex((entry) => entry.sourcePart === part) : -1

    const visit = (list: ParsedNodeLike[]): void => {
      for (const node of list) {
        const link = resolveSlideLink(node, indexOfPart)
        if (link && node.id) byId.set(node.id, link)
        if (node.children) visit(node.children)
      }
    }
    visit(nodes)
    return byId
  }, [presentation, slide.index])
  const visibilityTargets = useMemo(() => {
    const ids = new Set<string>()
    for (const sequence of [steps, ...Object.values(triggers).map((track) => track.steps)]) {
      for (const { effects } of sequence) {
        for (const { kind, targetId } of effects) {
          if (kind === 'enter' || kind === 'exit') ids.add(targetId)
        }
      }
    }
    return ids
  }, [steps, triggers])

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

  /**
   * Route a click on a linked shape to the host instead of letting the viewer act.
   *
   * This runs in the capture phase on the stage: the library binds its own click listener
   * directly on the shape element and calls preventDefault() there, so a bubble-phase
   * handler on this container would never see the event. Capturing means the host decides
   * first, and stopping propagation keeps the library's listener from navigating a second
   * time — its navigation would jump the slide without advancing the host's click steps.
   */
  function routeLink(event: ReactMouseEvent<HTMLDivElement>): boolean {
    if (justDragged.current) {
      // The click that follows a drop is not a request to follow a link.
      justDragged.current = false
      return false
    }
    if (inkActive || event.button !== 0) return false
    if (!(event.target instanceof Element)) return false

    // A media control is not a slide link. The host's own start button and the panel's
    // buttons stop propagation themselves, but this runs first: capture sees the event
    // before the button does.
    if (
      event.target instanceof Element &&
      event.target.closest('video, audio, button, input, .luocast-media-veil, .luocast-audio-panel')
    ) {
      return false
    }

    const root = renderedSlide.current?.element
    let node = event.target.closest<HTMLElement>('[data-rpv-node-id]')
    while (node) {
      if (root && !root.contains(node)) return false
      const link = links.get(node.dataset.rpvNodeId ?? '')
      if (link) {
        event.preventDefault()
        event.stopPropagation()
        if (link.slideIndex !== undefined) onNavigateSlide?.(link.slideIndex)
        else if (link.url) onOpenUrl?.(link.url)
        else if (link.action) onNavigateAction?.(link.action)
        return true
      }
      node = node.parentElement?.closest<HTMLElement>('[data-rpv-node-id]') ?? null
    }
    return false
  }

  /** Enter on a focused link is the same click, and PowerPoint decks rely on it. */
  function routeLinkKey(event: ReactKeyboardEvent<HTMLDivElement>): void {
    if (event.key !== 'Enter' || event.defaultPrevented) return
    routeLink(event as unknown as ReactMouseEvent<HTMLDivElement>)
  }

  /** Baseline left/top of each node, captured before any offset is applied. */
  const baselines = useRef(new WeakMap<HTMLElement, { left: string; top: string }>())
  /** Set for one click after a drag, so a drop on a link does not also navigate. */
  const justDragged = useRef(false)
  const drag = useRef<{
    node: HTMLElement
    id: string
    startX: number
    startY: number
    from: { x: number; y: number }
    scale: number
    moved: boolean
    pointerId: number
  } | null>(null)

  /**
   * Put every dragged element where the presenter left it.
   *
   * Written as `left`/`top` from the node's authored position rather than appended to
   * `transform`: the library and its animations own `transform`, so composing there would
   * both accumulate across renders and fight a fly-in or a flip.
   */
  function applyElementOffsets(root: HTMLElement): void {
    const offsets = elementOffsets ?? {}
    for (const node of Array.from(root.querySelectorAll<HTMLElement>('[data-rpv-node-id]'))) {
      const id = node.dataset.rpvNodeId ?? ''
      const offset = offsets[id]
      let baseline = baselines.current.get(node)
      if (!baseline) {
        baseline = { left: node.style.left, top: node.style.top }
        baselines.current.set(node, baseline)
      }
      if (!offset || (offset.x === 0 && offset.y === 0)) {
        if (node.style.left !== baseline.left) node.style.left = baseline.left
        if (node.style.top !== baseline.top) node.style.top = baseline.top
        continue
      }
      // The authored position is a percentage of the slide, so the delta is added in the
      // same unit by converting slide pixels to a percentage of the slide's own size.
      node.style.left = 'calc(' + baseline.left + ' + ' + offset.x + 'px)'
      node.style.top = 'calc(' + baseline.top + ' + ' + offset.y + 'px)'
    }
  }

  /** The outermost movable node under the pointer, so a grouped object moves as a whole. */
  function outermostNode(target: Element): HTMLElement | null {
    let node: HTMLElement | null = target.closest<HTMLElement>('[data-rpv-node-id]')
    if (!node) return null
    for (;;) {
      const parent: HTMLElement | null =
        node.parentElement?.closest<HTMLElement>('[data-rpv-node-id]') ?? null
      if (!parent) return node
      node = parent
    }
  }

  function onMovePointerDown(event: ReactPointerEvent<HTMLDivElement>): void {
    justDragged.current = false
    if (!moveEnabled || inkActive || event.button !== 0) return
    if (!(event.target instanceof Element)) return
    if (
      event.target.closest(
        'a, [role="link"], button, input, video, audio, .luocast-media-veil, .luocast-audio-panel'
      )
    ) {
      return
    }
    const root = renderedSlide.current?.element
    const node = outermostNode(event.target)
    if (!root || !node || !root.contains(node)) return
    const slide = root.closest<HTMLElement>('[data-rpv-slide-index]') ?? root
    const rect = slide.getBoundingClientRect()
    const natural = presentation?.document?.size
    const naturalWidth = (natural?.widthEmu ?? 0) / (914400 / 96)
    const scale = naturalWidth > 0 && rect.width > 0 ? rect.width / naturalWidth : 1
    const id = node.dataset.rpvNodeId ?? ''
    drag.current = {
      node,
      id,
      startX: event.clientX,
      startY: event.clientY,
      from: elementOffsets?.[id] ?? { x: 0, y: 0 },
      scale: scale > 0 ? scale : 1,
      moved: false,
      pointerId: event.pointerId
    }
  }

  function onMovePointerMove(event: ReactPointerEvent<HTMLDivElement>): void {
    const active = drag.current
    if (!active || active.pointerId !== event.pointerId) return
    const dx = (event.clientX - active.startX) / active.scale
    const dy = (event.clientY - active.startY) / active.scale
    if (!active.moved && Math.abs(dx) < 4 && Math.abs(dy) < 4) return
    active.moved = true
    // Suppress the click a drag would otherwise deliver to a link underneath.
    event.preventDefault()
    const next = { x: Math.round(active.from.x + dx), y: Math.round(active.from.y + dy) }
    // Only the dragged node is touched while the pointer moves. Re-applying every offset
    // walked the whole slide on each pointermove, which is what made a drag feel heavy.
    const baseline = baselines.current.get(active.node) ?? {
      left: active.node.style.left,
      top: active.node.style.top
    }
    baselines.current.set(active.node, baseline)
    if (baseline) {
      active.node.style.left = 'calc(' + baseline.left + ' + ' + next.x + 'px)'
      active.node.style.top = 'calc(' + baseline.top + ' + ' + next.y + 'px)'
    }
    active.node.dataset.rpvDragX = String(next.x)
    active.node.dataset.rpvDragY = String(next.y)
  }

  function endMove(event: ReactPointerEvent<HTMLDivElement>): void {
    const active = drag.current
    if (!active || active.pointerId !== event.pointerId) return
    drag.current = null
    if (active.moved) justDragged.current = true
    const x = Number(active.node.dataset.rpvDragX ?? active.from.x)
    const y = Number(active.node.dataset.rpvDragY ?? active.from.y)
    if (!active.moved || (x === active.from.x && y === active.from.y)) {
      // A plain click, or a drag that ended where it started: nothing to record.
      applyElementOffsets(renderedSlide.current?.element ?? active.node.parentElement!)
      return
    }
    onMoveCommit?.(active.id, active.from, { x, y })
  }

  // A slide that is replaced must not keep playing: the same element is reused for the
  // next slide, so a video left running would be heard over a different page.
  useEffect(() => {
    return () => {
      pauseMedia(renderedSlide.current?.element ?? null)
    }
  }, [slide.index])

  function applyOverlay(root: HTMLElement) {
    syncOverlay({
      root,
      state,
      showAll,
      triggerIds,
      visibilityTargets,
      inkActive,
      onTrigger,
      highlights: runHighlights
    })
    unmirrorText(root)
    // Media shapes get a host-drawn start control instead of the library's plain
    // controls, and an audio shape keeps its authored icon.
    adaptMedia(root)
    applyElementOffsets(root)
  }

  // An animation step can change without the viewer replacing the slide DOM.
  useLayoutEffect(() => {
    const rendered = renderedSlide.current
    if (rendered?.index === slide.index) {
      rendered.element.style.visibility = ''
      applyOverlay(rendered.element)
    } else if (rendered && onNavigateSlide) {
      // Nothing to show yet for this index. Keeping the stale page hidden is the point:
      // it belongs to another slide.
      rendered.element.style.visibility = 'hidden'
    }
  })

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
      ref={stageRef}
      className="pptx-stage pptx-rpv-stage"
      data-testid="pptx-slide-rpv"
      onDoubleClick={onDoubleClick}
      // Capture phase, because the viewer binds its own click listener on the shape and
      // calls preventDefault() there; a bubble-phase handler here never fires for a link.
      onClickCapture={routeLink}
      onKeyDownCapture={routeLinkKey}
      // Pointer capture on the stage, so a drag that leaves the shape still ends cleanly.
      onPointerDownCapture={onMovePointerDown}
      onPointerMoveCapture={onMovePointerMove}
      onPointerUpCapture={endMove}
      onPointerCancelCapture={endMove}
      data-move-enabled={moveEnabled ? 'true' : 'false'}
      style={{
        cursor: moveEnabled ? 'grab' : undefined,
        // Without this a touch or pen drag is claimed by the browser for panning.
        touchAction: moveEnabled ? 'none' : undefined
      }}
    >
      <ReactPptxViewer
        source={presentation}
        mode="slide"
        // A number once the box has been measured, so the fit is ours and does not depend
        // on the viewer's viewport reading. "fit-page" stays as the value before the first
        // measurement, which is a frame at most.
        zoom={zoomPercent === null ? 'fit-page' : zoomPercent}
        slideIndex={slide.index}
        showThumbnails={false}
        showToolbar={false}
        showSlideLabels={false}
        onSlideChange={(index: number) => {
          // The viewer also reports initial and controlled renders; they are not link clicks.
          if (index !== slide.index) onNavigateSlide?.(index)
        }}
        onSlideRendered={(index, element) => {
          renderedSlide.current = { index, element }
          if (index === slide.index) {
            // The element is reused across slides, so a previous page may have left it
            // hidden while the viewer caught up. Clearing it here — not only in the layout
            // effect — is what stops a correct render from sitting invisible: the effect
            // runs when this component re-renders, and for a slide with no highlights that
            // can be seconds after the paint that mattered.
            element.style.visibility = ''
            applyOverlay(element)
          } else if (onNavigateSlide) {
            element.style.visibility = 'hidden'
          }
        }}
        fonts={VIEWER_FONTS}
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

/** Where a click on one shape goes, in terms the host understands. */
interface SlideLink {
  /** Target slide, zero based in presentation order. */
  slideIndex?: number
  /** An external address to hand to the system browser. */
  url?: string
  /** A built-in jump that names no slide: next, previous, first, last. */
  action?: HyperlinkAction
}

/** The fields of a parsed slide node this component reads for links. */
interface ParsedNodeLike {
  id?: string
  /** Set by the parser for every a:hlinkClick, including built-in jumps. */
  clickAction?: {
    target?: string
    external?: boolean
    action?: string
  }
  /** The resolved target for a slide link, which is the part path. */
  hyperlink?: string
  children?: ParsedNodeLike[]
}

/**
 * Turn one parsed node into a destination.
 *
 * The library reports a slide link as clickAction{external:false,target:part} and an
 * outside link as a hyperlink string, which is why both are read here. A built-in jump
 * arrives as an action URI; only the four that mean something without a target are
 * mapped, because anything else would be guessed at.
 */
export function resolveSlideLink(
  node: ParsedNodeLike,
  indexOfPart: (part?: string) => number
): SlideLink | null {
  const action = node.clickAction
  if (action) {
    if (action.external === false && action.target) {
      const index = indexOfPart(action.target)
      if (index >= 0) return { slideIndex: index }
    }
    // A built-in jump names no slide, so it is matched as a whole string rather than by
    // prefix: "hlinkshowjump?jump=nextslide" is the only form that means "next slide".
    const jump = action.action?.startsWith('ppaction://hlinkshowjump?jump=')
      ? action.action.slice('ppaction://hlinkshowjump?jump='.length)
      : undefined
    if (jump === 'firstslide') return { action: 'first' }
    if (jump === 'lastslide') return { action: 'last' }
    if (jump === 'nextslide') return { action: 'next' }
    if (jump === 'previousslide') return { action: 'prev' }
    if (action.action === 'ppaction://noaction') return null
  }
  if (node.hyperlink) {
    const lower = node.hyperlink.toLowerCase()
    if (lower.startsWith('http:') || lower.startsWith('https:') || lower.startsWith('mailto:') || lower.startsWith('tel:')) {
      return { url: node.hyperlink }
    }
  }
  return null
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
