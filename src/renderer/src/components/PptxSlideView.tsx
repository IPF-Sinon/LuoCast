import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
// The viewer's own layout stylesheet.
//
// It was never imported: the package ships it at ./styles.css and injects nothing at
// runtime, so every .rpv-* class rendered with no base layout at all. The workspace had no
// height to take a percentage of, the viewport had no padding or scroll box, and the slide
// sat at the top of the stage with the empty band beneath it that was reported as
// "not centred". Imported before our own styles so the overrides below still win.
import '@extend-ai/react-pptx/styles.css'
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
import { syncOverlay } from '../lib/pptx/rpv-overlay'
import { applyMathLineHeights } from '../lib/pptx/math-line-height'
import { applyTableRowHeights } from '../lib/pptx/table-row-height'
import { applyHangingTabIndents } from '../lib/pptx/tab-indent'
import type { HighlightScanner, HighlightRun } from '../lib/pptx/highlight-scan'
import { ReactPptxViewer, type ParsedPresentation } from '@extend-ai/react-pptx'
import {
  HANDLES,
  constrainTransform,
  describeTransform,
  handleCursor,
  handlePoints,
  isIdentityTransform,
  mergeElementTransforms,
  normaliseTransform,
  pointerAngleDegrees,
  resizeTransform,
  rotateTransform,
  rotationDeltaDegrees,
  rotationHandlePoint,
  roundTo,
  sameTransform,
  transformOf,
  transformStyleOf,
  type ElementTransform,
  type GestureHandle,
  type TransformHandle
} from '../lib/element-transform'

/** Points to CSS pixels at 96 dpi, the unit both the deck and the library measure in. */
const EMU_PER_PX = 914400 / 96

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
  /**
   * Draw at an explicit zoom instead of fitting this box.
   *
   * The magnifier holds a copy of the page and scales it itself, so that copy must be the
   * page at its authored size. A copy that fitted itself to the lens first was already
   * scaled down, and magnifying it again showed a blank rectangle.
   */
  fixedZoomPercent?: number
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
  /**
   * Where the presenter has moved, resized or turned each shape, in slide pixels.
   *
   * Composed from the shape as authored, so replaying the same map — after a repaint, a
   * page flip, a window resize — draws the same page. Keyed by the same node id the
   * library puts on each shape.
   */
  elementTransforms?: Record<string, ElementTransform>
  /**
   * True when the eight resize grips and the rotation grip may appear.
   *
   * Off by default: this is a setting, and a show that never asked for it must look and
   * behave exactly as it did before. Accepted as a prop rather than read from settings
   * here, so a thumbnail or a preview can pass its own value.
   */
  allowElementTransform?: boolean
  /** Called once, on release, with the shape's transform before and after. */
  onTransformCommit?: (
    nodeId: string,
    before: ElementTransform | null,
    after: ElementTransform | null
  ) => void
  /**
   * How a touch drag moves an element during a show.
   *
   * 'two-finger' is the show default: one finger cannot drag a shape; two fingers move it
   * by the midpoint of both contacts. 'single-finger' restores the old behaviour. Mouse and
   * pen drags are unchanged either way.
   */
  touchMoveMode?: 'two-finger' | 'single-finger'
  /** Called once when a single finger tries to drag a shape while two-finger mode is on. */
  onTouchMoveBlocked?: () => void
  /**
   * Which tab and page this view is bound to, such as "tab-3:7".
   *
   * A gesture belongs to the page it began on. Without this, releasing the pointer after
   * a page turn committed the drag to whatever page happened to be current — the present
   * shape of a slide nobody was looking at.
   */
  sessionKey?: string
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
  onMoveCommit,
  elementTransforms,
  allowElementTransform = false,
  onTransformCommit,
  touchMoveMode = 'single-finger',
  onTouchMoveBlocked,
  sessionKey,
  fixedZoomPercent
}: PptxSlideViewProps): React.JSX.Element {
  const renderedSlide = useRef<{ index: number; element: HTMLElement } | null>(null)
  const stageRef = useRef<HTMLDivElement | null>(null)
  const [runHighlights, setRunHighlights] = useState<HighlightRun[]>([])
  /**
   * Tables whose rows must keep their stored height as a floor (PowerPoint grows them).
   * The library renders the slide from the parsed document's nodes; the app's own slide
   * model carries no elements on this path, so the row heights come from the same nodes.
   */
  const tableNodes = useMemo(() => {
    const nodes = presentation?.document?.slides?.[slide.index]?.nodes ?? []
    return nodes
      .filter((node) => node.type === 'table' && Array.isArray((node as { rowHeights?: number[] }).rowHeights))
      .map((node) => ({
        id: node.id,
        rowHeights: (node as { rowHeights: number[] }).rowHeights
      }))
  }, [presentation, slide.index])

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
    if (fixedZoomPercent !== undefined) {
      setZoomPercent(fixedZoomPercent)
      return
    }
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
  }, [presentation, slide.index, fixedZoomPercent])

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

  /** Baseline styles of each node, captured before any transform is applied. */
  const baselines = useRef(new WeakMap<HTMLElement, NodeBaseline>())
  /** Set for one click after a drag, so a drop on a link does not also navigate. */
  const justDragged = useRef(false)
  /**
   * The one gesture in flight, if any.
   *
   * One at a time on purpose: a second finger on the same slide used to take the shape
   * from the first, and the shape then followed whichever finger moved last. The gesture
   * also remembers the tab:page it began on and the render it began in, so a release that
   * arrives after a page turn or a library repaint is dropped instead of landing on a
   * shape that belongs to something else.
   */
  const gesture = useRef<TransformGesture | null>(null)
  /**
   * Touch contacts seen while two-finger mode is on.
   *
   * A single contact is only a candidate: it may become one half of a two-finger drag, or
   * it may turn into a blocked single-finger drag that raises the hint. A touch that hits a
   * link or control is left out so taps and media controls still work.
   */
  const touches = useRef<Map<number, TouchContact>>(new Map())
  const touchGesture = useRef<TwoFingerGesture | null>(null)
  /** Bumped by every library render, so a gesture knows its shape is still that shape. */
  const renderGeneration = useRef(0)
  const sessionKeyRef = useRef(sessionKey ?? '')
  sessionKeyRef.current = sessionKey ?? ''
  const allowTransformRef = useRef(allowElementTransform)
  allowTransformRef.current = allowElementTransform
  const touchMoveModeRef = useRef(touchMoveMode)
  touchMoveModeRef.current = touchMoveMode
  const onTouchMoveBlockedRef = useRef(onTouchMoveBlocked)
  onTouchMoveBlockedRef.current = onTouchMoveBlocked
  const transformsRef = useRef<Record<string, ElementTransform>>({})

  const transforms = useMemo(
    () => mergeElementTransforms(elementTransforms, elementOffsets),
    [elementTransforms, elementOffsets]
  )
  // The library stores onSlideRendered and calls it from its own effect; the pointer
  // handlers that paint the grips are created earlier in the same turn. A ref is what
  // lets both read this render's map instead of a stale closure.
  transformsRef.current = transforms

  /** The shape whose grips are showing, if any. */
  const [selected, setSelected] = useState<string | null>(null)
  const selectedRef = useRef<string | null>(null)
  selectedRef.current = selected
  const overlayRef = useRef<HTMLDivElement | null>(null)

  /**
   * The style a node had before this component touched it.
   *
   * Captured per element, because the library recreates its nodes on every render. A node
   * that already carries our writes was reused instead, so those writes are cleared first:
   * otherwise the second capture would take a transformed value for the authored one and
   * the shape would fold into itself a little further on every repaint.
   */
  function baselineOf(node: HTMLElement): NodeBaseline {
    const cached = baselines.current.get(node)
    if (cached) return cached
    if (node.dataset.luocastTransform) {
      node.style.removeProperty('rotate')
      node.style.removeProperty('scale')
      delete node.dataset.luocastTransform
    }
    const baseline: NodeBaseline = {
      left: node.style.left,
      top: node.style.top,
      rotate: node.style.getPropertyValue('rotate'),
      scale: node.style.getPropertyValue('scale')
    }
    baselines.current.set(node, baseline)
    return baseline
  }

  /**
   * Write one shape's transform, always composed from the authored baseline.
   *
   * Nothing is appended to the current style, which is what makes a replay idempotent and
   * what keeps a shape still while the animation engine animates it. Position stays on
   * `left`/`top` — the authored value is a percentage, so the offset is added in the same
   * unit with calc(). Scale and rotation go to the independent `scale`/`rotate`
   * properties, which compose with the `transform` the library and its animations own.
   */
  function writeTransform(node: HTMLElement, transform: ElementTransform | null): void {
    const baseline = baselineOf(node)
    if (!transform || isIdentityTransform(transform)) {
      const left = offsetValue(baseline.left, 0)
      const top = offsetValue(baseline.top, 0)
      node.style.left = left
      node.style.top = top
      restoreStyle(node, 'rotate', baseline.rotate)
      restoreStyle(node, 'scale', baseline.scale)
      delete node.dataset.luocastTransform
      return
    }
    node.style.left = offsetValue(baseline.left, transform.x)
    node.style.top = offsetValue(baseline.top, transform.y)
    const css = transformStyleOf(transform)
    if (css) {
      node.style.setProperty('rotate', css.rotate)
      node.style.setProperty('scale', css.scale)
      node.style.transformOrigin = 'center'
    } else {
      restoreStyle(node, 'rotate', baseline.rotate)
      restoreStyle(node, 'scale', baseline.scale)
    }
    node.dataset.luocastTransform = describeTransform(transform)
  }

  /**
   * Put every shape where the presenter left it.
   *
   * Replayed from the authored baseline on every call, so running it on a repaint, a page
   * flip or the end of an animation draws the same page rather than a drifting one.
   */
  function applyElementTransforms(root: HTMLElement): void {
    const map = transformsRef.current
    // A repaint mid-gesture must not undo the frame that is in the presenter's hand.
    // The library recreates its nodes on every render, so the shape being dragged is
    // re-written from the gesture's own last frame rather than from the committed map
    // (which still holds the position the gesture started at).
    const live = touchGesture.current ?? gesture.current
    const liveId =
      live && live.sessionKey === sessionKeyRef.current ? live.nodeId : null
    for (const node of Array.from(root.querySelectorAll<HTMLElement>('[data-rpv-node-id]'))) {
      const id = node.dataset.rpvNodeId ?? ''
      if (live && liveId && id === liveId) {
        // The library replaced the dragged shape's element. Point the gesture at the new
        // one, or its next move would fail the "still connected" check and cancel itself,
        // and write the frame it is holding so the shape does not jump back.
        live.node = node
        writeTransform(node, live.last)
        continue
      }
      writeTransform(node, map[id] ? transformOf(map[id]) : null)
    }
  }

  /** The node carrying one id, or null when this render does not have it. */
  function nodeFor(id: string): HTMLElement | null {
    const root = renderedSlide.current?.element
    if (!root) return null
    const escaped =
      typeof CSS !== 'undefined' && typeof CSS.escape === 'function' ? CSS.escape(id) : id
    return root.querySelector<HTMLElement>('[data-rpv-node-id="' + escaped + '"]')
  }

  /**
   * The slide's own scale, and its size in slide pixels.
   *
   * The scale is what turns a pointer movement in screen pixels into the slide pixels a
   * transform is stored in. It is measured from the slide element rather than from the
   * stage because the library fits the page inside the stage, often with letterboxing.
   */
  function slideMetrics(): { scale: number; bounds: { width: number; height: number } } {
    const root = renderedSlide.current?.element
    const natural = presentation?.document?.size
    const width = (natural?.widthEmu ?? 0) / EMU_PER_PX
    const height = (natural?.heightEmu ?? 0) / EMU_PER_PX
    const slideEl = root?.closest<HTMLElement>('[data-rpv-slide-index]') ?? root
    const rect = slideEl?.getBoundingClientRect()
    const scale = rect && rect.width > 0 && width > 0 ? rect.width / width : 1
    return { scale: scale > 0 ? scale : 1, bounds: { width: width || 1280, height: height || 720 } }
  }

  /**
   * A node's size as authored, in slide pixels.
   *
   * offsetWidth/Height are layout values: they ignore the zoom the slide is drawn at and
   * the scale this feature applies, which is exactly the box a handle has to work in.
   */
  function measureBox(node: HTMLElement): { width: number; height: number } {
    const width = node.offsetWidth
    const height = node.offsetHeight
    if (width > 0 && height > 0) return { width, height }
    // jsdom and an unstyled node report no layout; fall back to the drawn box, undoing
    // the page zoom so the two measurements mean the same thing.
    const rect = node.getBoundingClientRect()
    const { scale } = slideMetrics()
    return { width: rect.width / scale, height: rect.height / scale }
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

  /** The handle under the pointer, if the pointer landed on one. */
  function handleUnder(target: Element): GestureHandle | null {
    const element = target.closest<HTMLElement>('[data-transform-handle]')
    const value = element?.dataset.transformHandle
    if (!value) return null
    if (value === 'rotate') return 'rotate'
    return (HANDLES as readonly string[]).includes(value) ? (value as TransformHandle) : null
  }

  /**
   * Paint the grips around the selected shape.
   *
   * The grips are host-drawn in stage pixels rather than inside the shape. At a show zoom
   * of 40% a grip drawn in slide pixels is four pixels wide and impossible to hit, and
   * inside a rotated shape they would turn with it and stop pointing where the hand is.
   */
  function paintHandles(): void {
    const overlay = overlayRef.current
    const id = selectedRef.current
    if (!overlay || !allowTransformRef.current || !id) return
    const node = nodeFor(id)
    if (!node) {
      // The shape is gone — a page turned, or the library repainted without it. Leaving
      // the grips floating over the page would offer a drag that changes nothing.
      overlay.dataset.empty = 'true'
      overlay.style.display = 'none'
      return
    }
    overlay.dataset.empty = 'false'
    overlay.style.display = ''
    const stage = stageRef.current
    const rect = node.getBoundingClientRect()
    const stageRect = stage?.getBoundingClientRect()
    const box = {
      left: rect.left - (stageRect?.left ?? 0),
      top: rect.top - (stageRect?.top ?? 0),
      width: rect.width,
      height: rect.height
    }
    const rotation = transformOf(transformsRef.current[id]).rotationDeg
    const points = handlePoints(box)
    for (const handle of HANDLES) {
      const element = overlay.querySelector<HTMLElement>('[data-transform-handle="' + handle + '"]')
      if (!element) continue
      element.style.left = points[handle].x + 'px'
      element.style.top = points[handle].y + 'px'
      element.style.cursor = handleCursor(handle, rotation)
    }
    const grip = rotationHandlePoint(box)
    const rotate = overlay.querySelector<HTMLElement>('[data-transform-handle="rotate"]')
    if (rotate) {
      rotate.style.left = grip.x + 'px'
      rotate.style.top = grip.y + 'px'
    }
    // The leader connects the grip to the shape's top edge, so the rotation grip above
    // the page is never read as a handle that belongs to something else.
    const leader = overlay.querySelector<HTMLElement>('[data-transform-leader]')
    if (leader) {
      leader.style.left = grip.x + 'px'
      leader.style.top = grip.y + 'px'
      leader.style.height = Math.max(0, box.top - grip.y) + 'px'
    }
    const frame = overlay.querySelector<HTMLElement>('[data-transform-frame]')
    if (frame) {
      frame.style.left = box.left + 'px'
      frame.style.top = box.top + 'px'
      frame.style.width = box.width + 'px'
      frame.style.height = box.height + 'px'
    }
  }

  /**
   * True while a gesture started on this page, on a node still in the document.
   *
   * It used to compare a render counter, and that made a mouse drag impossible: selecting
   * a shape on pointerdown re-renders this component, the viewer reports another render,
   * the counter moves, and the first pointermove cancelled the gesture it had just begun.
   * A touch drag escaped it only because selecting was skipped while resize was off.
   * What actually matters is that the page has not changed and the node still exists.
   */
  function gestureStillValid(active: TransformGesture): boolean {
    return active.sessionKey === sessionKeyRef.current && active.node.isConnected
  }

  function twoFingerStillValid(active: TwoFingerGesture): boolean {
    return active.sessionKey === sessionKeyRef.current && active.node.isConnected
  }

  /** Begin a two-finger move from two contacts that are already down. */
  function startTwoFingerGesture(first: TouchContact, second: TouchContact, captureTarget: Element): void {
    if (touchGesture.current) return
    // The hint toast re-renders the show and the library replaces its slide nodes, so the
    // first contact may already point at an element that is no longer in the document.
    // Resolve that same shape id in the new DOM; otherwise a second finger landing on a
    // neighbour after the toast could move the neighbour instead. The second contact is
    // only a fallback when the first began on empty page space.
    const source = first.node ?? second.node
    if (!source) return
    const id = source.dataset.rpvNodeId ?? ''
    if (!id) return
    const node = source.isConnected ? source : nodeFor(id)
    if (!node) return
    const metrics = slideMetrics()
    const start = transformOf(transformsRef.current[id])
    touchGesture.current = {
      pointerIds: [first.pointerId, second.pointerId],
      startX: (first.x + second.x) / 2,
      startY: (first.y + second.y) / 2,
      node,
      nodeId: id,
      start,
      last: start,
      box: measureBox(node),
      scale: metrics.scale,
      anchor: { x: node.offsetLeft, y: node.offsetTop },
      bounds: metrics.bounds,
      sessionKey: sessionKeyRef.current,
      moved: false
    }
    capturePointer(captureTarget, first.pointerId)
    capturePointer(captureTarget, second.pointerId)
  }

  /** Put a two-finger move back without committing anything. */
  function cancelTwoFingerGesture(pointerId?: number): void {
    const active = touchGesture.current
    if (!active) return
    if (pointerId !== undefined && active.pointerIds.indexOf(pointerId) === -1) return
    touchGesture.current = null
    const stage = stageRef.current
    for (const id of active.pointerIds) {
      touches.current.delete(id)
      if (stage) releasePointer(stage, id)
    }
    // A stale gesture from another page must not write to the node the library now
    // shows there, even if it reused the same element and id.
    if (active.sessionKey === sessionKeyRef.current) writeTransform(active.node, active.start)
    paintHandles()
  }

  function onPointerDownCapture(event: ReactPointerEvent<HTMLDivElement>): void {
    justDragged.current = false
    if (inkActive || event.button !== 0) return
    if (!(event.target instanceof Element)) return
    // One gesture at a time. A second finger arriving mid-drag is ignored rather than
    // merged: two pointers writing one transform is how a shape jumps between fingers.
    if (gesture.current) return
    // Default show gesture: a single finger is a tap or a link, never a drag. Two fingers
    // move the shape under them by their midpoint. Mouse and pen keep the single-pointer
    // convention, and explicitly allowing resize/rotate keeps the old grips usable.
    if (
      touchMoveModeRef.current === 'two-finger' &&
      !allowTransformRef.current &&
      event.pointerType === 'touch'
    ) {
      if (touchGesture.current) return
      const target = event.target
      if (
        target.closest(
          'a, [role="link"], button, input, video, audio, .luocast-media-veil, .luocast-audio-panel'
        )
      ) {
        return
      }
      if (!moveEnabled) return
      const root = renderedSlide.current?.element
      const node = outermostNode(target)
      if (node && root && !root.contains(node)) return
      touches.current.set(event.pointerId, {
        pointerId: event.pointerId,
        node,
        x: event.clientX,
        y: event.clientY,
        startX: event.clientX,
        startY: event.clientY,
        hintShown: false
      })
      // Do not capture on pointerdown: a plain tap must reach the shape underneath so
      // links and animation triggers still fire. Capture is taken once the touch is known
      // to be a drag, or when the second finger starts a two-finger gesture.
      const contacts = Array.from(touches.current.values())
      const first = contacts.find((contact) => contact.node)
      const second = first ? contacts.find((contact) => contact !== first) : undefined
      if (first && second) startTwoFingerGesture(first, second, event.currentTarget)
      return
    }
    const target = event.target
    const handle = allowTransformRef.current ? handleUnder(target) : null
    let node: HTMLElement | null = null
    if (handle) {
      node = selectedRef.current ? nodeFor(selectedRef.current) : null
      if (!node) return
    } else {
      if (
        target.closest(
          'a, [role="link"], button, input, video, audio, .luocast-media-veil, .luocast-audio-panel'
        )
      ) {
        return
      }
      node = outermostNode(target)
      if (!node) {
        // A click on the page itself puts the grips away: that is the presenter saying
        // they are done with this shape.
        if (allowTransformRef.current) setSelected(null)
        return
      }
      const root = renderedSlide.current?.element
      if (!root || !root.contains(node)) return
      if (allowTransformRef.current) {
        const nodeId = node.dataset.rpvNodeId ?? ''
        if (nodeId && nodeId !== selectedRef.current) setSelected(nodeId)
      }
      // Grips are the only way to change a shape while moving is off; having selected it,
      // there is no drag to start.
      if (!moveEnabled) return
    }
    const id = node.dataset.rpvNodeId ?? ''
    if (!id) return
    const metrics = slideMetrics()
    const start = transformOf(transformsRef.current[id])
    const rect = node.getBoundingClientRect()
    const center = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
    gesture.current = {
      mode: handle === 'rotate' ? 'rotate' : handle ? 'resize' : 'move',
      pointerId: event.pointerId,
      node,
      nodeId: id,
      handle,
      startX: event.clientX,
      startY: event.clientY,
      start,
      last: start,
      box: measureBox(node),
      scale: metrics.scale,
      anchor: { x: node.offsetLeft, y: node.offsetTop },
      bounds: metrics.bounds,
      center,
      startAngle: pointerAngleDegrees(center, { x: event.clientX, y: event.clientY }),
      sessionKey: sessionKeyRef.current,
      generation: renderGeneration.current,
      moved: false
    }
    // The capture is what keeps a drag alive when the pointer leaves the shape, the slide
    // or the window. Without it the up happened outside the listener and a shape could be
    // left stuck halfway through a resize.
    capturePointer(event.currentTarget, event.pointerId)
  }

  function onPointerMoveCapture(event: ReactPointerEvent<HTMLDivElement>): void {
    const two = touchGesture.current
    if (two) {
      if (two.pointerIds.indexOf(event.pointerId) === -1) return
      if (!twoFingerStillValid(two)) {
        cancelTwoFingerGesture(event.pointerId)
        return
      }
      const contact = touches.current.get(event.pointerId)
      if (!contact) return
      contact.x = event.clientX
      contact.y = event.clientY
      const otherId = two.pointerIds[0] === event.pointerId ? two.pointerIds[1] : two.pointerIds[0]
      const other = touches.current.get(otherId)
      if (!other) return
      const dx = (contact.x + other.x) / 2 - two.startX
      const dy = (contact.y + other.y) / 2 - two.startY
      if (!two.moved && Math.abs(dx) < 3 && Math.abs(dy) < 3) return
      two.moved = true
      event.preventDefault()
      const next = constrainTransform(
        normaliseTransform({
          ...two.start,
          x: two.start.x + dx / two.scale,
          y: two.start.y + dy / two.scale
        }),
        two.box,
        two.bounds,
        two.anchor
      )
      two.last = next
      writeTransform(two.node, next)
      paintHandles()
      return
    }
    const contact = touches.current.get(event.pointerId)
    if (contact) {
      // Keep the contact current even before a second finger arrives. If the first finger
      // has already moved when the second lands, the gesture must start from where both
      // fingers actually are; using the pointerdown position would replay that travel as
      // the first two-finger delta and make the shape jump.
      contact.x = event.clientX
      contact.y = event.clientY
      const dx = event.clientX - contact.startX
      const dy = event.clientY - contact.startY
      if (contact.node && !contact.hintShown && (Math.abs(dx) >= 3 || Math.abs(dy) >= 3)) {
        contact.hintShown = true
        justDragged.current = true
        event.preventDefault()
        // Capture on the stage now rather than leaving the touch on the shape it landed
        // on. Raising the hint re-renders the show, the library replaces the slide nodes,
        // and the implicit capture on the old shape is lost; with the stage holding the
        // capture the contact survives until the finger lifts. Capturing only here keeps
        // plain taps on links and triggers working.
        capturePointer(event.currentTarget, event.pointerId)
        onTouchMoveBlockedRef.current?.()
      }
      return
    }
    const active = gesture.current
    if (!active || active.pointerId !== event.pointerId) return
    if (!gestureStillValid(active)) {
      cancelGesture(active.pointerId)
      return
    }
    const dx = event.clientX - active.startX
    const dy = event.clientY - active.startY
    // A grip answers a one-pixel nudge; moving a shape keeps a small dead zone so a
    // slightly shaky click does not shove a title off its place.
    const threshold = active.mode === 'move' ? 3 : 1
    if (!active.moved && Math.abs(dx) < threshold && Math.abs(dy) < threshold) return
    active.moved = true
    // Suppress the click a drag would otherwise deliver to a link underneath.
    event.preventDefault()
    let next: ElementTransform
    if (active.mode === 'rotate') {
      const delta = rotationDeltaDegrees(
        active.center,
        { x: active.startX, y: active.startY },
        { x: event.clientX, y: event.clientY }
      )
      // Shift snaps to 15 degrees, the step PowerPoint uses.
      next = rotateTransform(active.start, delta, { snap: event.shiftKey })
    } else if (active.mode === 'resize' && active.handle && active.handle !== 'rotate') {
      next = resizeTransform(
        active.start,
        active.handle,
        { dx: dx / active.scale, dy: dy / active.scale },
        active.box
      )
      next = constrainTransform(next, active.box, active.bounds, active.anchor)
    } else {
      next = constrainTransform(
        normaliseTransform({
          ...active.start,
          x: active.start.x + dx / active.scale,
          y: active.start.y + dy / active.scale
        }),
        active.box,
        active.bounds,
        active.anchor
      )
    }
    active.last = next
    // Only the shape being dragged is written per frame. Re-applying the whole slide on
    // every pointermove is what made a drag feel heavy.
    writeTransform(active.node, next)
    paintHandles()
  }

  function onPointerUpCapture(event: ReactPointerEvent<HTMLDivElement>): void {
    const two = touchGesture.current
    if (two && two.pointerIds.indexOf(event.pointerId) !== -1) {
      // Cleared before the capture is released, for the same reason as a one-pointer drag.
      touchGesture.current = null
      const stage = stageRef.current ?? event.currentTarget
      for (const id of two.pointerIds) {
        touches.current.delete(id)
        releasePointer(stage, id)
      }
      if (!twoFingerStillValid(two) || !two.moved) {
        if (two.sessionKey === sessionKeyRef.current) writeTransform(two.node, two.start)
        paintHandles()
        return
      }
      justDragged.current = true
      if (sameTransform(two.start, two.last)) {
        writeTransform(two.node, two.last)
        return
      }
      const before = isIdentityTransform(two.start) ? null : two.start
      const after = isIdentityTransform(two.last) ? null : two.last
      writeTransform(two.node, two.last)
      onTransformCommit?.(two.nodeId, before, after)
      if (onMoveCommit) {
        onMoveCommit(two.nodeId, { x: two.start.x, y: two.start.y }, {
          x: two.last.x,
          y: two.last.y
        })
      }
      return
    }
    if (touches.current.has(event.pointerId)) {
      touches.current.delete(event.pointerId)
      releasePointer(event.currentTarget, event.pointerId)
      return
    }
    const active = gesture.current
    if (!active || active.pointerId !== event.pointerId) return
    // Cleared before the capture is released: releasing fires lostpointercapture, and
    // that handler treats a live gesture as a cancellation.
    gesture.current = null
    releasePointer(event.currentTarget, event.pointerId)
    if (!gestureStillValid(active) || !active.moved) {
      // A page turn, a repaint, or a plain click: nothing changed, so nothing commits.
      // On a page turn the library may already have reused this element for the next
      // slide, so restoring the old baseline there would corrupt the new page.
      if (active.sessionKey === sessionKeyRef.current) writeTransform(active.node, active.start)
      paintHandles()
      return
    }
    justDragged.current = true
    if (sameTransform(active.start, active.last)) {
      writeTransform(active.node, active.last)
      return
    }
    const before = isIdentityTransform(active.start) ? null : active.start
    const after = isIdentityTransform(active.last) ? null : active.last
    writeTransform(active.node, active.last)
    onTransformCommit?.(active.nodeId, before, after)
    // A caller that only knows about moving still gets the x/y pair it understands.
    if (onMoveCommit && active.mode === 'move') {
      onMoveCommit(active.nodeId, { x: active.start.x, y: active.start.y }, {
        x: active.last.x,
        y: active.last.y
      })
    }
  }

  /**
   * Put a shape back and record nothing.
   *
   * A pointercancel is the browser taking the pointer back — a palm, a scroll, an app
   * switch. Committing there would write a change the presenter never finished, as an
   * undo step they could not place. lostpointercapture lands here too after a normal
   * release, but the gesture is already gone by then.
   */
  function cancelGesture(pointerId: number): void {
    const active = gesture.current
    if (!active || active.pointerId !== pointerId) return
    gesture.current = null
    if (active.sessionKey === sessionKeyRef.current) writeTransform(active.node, active.start)
    paintHandles()
  }

  function cancelPointer(pointerId: number): void {
    touches.current.delete(pointerId)
    const stage = stageRef.current
    if (stage) releasePointer(stage, pointerId)
    if (touchGesture.current && touchGesture.current.pointerIds.indexOf(pointerId) !== -1) {
      cancelTwoFingerGesture(pointerId)
      return
    }
    cancelGesture(pointerId)
  }

  /** The click that follows a drop belongs to the drop, not to the link under it. */
  function onClickCapture(event: ReactMouseEvent<HTMLDivElement>): void {
    if (justDragged.current) {
      justDragged.current = false
      // Capture phase, and stopping here: the library binds its own click listener on the
      // shape underneath and would navigate a second time on top of the host's decision.
      event.preventDefault()
      event.stopPropagation()
      return
    }
    routeLink(event)
  }

  // A slide that is replaced must not keep playing: the same element is reused for the
  // next slide, so a video left running would be heard over a different page.
  useEffect(() => {
    return () => {
      pauseMedia(renderedSlide.current?.element ?? null)
    }
  }, [slide.index])

  // A gesture belongs to the tab:page where it began. When the page changes, drop any
  // gesture or touch contact left behind: the next page may reuse the same node id and
  // element, so a stale move or release must not write to it, and stale contacts must
  // not block the next page's touches.
  useLayoutEffect(() => {
    const stage = stageRef.current
    const active = gesture.current
    if (active) {
      gesture.current = null
      if (stage) releasePointer(stage, active.pointerId)
    }
    const two = touchGesture.current
    if (two) {
      touchGesture.current = null
      for (const id of two.pointerIds) {
        touches.current.delete(id)
        if (stage) releasePointer(stage, id)
      }
    }
    for (const id of Array.from(touches.current.keys())) {
      if (stage) releasePointer(stage, id)
    }
    touches.current.clear()
  }, [sessionKey])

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
    // Text un-mirroring and script sizing are the library's own from 0.6.5. A second pass
    // here would halve a superscript twice and mirror flipped text back again.
    // Media shapes get a host-drawn start control instead of the library's plain
    // controls, and an audio shape keeps its authored icon.
    adaptMedia(root)
    applyElementTransforms(root)
    // A repaint recreates the shapes, so the grips have to be measured again around the
    // selected one; they are not library DOM and are never recreated with it.
    paintHandles()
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

  // Transforms and the selection can change without the viewer repainting, so the grips
  // are measured again after every render rather than only on a library render.
  useLayoutEffect(() => {
    paintHandles()
  })

  // A selection belongs to one page. Turning the page must not leave grips around a shape
  // that merely shares an id with the one that was selected.
  useEffect(() => {
    setSelected(null)
  }, [slide.index, presentation])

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
      // It is also where the click that follows a drag is stopped, before the link sees it.
      onClickCapture={onClickCapture}
      onKeyDownCapture={routeLinkKey}
      // Pointer capture on the stage: a drag that leaves the shape, the slide or the
      // window still reports its moves and its release here, so a shape can never be left
      // halfway through a gesture.
      onPointerDownCapture={onPointerDownCapture}
      onPointerMoveCapture={onPointerMoveCapture}
      onPointerUpCapture={onPointerUpCapture}
      onPointerCancelCapture={(event) => cancelPointer(event.pointerId)}
      onLostPointerCapture={(event) => {
        // Touch pointers have implicit capture on the shape they land on. Starting a
        // two-finger drag transfers that capture to the stage, which makes the old shape
        // emit lostpointercapture even though the pointer is still down. Only a loss of
        // the stage's own capture ends a gesture; a descendant's transfer does not.
        if (event.target !== event.currentTarget) return
        cancelPointer(event.pointerId)
      }}
      data-move-enabled={moveEnabled ? 'true' : 'false'}
      data-transform-enabled={allowElementTransform ? 'true' : 'false'}
      style={{
        cursor: moveEnabled ? 'grab' : undefined,
        // Without this a touch or pen drag is claimed by the browser for panning.
        touchAction: moveEnabled || allowElementTransform ? 'none' : undefined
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
          // Every render is a new generation of the DOM. A gesture that began in an older
          // one is holding an element the library has already replaced, so it must not
          // commit a transform to a node that is no longer on screen.
          renderGeneration.current += 1
          renderedSlide.current = { index, element }
          if (index === slide.index) {
            // The element is reused across slides, so a previous page may have left it
            // hidden while the viewer caught up. Clearing it here — not only in the layout
            // effect — is what stops a correct render from sitting invisible: the effect
            // runs when this component re-renders, and for a slide with no highlights that
            // can be seconds after the paint that mattered.
            element.style.visibility = ''
            // PowerPoint sizes a line that carries a stacked fraction from the formula's
            // own height; Chromium keeps the paragraph's line height and lets it overflow.
            // Restore the taller line before the overlay measures anything on the slide.
            // Tabs first: changing a tab column changes where text wraps, and the formula
            // and table passes below measure the wrapped result.
            applyHangingTabIndents(element)
            applyMathLineHeights(element, slide.size.width)
            applyTableRowHeights(element, tableNodes, slide.size.width)
            applyOverlay(element)
          } else if (onNavigateSlide) {
            element.style.visibility = 'hidden'
          }
        }}
        // The height must be given to the viewer, not just to its parent.
        //
        // The viewer writes its own --rpv-height as an INLINE style on its root, with a
        // default of min(76vh, 780px). An inline custom property on the element beats one
        // inherited from an ancestor, so the 100% set on .pptx-rpv-stage never reached it:
        // the workspace stayed shorter than the stage and the slide sat at the top with a
        // large empty band beneath it. Passing height here is the library's own seam, so
        // the value it writes is the one the stage actually has.
        height="100%"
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
      {/*
        The grips are host DOM, so they sit beside the viewer rather than inside the slide.
        The overlay covers the stage and lets every pointer through; only the grips
        themselves take one. They are absent unless the setting allows transforming, so a
        show that never asked for this looks exactly as it did before.
      */}
      {allowElementTransform && selected ? (
        <div
          ref={overlayRef}
          className="element-transform-overlay"
          data-testid="element-transform-overlay"
          data-empty="false"
          style={{ position: 'absolute', inset: 0, pointerEvents: 'none', zIndex: 2 }}
        >
          <div
            data-transform-frame
            style={{
              position: 'absolute',
              border: '1px solid #2563EB',
              boxSizing: 'border-box',
              pointerEvents: 'none'
            }}
          />
          <div
            data-transform-leader
            style={{
              position: 'absolute',
              width: '1px',
              background: '#2563EB',
              transform: 'translateX(-0.5px)',
              pointerEvents: 'none'
            }}
          />
          {([...HANDLES, 'rotate'] as GestureHandle[]).map((handle) => (
            <div
              key={handle}
              data-transform-handle={handle}
              role="presentation"
              style={
                handle === 'rotate'
                  ? {
                      position: 'absolute',
                      width: '12px',
                      height: '12px',
                      marginLeft: '-6px',
                      marginTop: '-6px',
                      borderRadius: '50%',
                      background: '#ffffff',
                      border: '2px solid #2563EB',
                      cursor: 'grab',
                      pointerEvents: 'auto',
                      touchAction: 'none'
                    }
                  : {
                      position: 'absolute',
                      width: '10px',
                      height: '10px',
                      marginLeft: '-5px',
                      marginTop: '-5px',
                      borderRadius: '2px',
                      background: '#ffffff',
                      border: '1px solid #2563EB',
                      pointerEvents: 'auto',
                      touchAction: 'none'
                    }
              }
            />
          ))}
        </div>
      ) : null}
    </div>
  )
}

/** The styles a node had before this component touched it. */
interface NodeBaseline {
  left: string
  top: string
  rotate: string
  scale: string
}

/**
 * One gesture in flight.
 *
 * It carries everything needed to finish or abandon itself without consulting React
 * state: the element, the transform it started from, the box and the scale the pointer is
 * measured against, and the tab:page and render generation it belongs to.
 */
interface TransformGesture {
  mode: 'move' | 'resize' | 'rotate'
  pointerId: number
  node: HTMLElement
  nodeId: string
  handle: GestureHandle | null
  startX: number
  startY: number
  /** The transform the shape had when the gesture began. */
  start: ElementTransform
  /** The transform of the last frame written; what a release would commit. */
  last: ElementTransform
  /** The shape as authored, in slide pixels. */
  box: { width: number; height: number }
  /** Screen pixels per slide pixel. */
  scale: number
  /** Where the deck put the shape, for keeping it on the page. */
  anchor: { x: number; y: number }
  bounds: { width: number; height: number }
  /** Rotation only: the shape's centre and the pointer's angle at the start. */
  center: { x: number; y: number }
  startAngle: number
  sessionKey: string
  generation: number
  moved: boolean
}

/** One finger touching the stage while two-finger move mode is active. */
interface TouchContact {
  pointerId: number
  /** The movable shape under the finger, or null when the finger is on the page. */
  node: HTMLElement | null
  x: number
  y: number
  startX: number
  startY: number
  /** Set once the blocked single-finger drag has raised its hint. */
  hintShown: boolean
}

/** A two-finger move in flight. The shape follows the midpoint of the two fingers. */
interface TwoFingerGesture {
  pointerIds: [number, number]
  /** Midpoint of the two fingers when the gesture began, in client pixels. */
  startX: number
  startY: number
  node: HTMLElement
  nodeId: string
  start: ElementTransform
  last: ElementTransform
  box: { width: number; height: number }
  scale: number
  anchor: { x: number; y: number }
  bounds: { width: number; height: number }
  sessionKey: string
  moved: boolean
}

/**
 * Take the pointer capture, when the environment has it.
 *
 * jsdom and old webviews have no setPointerCapture; the drag still works there, it just
 * stops reporting once the pointer leaves the stage.
 */
function capturePointer(target: Element, pointerId: number): void {
  const element = target as Element & { setPointerCapture?: (id: number) => void }
  if (typeof element.setPointerCapture !== 'function') return
  try {
    element.setPointerCapture(pointerId)
  } catch {
    // The pointer may already be gone, which is not an error worth surfacing.
  }
}

/** Let the pointer go, so the browser can deliver it to whatever comes next. */
function releasePointer(target: Element, pointerId: number): void {
  const element = target as Element & { releasePointerCapture?: (id: number) => void }
  if (typeof element.releasePointerCapture !== 'function') return
  try {
    element.releasePointerCapture(pointerId)
  } catch {
    // Releasing a capture that was never taken is harmless.
  }
}

/** Put a style property back the way the library had it, or remove it if it had none. */
function restoreStyle(node: HTMLElement, property: string, value: string): void {
  if (value) node.style.setProperty(property, value)
  else node.style.removeProperty(property)
}

/**
 * A slide-pixel offset added to the authored position.
 *
 * The authored left/top is a percentage of the slide, so the offset is added in the same
 * unit with calc(); writing a bare px there would throw the percentage away.
 */
function offsetValue(baseline: string, pixels: number): string {
  const value = roundTo(pixels)
  if (!baseline) return value === 0 ? '' : value + 'px'
  if (value === 0) return baseline
  return 'calc(' + baseline + ' + ' + value + 'px)'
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
