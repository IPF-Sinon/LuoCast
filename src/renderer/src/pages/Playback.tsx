import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { MouseEvent as ReactMouseEvent, ReactNode, WheelEvent as ReactWheelEvent } from 'react'
import type { AutoHideConfig, CategoryBinding, InkPage, InkStroke } from '@shared/types'
import {
  DEFAULT_SIDE_NAV_AUTO_HIDE,
  DEFAULT_TOOLBAR_AUTO_HIDE,
  SIDE_NAV_HOT_ZONE_PX,
  TOOLBAR_HOT_ZONE_PX
} from '@shared/types'
import { categoryOf } from '@shared/formats'
import { zh } from '@shared/strings.zh'
import { PALM_DEFAULT, clampPalmThreshold } from '../lib/palm'
import { useBoardVisibility } from '../lib/board-visibility'
import { ContextSubmenu } from '../components/ContextSubmenu'
import { DEFAULT_NAV_POSITION, useAppStore } from '../store'
import { RenderQueue, renderPageToCanvas } from '../lib/render'
import {
  MAX_HISTORY,
  canUndo,
  commitHistory,
  fromSnapshot,
  initHistory,
  toSnapshot,
  undoHistory,
  type HistoryEntry
} from '../lib/ink-history'
import { ElementTransformSession } from '../lib/element-transform-session'
import type { ElementTransform } from '../lib/element-transform'

/** One transform's change, for the batch entry below. */
interface TransformChange {
  nodeId: string
  before: ElementTransform | null
  after: ElementTransform | null
}

/**
 * One undoable change in a show.
 *
 * Ink and element transforms share one stack, so undo walks back in the order the
 * presenter worked instead of undoing every transform before every stroke. A finished
 * gesture is one entry however many frames it took, and a restore-all is one entry
 * however many shapes it moved — the presenter asked for one thing in both cases.
 */
type PageOp =
  | { kind: 'ink'; before: string[]; after: string[] }
  | { kind: 'transform'; nodeId: string; before: ElementTransform | null; after: ElementTransform | null }
  | { kind: 'transforms'; changes: TransformChange[] }
import type { HyperlinkAction, SlideModel } from '../lib/pptx/types'
import { PlayToolbar, type PlayTool, type PopoverKind } from '../components/PlayToolbar'
import { captureSlideSnapshot, type SlideSnapshot } from '../lib/slide-snapshot'
import { ExitInkDialog, type ExitInkAnswer } from '../components/ExitInkDialog'
import { SideNav } from '../components/SideNav'
import { BoardPager } from '../components/BoardPager'
import { InkLayer } from '../components/InkLayer'
import { Whiteboard, type WhiteboardSample } from '../components/Whiteboard'
import { PptxTransition } from '../components/PptxTransition'
import { PptxSlideView } from '../components/PptxSlideView'
import { MagnifierOverlay } from '../components/MagnifierOverlay'
import { DocxView, DocxColumnPage } from '../components/DocxView'
import { SheetView } from '../components/SheetView'
import {
  NativePageCanvas,
  PageCanvas,
  SingleColumnView,
  type PageBox,
  type SingleColumnController
} from '../components/SingleColumnView'
import { FloatingBallToolbar, type FabPosition } from '../components/FloatingBallToolbar'
// The reading workspace's styles are shared with Preview's inline reader, so they live in
// their own file rather than in playback.css.
import '../styles/reader.css'
import '../styles/playback.css'
import '../styles/pptx.css'
import { platform } from '../platform/api'

/** The ball position, kept locally because the settings record has no field for it. */
const FAB_POSITION_KEY = 'ppt-player.fab-position'

/** Reading a show opens with, before the saved binding is known. */
const FALLBACK_BINDING: CategoryBinding = { viewMode: 'slide', toolbarStyle: 'bar' }

function readFabPosition(): FabPosition | null {
  try {
    const raw = window.localStorage.getItem(FAB_POSITION_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<FabPosition>
    if (typeof parsed.x !== 'number' || typeof parsed.y !== 'number') return null
    return { x: parsed.x, y: parsed.y }
  } catch {
    return null
  }
}

function writeFabPosition(position: FabPosition): void {
  try {
    window.localStorage.setItem(FAB_POSITION_KEY, JSON.stringify(position))
  } catch {
    // A webview with storage disabled simply forgets the spot; nothing to do.
  }
}

export default function PlaybackPage() {
  const tabs = useAppStore((s) => s.tabs)
  const activeTabId = useAppStore((s) => s.activeTabId)
  const tab = useMemo(() => tabs.find((t) => t.tabId === activeTabId) ?? null, [tabs, activeTabId])

  /**
   * The two pieces of chrome the presenter can hide, each with its own state.
   *
   * They were one flag until now, which meant a single rule had to serve the bottom bar
   * and the side paging buttons at once. They are wanted at different times — the bar is
   * what an audience notices, the two edge buttons are not — so they hide on separate
   * schedules and are driven by separate settings.
   */
  const [toolbarVisible, setToolbarVisible] = useState(true)
  /** True while the presenter has put the bottom bar away by hand. */
  const barCollapsed = useRef(false)
  const [sideNavVisible, setSideNavVisible] = useState(true)
  /**
   * Whether the chrome may start hiding yet.
   *
   * Settings arrive after mount, so the first decision would otherwise be made against
   * the fallback schedule. Rather than poke early and correct afterwards — which would
   * re-show a bar the presenter had already watched fade — the first poke waits for this.
   * The initial value is true only in the sense that nothing is hidden until it flips.
   */
  const [chromeReady, setChromeReady] = useState(false)
  const [tool, setTool] = useState<PlayTool>('pointer')
  const { boardOpen, boardClosing, closeBoard, toggleBoard } = useBoardVisibility()
  /** The whiteboard supports several sheets; each keeps its own strokes. */
  const [boardPages, setBoardPages] = useState<InkStroke[][]>([[]])
  const [boardPageIndex, setBoardPageIndex] = useState(0)
  /**
   * The board's live sampling surface, for the magnifier.
   *
   * A ref rather than state: the board hands over its canvas and box, and the overlay reads
   * them when it repaints. Holding it in state would re-render the whole show on every
   * stroke just to hand over an object the overlay only reads.
   */
  const boardSampleRef = useRef<WhiteboardSample | null>(null)
  /** The host already told us the show ended; do not ask it to end again. */
  const leavingRef = useRef(false)
  /** The live slide ink canvas, composited into the magnifier. */
  const slideInkRef = useRef<HTMLCanvasElement | null>(null)
  /** Advances once per animation frame while a stroke or erasure is being painted. */
  const [inkRevision, setInkRevision] = useState(0)
  const inkPaintPending = useRef(false)
  const noteInkPaint = useCallback(() => {
    if (inkPaintPending.current) return
    inkPaintPending.current = true
    const schedule =
      typeof requestAnimationFrame === 'function'
        ? requestAnimationFrame
        : (callback: FrameRequestCallback) => window.setTimeout(callback, 16)
    schedule(() => {
      inkPaintPending.current = false
      setInkRevision((value) => value + 1)
    })
  }, [])
  /** Bumped whenever what the board shows changes, so an open lens repaints. */
  const [boardSampleVersion, setBoardSampleVersion] = useState(0)
  const [boardBackground, setBoardBackground] = useState<'paper' | 'blackboard'>('paper')
  const [toast, setToast] = useState('')
  /** True when the current toast is the bottom gesture hint rather than a top notice. */
  const [toastAtBottom, setToastAtBottom] = useState(false)
  const [penColor, setPenColor] = useState('#ef4444')
  // 2px reads as a pen on a projector; the old 5px default looked like a marker.
  const [penWidth, setPenWidth] = useState(2)
  const [eraserSize, setEraserSize] = useState(24)
  const [popover, setPopover] = useState<PopoverKind>(null)
  const [navPosition, setNavPosition] = useState<'bottom' | 'side'>(DEFAULT_NAV_POSITION)
  /**
   * Whether the magnifier box is open.
   *
   * Kept as its own state rather than a `PlayTool` value, so it does not sit in the
   * pen/eraser group and can be dismissed without disturbing which of those was selected.
   * It is exclusive with drawing all the same: a box you drag over the page while holding
   * a pen would be in the way of your own stroke, so switching it on parks the tool at the
   * pointer. Escape and the close button turn it off.
   *
   * Where the box sits, how big it is and how far it zooms all live inside
   * MagnifierOverlay: they are the overlay's own business, and Playback only needs to know
   * whether it is on screen.
   */
  const [magnifierOn, setMagnifierOn] = useState(false)
  /** Where the right-click menu is, in client coordinates. */
  const [menuAt, setMenuAt] = useState<{ x: number; y: number } | null>(null)

  // A show starts from the saved default; the context menu can turn it off for this show
  // only, which is the difference between "I never want this" and "not right now".
  useEffect(() => {
    let cancelled = false
    void platform()
      .getSettings()
      .then((settings) => {
        if (cancelled) return
        setMoveAllowed(settings.allowElementMove)
        setTransformAllowed(settings.allowElementTransform === true)
        setTwoFingerMove(settings.twoFingerElementMove !== false)
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [])
  const [keepToolbar, setKeepToolbar] = useState(true)
  const [inkOnExit, setInkOnExit] = useState<'ask' | 'keep' | 'discard'>('ask')
  /** Whether this show moved or rescaled anything, so the exit prompt can offer to keep it. */
  const [transformTouched, setTransformTouched] = useState(false)
  const [keepElementMove, setKeepElementMove] = useState(false)
  const [keepElementScale, setKeepElementScale] = useState(false)
  const [exitPrompt, setExitPrompt] = useState(false)
  /** True when this show changed the annotations, so exiting has something to ask about. */
  const [inkDirty, setInkDirty] = useState(false)
  const [palmThreshold, setPalmThreshold] = useState(PALM_DEFAULT)
  const [painted, setPainted] = useState(false)
  const [box, setBox] = useState({ width: 0, height: 0 })
  /** Per-trigger progress, reset whenever the page changes. */
  const [triggerState, setTriggerState] = useState<{ slide: SlideModel | null; progress: Record<string, number> }>({
    slide: null, progress: {}
  })
  const [transitionsOn, setTransitionsOn] = useState(true)
  /**
   * How this show is read.
   *
   * One piece of state rather than two: the view mode and the toolbar style are
   * written back together, and keeping them apart let the two drift during a switch.
   * Seeded from the category binding as soon as settings arrive.
   */
  const [binding, setBinding] = useState<CategoryBinding>(FALLBACK_BINDING)
  const { toolbarStyle } = binding
  const viewMode = tab?.viewMode ?? binding.viewMode
  const [ballOpen, setBallOpen] = useState(false)
  const [fabPosition, setFabPosition] = useState<FabPosition | null>(() => readFabPosition())

  const frameRef = useRef<HTMLDivElement | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const toolbarTimer = useRef<number | null>(null)
  const sideNavTimer = useRef<number | null>(null)
  const toastTimer = useRef<number | null>(null)
  const queue = useMemo(() => new RenderQueue(), [])
  /**
   * Undo stacks per slide, kept outside render so they survive repaints.
   *
   * One stack per page holds BOTH kinds of change — ink and element moves — in the order
   * they happened. The whiteboard keeps its own stack below and is untouched.
   */
  const opsRef = useRef<Record<string, PageOp[]>>({})
  /**
   * Where this show's elements have been moved, resized and turned.
   *
   * The session lives for the show, not for the document: nothing here reaches the file
   * and ending the show ends it. It is deliberately a separate store from the tab's own
   * state — saving ink never has to walk transforms, and a tab reopened from disk cannot
   * come back half-transformed by a drag that was never finished.
   */
  const session = useMemo(() => new ElementTransformSession(), [])
  /** Transform values at the start of the show, compared against the live session on exit. */
  const transformBaseline = useRef<Record<string, Record<string, ElementTransform>>>({})
  const syncTransformTouched = useCallback((): void => {
    const tabId = activeTabId ?? ''
    const pages = new Set([
      ...Object.keys(transformBaseline.current),
      ...session.pagesFor(tabId)
    ])
    let changed = false
    for (const pageName of pages) {
      const page = Number(pageName)
      const before = transformBaseline.current[page] ?? {}
      const after = session.read(tabId, page)
      const ids = new Set([...Object.keys(before), ...Object.keys(after)])
      for (const id of ids) {
        const a = before[id]
        const b = after[id]
        if (!a || !b) {
          if (a || b) changed = true
          continue
        }
        if (
          a.x !== b.x || a.y !== b.y || a.scaleX !== b.scaleX ||
          a.scaleY !== b.scaleY || a.rotationDeg !== b.rotationDeg
        ) {
          changed = true
        }
      }
    }
    setTransformTouched(changed)
  }, [activeTabId, session])

  /** Bumped when the session changes, so the slide view replays the page. */
  const [transformVersion, setTransformVersion] = useState(0)
  /** Whether elements can be dragged in THIS show; seeded from the saved default. */
  const [moveAllowed, setMoveAllowed] = useState(false)
  /** Whether the shape grips may appear in THIS show; seeded from the saved default. */
  const [transformAllowed, setTransformAllowed] = useState(false)
  /**
   * Whether a touch drag needs two fingers in THIS show; seeded from the saved default.
   *
   * Default on, so the first run already uses the two-finger presentation gesture; the
   * setting restores the old single-finger drag for anyone who prefers it.
   */
  const [twoFingerMove, setTwoFingerMove] = useState(true)
  /**
   * Undo stacks for the whiteboard, one per sheet.
   *
   * Separate from historyRef because a board sheet and a slide are different surfaces: the
   * board has its own pages, and undo on one must never reach the other. Keyed by sheet
   * index for the same reason the slide stacks are keyed by page — a clear on sheet 1
   * leaving sheet 2 alone is the whole point.
   *
   * Without a stack of its own the board's undo was `strokes.length > 0`, which is not a
   * history: clearing set the length to zero, the button greyed out, and the strokes were
   * gone for good.
   */
  const boardHistoryRef = useRef<Record<number, HistoryEntry>>({})
  /** Ink as it was when the show started, so "discard" can roll back. */
  const inkAtEntry = useRef<InkPage[]>([])
  /** The column view's imperative handle, used to follow the current page. */
  const columnRef = useRef<SingleColumnController | null>(null)

  const isNative = tab?.engineMode === 'native-pptx'
  /**
   * A Word document rendered natively.
   *
   * It shares the native engine mode with a deck because it travels through the
   * same container and the same part scheme, but it has no slides: its pages are
   * drawn by DocxView rather than by the slide stage.
   */
  const isDocx = isNative && categoryOf(tab?.filePath ?? '') === 'docx'
  /** A spreadsheet drawn natively: a grid, not a page. */
  const isSheet = isNative && categoryOf(tab?.filePath ?? '') === 'xls'
  const pageIndex = tab?.currentPage ?? 0
  const step = tab?.currentStep ?? 0
  const pageCount = tab?.pageCount ?? 0
  const doc = tab?.pdfDoc ?? null

  const showToast = useCallback((message: string, at: 'top' | 'bottom' = 'top'): void => {
    if (toastTimer.current) window.clearTimeout(toastTimer.current)
    setToastAtBottom(at === 'bottom')
    setToast(message)
    toastTimer.current = window.setTimeout(() => setToast(''), 3000)
  }, [])
  /** The bottom hint shown when a single finger tries to move an element in two-finger mode. */
  const showTouchMoveHint = useCallback(
    () => showToast('双指拖动元素可移动，当前缩放旋转未启用', 'bottom'),
    [showToast]
  )

  /**
   * How each piece of chrome hides, read through refs rather than closures.
   *
   * The old pokeChrome closed over keepToolbar/tool/ballOpen, so it was rebuilt every
   * time the tool changed, which in turn re-ran the effect that seeded the idle timer
   * and cancelled it mid-count. Reading through refs keeps both poke functions stable
   * for the life of the show.
   */
  const toolbarAutoHideRef = useRef<AutoHideConfig>(DEFAULT_TOOLBAR_AUTO_HIDE)
  const sideNavAutoHideRef = useRef<AutoHideConfig>(DEFAULT_SIDE_NAV_AUTO_HIDE)
  const keepToolbarRef = useRef(true)
  const toolRef = useRef<PlayTool>('pointer')
  const ballOpenRef = useRef(false)
  /** Mirrors chromeReady for the poke functions, which are stable and cannot close over it. */
  const chromeReadyRef = useRef(false)
  keepToolbarRef.current = keepToolbar
  toolRef.current = tool
  ballOpenRef.current = ballOpen

  /** The pointer is inside the bottom hot zone, so the bar must stay up. */
  const toolbarHotRef = useRef(false)
  /** The pointer is inside a side hot zone, so the side buttons must stay up. */
  const sideHotRef = useRef(false)

  /**
   * Bring the bottom toolbar up, and arm its hide timer.
   *
   * The always-mode check lives here rather than in pokeChrome, so that anything which
   * calls this function directly still gets it. A guard in the wrapper only protects
   * the callers that happen to go through the wrapper.
   */
  const pokeToolbar = useCallback((): void => {
    if (toolbarTimer.current) window.clearTimeout(toolbarTimer.current)
    // Before the settings arrive there is no schedule to honour, so show the bar and arm
    // nothing. Arming the fallback timer here would hide the bar on a delay the user never
    // chose, and only for the first few milliseconds of a show.
    if (!chromeReadyRef.current) {
      setToolbarVisible(true)
      return
    }
    const config = toolbarAutoHideRef.current
    if (config.mode === 'never') {
      setToolbarVisible(true)
      return
    }
    if (config.mode === 'always') {
      // Only the hot zone decides. Unconditionally showing the bar here is exactly the
      // bug that would turn "always hidden" into "always visible": any pointer movement
      // anywhere on screen would call it up.
      setToolbarVisible(toolbarHotRef.current)
      return
    }
    setToolbarVisible(true)
    // While a pen or eraser is active the bar stays put, so the presenter never loses
    // the undo button in the middle of writing.
    if (keepToolbarRef.current && toolRef.current !== 'pointer') return
    // An open menu is a decision in progress: fading it out mid-reach would be rude.
    if (ballOpenRef.current) return
    const ms = Math.max(1, config.seconds) * 1000
    toolbarTimer.current = window.setTimeout(() => setToolbarVisible(false), ms)
  }, [])

  /** Bring the side paging buttons up, and arm their own hide timer. */
  const pokeSideNav = useCallback((): void => {
    if (sideNavTimer.current) window.clearTimeout(sideNavTimer.current)
    if (!chromeReadyRef.current) {
      setSideNavVisible(true)
      return
    }
    const config = sideNavAutoHideRef.current
    if (config.mode === 'never') {
      setSideNavVisible(true)
      return
    }
    if (config.mode === 'always') {
      setSideNavVisible(sideHotRef.current)
      return
    }
    setSideNavVisible(true)
    // The side buttons have no ink exception: writing happens on the page, not on the
    // paging buttons, so there is no reason for them to stay out while a pen is active.
    const ms = Math.max(1, config.seconds) * 1000
    sideNavTimer.current = window.setTimeout(() => setSideNavVisible(false), ms)
  }, [])

  /**
   * Both at once.
   *
   * Kept as the name the call sites already use (next/prev, the stage, the toolbar).
   * The always-mode guards are inside the two functions above, not here, so calling
   * pokeToolbar on its own is still correct.
   */
  const pokeChrome = useCallback((): void => {
    // A bar the presenter collapsed stays down until the pointer comes back to the bottom
    // edge: otherwise the next mousemove would bring it straight back and the button would
    // look broken. Hovering the edge is how it returns, in every auto-hide mode.
    if (barCollapsed.current) {
      pokeSideNav()
      return
    }
    pokeToolbar()
    pokeSideNav()
  }, [pokeToolbar, pokeSideNav])

  /**
   * Track the pointer against the two hot zones.
   *
   * Only always-mode uses this, and the decision has to be made from the raw event
   * rather than from a state update: a mousemove fires dozens of times a second, and
   * routing each one through React state would re-render the whole stage.
   */
  const trackHotZones = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>): void => {
      const bottom = window.innerHeight - event.clientY <= TOOLBAR_HOT_ZONE_PX
      if (bottom && barCollapsed.current) {
        barCollapsed.current = false
        setToolbarVisible(true)
      }
      const side =
        event.clientX <= SIDE_NAV_HOT_ZONE_PX ||
        window.innerWidth - event.clientX <= SIDE_NAV_HOT_ZONE_PX
      if (bottom !== toolbarHotRef.current) {
        toolbarHotRef.current = bottom
        // Entering the zone opens the bar; leaving it closes the bar. The close is done
        // here rather than by the timer because there is no timer in always mode.
        if (toolbarAutoHideRef.current.mode === 'always') setToolbarVisible(bottom)
      }
      if (side !== sideHotRef.current) {
        sideHotRef.current = side
        if (sideNavAutoHideRef.current.mode === 'always') setSideNavVisible(side)
      }
    },
    []
  )

  /**
   * The pointer left the window, so it is no longer in either hot zone.
   *
   * Without this an always-mode bar opened at the bottom edge would stay open forever: the
   * pointer is now over another window, so no further mousemove ever arrives to say it left.
   */
  const releaseHotZones = useCallback((): void => {
    if (toolbarHotRef.current) {
      toolbarHotRef.current = false
      if (toolbarAutoHideRef.current.mode === 'always') setToolbarVisible(false)
    }
    if (sideHotRef.current) {
      sideHotRef.current = false
      if (sideNavAutoHideRef.current.mode === 'always') setSideNavVisible(false)
    }
  }, [])

  /**
   * Build the slide model for the page the presenter is on.
   *
   * react-pptx parses the whole archive at open time, so there is no per-slide parse to
   * wait for any more: the model is derived from the page index and the deck's timing.
   * PptxSlideView needs an index, a size and the animation metadata; the elements come
   * from the library's own rendering.
   */
  const slide = useMemo<SlideModel | null>(() => {
    if (!isNative || isDocx || !tab?.pptxParsed) return null
    return {
      index: pageIndex,
      size: tab.pageSizes[pageIndex] ?? tab.pageSizes[0] ?? { width: 1280, height: 720 },
      elements: [],
      steps: tab.pptxTiming?.[pageIndex]?.steps ?? [],
      triggers: tab.pptxTiming?.[pageIndex]?.triggers ?? {},
      hasComplexObjects: false
    }
  }, [isNative, isDocx, tab?.pptxParsed, tab?.pptxTiming, tab?.pageSizes, pageIndex])

  // Shape IDs are local to a slide. Clear the track state before committing the new slide.
  if (triggerState.slide !== slide) setTriggerState({ slide, progress: {} })
  const triggerProgress = triggerState.progress

  const totalSteps = slide?.steps.length ?? 0

  /**
   * Advance one step.
   *
   * Step first, page second: this is what makes a teaching deck work, where the
   * question is on the slide and each answer appears on a further click.
   */
  const next = useCallback((): void => {
    if (!tab) return
    const store = useAppStore.getState()
    if (isNative && step < totalSteps) {
      store.setStep(tab.tabId, step + 1)
      pokeChrome()
      return
    }
    if (pageIndex < pageCount - 1) {
      store.setPage(tab.tabId, pageIndex + 1)
      pokeChrome()
      return
    }
    showToast(zh.playback.endOfDeck)
  }, [tab, isNative, step, totalSteps, pageIndex, pageCount, pokeChrome, showToast])

  /** Rewind one step, landing at the end of the previous page when at step 0. */
  const prev = useCallback((): void => {
    if (!tab) return
    const store = useAppStore.getState()
    if (isNative && step > 0) {
      store.setStep(tab.tabId, step - 1)
      pokeChrome()
      return
    }
    if (pageIndex > 0) {
      const target = pageIndex - 1
      store.setPage(tab.tabId, target)
      // Entering a previous page from behind should show it fully revealed.
      if (isNative) {
        const steps = tab.pptxTiming?.[target]?.steps.length ?? 0
        useAppStore.getState().setStep(tab.tabId, steps)
      }
      pokeChrome()
      return
    }
    showToast(zh.playback.startOfDeck)
  }, [tab, isNative, step, pageIndex, pokeChrome, showToast])

  /**
   * Jump to a slide by index, for a shape carrying a hyperlink.
   *
   * Unlike next and prev, a link states its destination, so the click steps over however
   * many pages lie between. The target is entered fully revealed: a link into the middle
   * of a page's build is almost never what the deck meant, and the buttons that do this
   * (a "back" arrow, numbered tabs) are page-level navigation.
   *
   * Out-of-range targets are ignored rather than clamped. A link to a slide the deck no
   * longer has is a stale deck, and silently landing somewhere else would hide that.
   */
  const goToSlide = useCallback(
    (index: number): void => {
      if (!tab) return
      if (index < 0 || index >= pageCount || index === pageIndex) return
      const store = useAppStore.getState()
      store.setPage(tab.tabId, index)
      if (isNative) {
        const steps = tab.pptxTiming?.[index]?.steps.length ?? 0
        useAppStore.getState().setStep(tab.tabId, steps)
      }
      pokeChrome()
    },
    [tab, isNative, pageCount, pageIndex, pokeChrome]
  )

  /** Follow a link's built-in action. These name no target, so they land where next/prev do. */
  const followAction = useCallback(
    (action: HyperlinkAction): void => {
      if (action === 'next') {
        next()
        return
      }
      if (action === 'prev') {
        prev()
        return
      }
      goToSlide(action === 'first' ? 0 : pageCount - 1)
    },
    [next, prev, goToSlide, pageCount]
  )

  /**
   * Open an external address in the system browser.
   *
   * Through the shell rather than window.open: this is a desktop app, and a link in a deck
   * belongs in the user's real browser, not in a window with no address bar and no way
   * back. The failure is reported rather than swallowed — a link that does nothing is
   * indistinguishable from a link that was not parsed.
   */
  const openExternal = useCallback(
    (url: string): void => {
      void platform()
        .openUrl(url)
        .catch(() => showToast(zh.playback.openLinkFailed))
    },
    [showToast]
  )

  useEffect(() => {
    // The first decision waits for the real settings; see chromeReady. The timers are
    // still cleared on unmount whether or not that ever happened.
    if (chromeReady) pokeChrome()
    return () => {
      if (toolbarTimer.current) window.clearTimeout(toolbarTimer.current)
      if (sideNavTimer.current) window.clearTimeout(sideNavTimer.current)
      if (toastTimer.current) window.clearTimeout(toastTimer.current)
    }
  }, [chromeReady, pokeChrome])

  /**
   * Follow the current page in the column view.
   *
   * The keyboard and the side navigation move the tab, not the scroller, so the
   * column has to be told; and because it is told the same way the column tells the
   * tab, both directions converge instead of fighting each other.
   */
  useEffect(() => {
    if (viewMode !== 'single-column') return
    columnRef.current?.scrollToPage(pageIndex)
  }, [viewMode, pageIndex])

  // One stable key listener reading the latest handlers through a ref.
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      // The exit dialog owns the keyboard while open; its own focus trap handles Escape.
      if (exitPrompt) return
      // A focused text field owns the keyboard. Without this, typing a page number into the
      // side bar's jump field paged through the deck on every arrow key and left the show on
      // Escape, which made the field impossible to use.
      const target = event.target
      if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) return
      if (target instanceof HTMLElement && target.isContentEditable) return
      const state = stateRef.current
      const key = event.key
      switch (key) {
        case 'ArrowRight':
        case 'ArrowDown':
        case 'PageDown':
        case ' ':
        case 'n':
        case 'N':
          event.preventDefault()
          state.next()
          return
        case 'ArrowLeft':
        case 'ArrowUp':
        case 'PageUp':
        case 'p':
        case 'P':
          event.preventDefault()
          state.prev()
          return
        case 'Escape':
          // The menu is the most recent thing opened, so it goes first.
          if (state.menuOpen) {
            state.closeMenu()
            return
          }
          if (state.ballOpen) {
            setBallOpen(false)
            return
          }
          // The magnifier goes before the show: a presenter who opened it to read a
          // formula expects Escape to put it away, not to end the presentation they are in
          // the middle of. It stays first among the things it could close, because it is
          // the most recently opened and the most transient.
          if (state.magnifierOn) {
            state.setMagnifierOn(false)
            return
          }
          if (state.boardOpen) {
            state.closeBoard()
            return
          }
          // Escape leaves straight away; only the explicit end button asks.
          state.exitNow()
          return
        case 'd':
        case 'D':
          // The lens stays open across a board toggle. It samples whatever is on screen —
          // the board when the board is down, the slide when it is not — so closing it
          // here would take away a tool the presenter was still using.
          state.toggleBoard()
          return
        case 'b':
        case 'B':
        case '.':
          setTool((t) => (t === 'pointer' ? 'pen' : 'pointer'))
          return
        case 'e':
        case 'E':
          setTool((t) => (t === 'eraser' ? 'pointer' : 'eraser'))
          return
        case 'l':
        case 'L':
          // The lens is a toggle, not a mode: it does not disturb whichever pen is in the
          // presenter's hand, and it works over the board as well as over the slide.
          state.setMagnifierOn((on) => !on)
          return
        case 'u':
        case 'U':
          // Same rule as Ctrl+Z: undo applies to the surface on screen.
          if (state.boardOpen) state.undoBoard()
          else undoStroke()
          return
        case 'z':
        case 'Z':
          if (event.ctrlKey) {
            event.preventDefault()
            // The board is what the presenter is looking at, so it is what undo steps
            // back. Reaching through it to the slide underneath would restore a stroke
            // nobody can see while the sheet on screen stayed as it was.
            if (state.boardOpen) state.undoBoard()
            else undoStroke()
          }
          return
        default:
          return
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
    // undoStroke closes over pageIndex; rebinding on page change is cheap and keeps
    // the handler honest.
  }, [pageIndex, exitPrompt])

  useEffect(() => {
    const frame = frameRef.current
    if (!frame) return
    const measure = (): void => setBox({ width: frame.clientWidth, height: frame.clientHeight })
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(frame)
    return () => observer.disconnect()
  }, [isNative, tab?.status])

  // PDF path: render the page into the box CSS has already sized.
  useEffect(() => {
    if (isNative) return
    const frame = frameRef.current
    if (!doc || !frame) return
    const rect = frame.getBoundingClientRect()
    if (rect.width < 32 || rect.height < 32) return

    let cancelled = false
    const controller = new AbortController()

    void (async () => {
      try {
        const bitmap = await queue.run(() =>
          renderPageToCanvas({
            doc,
            pageNumber: pageIndex + 1,
            boxWidth: rect.width,
            boxHeight: rect.height,
            dpr: Math.min(2, window.devicePixelRatio || 1),
            signal: controller.signal
          })
        )
        if (cancelled) return
        const canvas = canvasRef.current
        if (!canvas) return
        canvas.width = bitmap.width
        canvas.height = bitmap.height
        canvas.getContext('2d')?.drawImage(bitmap.canvas, 0, 0)
        setPainted(true)
      } catch {
        // Cancelled by a page change.
      }
    })()

    return () => {
      cancelled = true
      controller.abort()
    }
  }, [doc, pageIndex, box.width, box.height, queue, isNative])

  const decorations = tab?.decorations
  const rawStrokes = tab?.ink.find((p) => p.pageIndex === pageIndex)?.strokes ?? []
  const currentStrokes = decorations?.ink === false ? [] : rawStrokes

  // Snapshot the annotations once when the show opens; "discard" restores exactly this.
  const capturedEntry = useRef(false)
  useEffect(() => {
    if (capturedEntry.current) return
    const current = useAppStore.getState().tabs.find((x) => x.tabId === activeTabId)
    if (!current) return
    capturedEntry.current = true
    inkAtEntry.current = current.ink
    // Kept placements live in the same annotation file, so the show starts already
    // arranged the way the last one was left. Without this the save existed but nothing
    // ever read it back.
    for (const page of current.ink) {
      const saved = page.transforms ?? []
      if (saved.length === 0) continue
      const asTransforms: Record<string, ElementTransform> = {}
      for (const entry of saved) {
        asTransforms[entry.nodeId] = {
          x: entry.x,
          y: entry.y,
          scaleX: entry.scaleX,
          scaleY: entry.scaleY,
          rotationDeg: entry.rotationDeg
        }
      }
      session.hydrate(current.tabId, page.pageIndex, asTransforms)
    }
    // Snapshot every page after hydration: reset/undo must compare against the show's
    // starting point, not a boolean that only ever turns on.
    const baseline: Record<string, Record<string, ElementTransform>> = {}
    for (const page of current.ink) {
      baseline[page.pageIndex] = { ...session.read(current.tabId, page.pageIndex) }
    }
    transformBaseline.current = baseline
    if (current.ink.some((page) => (page.transforms ?? []).length > 0)) {
      setTransformVersion((value) => value + 1)
    }
  }, [activeTabId, session])

  const persistInk = useCallback(
    (pages: InkPage[]): void => {
      const deckId = useAppStore.getState().tabs.find((t) => t.tabId === activeTabId)?.deckId
      // inkDirty is cleared only once the write has actually succeeded. Marking it clean
      // optimistically would let a failed write close the tab silently and lose the
      // strokes the prompt exists to protect.
      if (activeTabId) useAppStore.getState().updateTab(activeTabId, { ink: pages, inkDirty: true })
      if (deckId) {
        void platform()
          .saveInk(deckId, pages)
          .then(() => {
            if (activeTabId) useAppStore.getState().updateTab(activeTabId, { inkDirty: false })
          })
          .catch(() => {
            // Left dirty on purpose: the strokes are still only in memory, so the close
            // path must keep asking about them.
          })
      }
    },
    [activeTabId]
  )

  /** The stack for one page of one tab. */
  const pageKey = useCallback(
    (page: number): string => (activeTabId ?? '') + ':' + page,
    [activeTabId]
  )

  const pushOp = useCallback(
    (page: number, op: PageOp): void => {
      const key = pageKey(page)
      const stack = opsRef.current[key] ?? []
      stack.push(op)
      // The same 50-step bound the ink history had, so memory cannot grow forever.
      opsRef.current[key] = stack.length > MAX_HISTORY ? stack.slice(-MAX_HISTORY) : stack
    },
    [pageKey]
  )

  const slideCanUndo = useCallback(
    (page: number): boolean => (opsRef.current[pageKey(page)] ?? []).length > 0,
    [pageKey]
  )

  /**
   * Record a finished stroke against the page it was drawn on.
   *
   * The page is a parameter rather than the current page index: in the column view
   * every page carries its own ink layer, and the reader may draw on any of them.
   */
  const commitStrokeOn = useCallback(
    (page: number, stroke: InkStroke): void => {
      const current = useAppStore.getState().tabs.find((t) => t.tabId === activeTabId)
      if (!current) return
      const pageStrokes = current.ink.find((p) => p.pageIndex === page)?.strokes ?? []
      const exists = current.ink.some((p) => p.pageIndex === page)
      const nextPages = exists
        ? current.ink.map((p) => (p.pageIndex === page ? { ...p, strokes: [...p.strokes, stroke] } : p))
        : [...current.ink, { pageIndex: page, strokes: [stroke] }]
      // Remember the pre-stroke state so undo can step back through it, in order with any
      // element moves made around it.
      pushOp(page, {
        kind: 'ink',
        before: toSnapshot(pageStrokes),
        after: toSnapshot([...pageStrokes, stroke])
      })
      persistInk(nextPages)
      setInkDirty(true)
    },
    [activeTabId, persistInk, pushOp]
  )

  const commitStroke = useCallback(
    (stroke: InkStroke): void => commitStrokeOn(pageIndex, stroke),
    [commitStrokeOn, pageIndex]
  )

  /** Step back one history entry. Clearing is undoable exactly like a stroke. */
  const undoStroke = useCallback((): void => {
    const current = useAppStore.getState().tabs.find((t) => t.tabId === activeTabId)
    if (!current) return
    const key = pageKey(pageIndex)
    const stack = opsRef.current[key] ?? []
    const last = stack.pop()
    if (!last) return
    opsRef.current[key] = stack

    if (last.kind === 'transform' || last.kind === 'transforms') {
      // A gesture is undone by putting the shape back where it was. A restore-all is ONE
      // step for the same reason: the presenter asked for one thing, and undoing it shape
      // by shape would take as many presses as there were shapes on the page.
      const changes: Array<{ nodeId: string; transform: ElementTransform | null }> =
        last.kind === 'transform'
          ? [{ nodeId: last.nodeId, transform: last.before }]
          : last.changes.map((change) => ({ nodeId: change.nodeId, transform: change.before }))
      session.writeMany(activeTabId ?? '', pageIndex, changes)
      syncTransformTouched()
      setTransformVersion((value) => value + 1)
      return
    }

    const restored = fromSnapshot<InkStroke>(last.before)
    const exists = current.ink.some((p) => p.pageIndex === pageIndex)
    const nextPages = exists
      ? current.ink.map((p) => (p.pageIndex === pageIndex ? { ...p, strokes: restored } : p))
      : [...current.ink, { pageIndex, strokes: restored }]
    persistInk(nextPages)
    setInkDirty(true)
  }, [activeTabId, pageIndex, persistInk, pageKey, syncTransformTouched])

  const clearInk = useCallback((): void => {
    const current = useAppStore.getState().tabs.find((t) => t.tabId === activeTabId)
    if (!current) return
    // Hidden ink is still the reader's work. Clearing it while it is invisible deletes
    // content the presenter cannot see, so the switch has to be turned back on first.
    if (decorations?.ink === false) {
      showToast('批注已隐藏，先勾选“显示修饰 → 批注”再清除')
      return
    }
    // Clearing is recorded as a change, so one undo brings every stroke back.
    pushOp(pageIndex, { kind: 'ink', before: toSnapshot(rawStrokes), after: [] })
    const nextPages = current.ink.map((p) => (p.pageIndex === pageIndex ? { ...p, strokes: [] } : p))
    persistInk(nextPages)
    setInkDirty(true)
  }, [activeTabId, pageIndex, persistInk, rawStrokes, pushOp, decorations?.ink, showToast])

  /** This page's transforms, for the slide view. The version is the change signal. */
  const currentTransforms = useMemo(
    () => {
      const stored = session.read(activeTabId ?? '', pageIndex)
      const out: Record<string, ElementTransform> = {}
      const showMove = decorations?.move !== false
      const showScale = decorations?.scale !== false
      for (const [nodeId, value] of Object.entries(stored)) {
        out[nodeId] = {
          x: showMove ? value.x : 0,
          y: showMove ? value.y : 0,
          scaleX: showScale ? value.scaleX : 1,
          scaleY: showScale ? value.scaleY : 1,
          rotationDeg: showScale ? value.rotationDeg : 0
        }
      }
      return out
    },
    [session, activeTabId, pageIndex, transformVersion, decorations]
  )

  /**
   * Share the page as it looks right now.
   *
   * The snapshot is taken from the live DOM: the step the presenter stopped on, the
   * elements they dragged and the ink they drew. Only the picture is written; the deck
   * on disk is never touched.
   */
  const sharePage = useCallback(
    async (format: 'png' | 'html'): Promise<void> => {
      const root = frameRef.current
      if (!root || !tab || tab.status !== 'ready') return
      let snapshot: SlideSnapshot
      try {
        snapshot = await captureSlideSnapshot({
          root,
          inkLayer: root.querySelector<HTMLCanvasElement>('canvas.ink-layer'),
          state: {
            tab: tab.title,
            deck: tab.title,
            page: pageIndex,
            pageCount,
            step,
            triggerProgress,
            transform: currentTransforms,
            // Sharing always includes the annotations the presenter actually drew, even
            // when the temporary display switch hides them on screen.
            strokes: rawStrokes
          }
        })
      } catch (error) {
        // A page that changed mid-capture is a retry, not a crash: say so and stop.
        showToast(error instanceof Error ? error.message : String(error))
        return
      }
      try {
        const result = await platform().saveSlideSnapshot({
          pngBase64: snapshot.pngBase64,
          format,
          title: tab.title,
          pageIndex,
          pageCount
        })
        // Cancelling is not an error: nothing was written, so nothing is said.
        if (!result.saved) return
        // Say it worked. A warning about the capture is not a substitute for the one thing
        // the presenter needs to know: the file exists. Before, a successful save was silent
        // and only the rare warning appeared, which read as "nothing happened".
        const saved =
          format === 'html'
            ? '本页已保存为 HTML'
            : '本页已保存为图片' + (result.path ? '：' + result.path : '')
        // One message, not two: a second toast would replace the first within the same tick,
        // and the warning is a caveat on the save, not a separate event.
        showToast(snapshot.warnings.length > 0 ? saved + '（' + snapshot.warnings[0] + '）' : saved)
      } catch (error) {
        showToast(error instanceof Error ? error.message : String(error))
      }
    },
    [tab, pageIndex, pageCount, step, triggerProgress, currentTransforms, currentStrokes, showToast]
  )

  /**
   * Record a finished move, resize or rotation: one step on the stack undo walks.
   *
   * A transform is view state, so this never marks the tab dirty and never calls saveInk.
   * Writing it is also where a gesture that produced nothing is dropped: the session
   * compares against what it already holds.
   */
  const commitTransform = useCallback(
    (nodeId: string, before: ElementTransform | null, after: ElementTransform | null): void => {
      if (!session.write(activeTabId ?? '', pageIndex, nodeId, after)) return
      syncTransformTouched()
      pushOp(pageIndex, { kind: 'transform', nodeId, before, after })
      setTransformVersion((value) => value + 1)
    },
    [session, activeTabId, pageIndex, pushOp, syncTransformTouched]
  )

  /** Put this page's elements back where the deck had them. Undoable as one step. */
  const resetTransforms = useCallback((): void => {
    const page = session.snapshot(activeTabId ?? '', pageIndex)
    const changes: TransformChange[] = Object.entries(page).map(([nodeId, before]) => ({
      nodeId,
      before,
      after: null
    }))
    if (changes.length === 0) return
    session.writeMany(
      activeTabId ?? '',
      pageIndex,
      changes.map((change) => ({ nodeId: change.nodeId, transform: null }))
    )
    pushOp(pageIndex, { kind: 'transforms', changes })
    // Resetting is a change only when the page no longer matches its show-entry state.
    syncTransformTouched()
    setTransformVersion((value) => value + 1)
  }, [session, activeTabId, pageIndex, pushOp])

  /** Leave the show immediately, without touching the annotations. */
  const leaveNow = useCallback((): void => {
    if (leavingRef.current) return
    leavingRef.current = true
    void platform().exitPlayback()
  }, [])

  /**
   * End the show, asking about annotations when the presenter has drawn something.
   *
   * The question only appears if this session actually changed the ink: asking every
   * time would be noise for a show where nothing was drawn.
   */
  /**
   * Leave immediately, without asking.
   *
   * Used for Escape and for the window losing fullscreen: those are the presenter
   * leaving in a hurry, and a modal that traps them in the show is worse than
   * applying the default.
   */

  /**
   * Whether the window is fullscreen.
   *
   * Tracked here because the floating ball shows a fullscreen toggle: a presenter who
   * opened the show windowed had no way back to fullscreen without leaving it, and the
   * "end show" button was the only thing in that spot.
   */
  const [fullscreen, setFullscreen] = useState(false)

  useEffect(() => {
    let cancelled = false
    void platform()
      .isFullscreen()
      .then((on) => {
        if (!cancelled) setFullscreen(on)
      })
      .catch(() => undefined)
    // The host reports the window state as it changes, so the button label and the icon
    // follow the real window instead of guessing how long a transition takes.
    const off = platform().onWindowState((state) => setFullscreen(state.fullscreen))
    return () => {
      cancelled = true
      off()
    }
  }, [])

  const toggleFullscreen = useCallback((): void => {
    void platform()
      .setFullscreen(!fullscreen)
      .then((actual) => setFullscreen(actual))
      .catch(() => undefined)
  }, [fullscreen])

  const exitShow = useCallback((): void => {
    // A show that only moved something still has something to ask about: the old test
    // looked at ink alone, so a presenter who dragged an answer and drew nothing was never
    // offered the chance to keep the new position.
    const hasChanges = inkDirty || transformTouched
    if (!hasChanges || inkOnExit === 'keep') {
      leaveNow()
      return
    }
    if (inkOnExit === 'discard') {
      // Roll back to the state the deck had when the show began.
      persistInk(inkAtEntry.current)
      setInkDirty(false)
      leaveNow()
      return
    }
    setExitPrompt(true)
  }, [inkDirty, transformTouched, inkOnExit, leaveNow, persistInk])

  /**
   * Write the transforms the presenter asked to keep into the deck's annotation file.
   *
   * They live beside the strokes rather than in a file of their own so one open reads a
   * single document's annotations in one request, and so clearing a deck's annotations
   * clears everything the deck remembers.
   *
   * What is kept is what the show left in the session: the presenter sees the result, and
   * that is what should come back. A component that is not kept returns to the state the
   * session held when the show started, which already includes anything kept before.
   */
  const persistKeptTransforms = useCallback(
    async (
      answer: ExitInkAnswer,
      /** The strokes to write beside the transforms; without them the file is stale. */
      strokes: InkPage[]
    ): Promise<string | null> => {
      const tabId = activeTabId ?? ''
      const deckId = useAppStore.getState().tabs.find((t) => t.tabId === tabId)?.deckId
      if (!deckId) return null
      try {
        // The strokes come from the live tab, not from a fresh read of the file.
        //
        // This used to load the file and write it back whole, so everything drawn during
        // the show was replaced by whatever the file held when the dialog was answered —
        // the session's own annotations were discarded by the save meant to keep them.
        const byPage = new Map<number, InkPage>(
          strokes.map((page) => [page.pageIndex, { ...page, transforms: [...(page.transforms ?? [])] }])
        )
        // Include pages that were in the show-entry baseline even when the session no longer
        // has an entry: resetting a saved transform removes it from the session map, and
        // only iterating live pages left the old transform on disk to resurrect next time.
        const touchedPages = new Set([
          ...Object.keys(transformBaseline.current).map(Number),
          ...session.pagesFor(tabId)
        ])
        for (const pageIndex of touchedPages) {
          const kept = session.read(tabId, pageIndex)
          const page = byPage.get(pageIndex) ?? { pageIndex, strokes: [] }
          const existing = new Map((page.transforms ?? []).map((entry) => [entry.nodeId, entry]))
          const keptIds = new Set(Object.keys(kept))
          for (const nodeId of Array.from(existing.keys())) {
            if (!keptIds.has(nodeId) && answer.keepElementMove && answer.keepElementScale) {
              existing.delete(nodeId)
            }
          }
          for (const [nodeId, transform] of Object.entries(kept)) {
            const previous = existing.get(nodeId)
            const next = { nodeId, ...transform }
            existing.set(nodeId, {
              nodeId,
              // A component the presenter chose not to keep returns to the entry baseline,
              // which is what the previous entries held.
              x: answer.keepElementMove ? next.x : previous?.x ?? 0,
              y: answer.keepElementMove ? next.y : previous?.y ?? 0,
              scaleX: answer.keepElementScale ? next.scaleX : previous?.scaleX ?? 1,
              scaleY: answer.keepElementScale ? next.scaleY : previous?.scaleY ?? 1,
              rotationDeg: answer.keepElementScale ? next.rotationDeg : previous?.rotationDeg ?? 0
            })
          }
          page.transforms = [...existing.values()]
          byPage.set(pageIndex, page)
        }
        const saved = [...byPage.values()].filter(
          (page) => page.strokes.length > 0 || (page.transforms ?? []).length > 0
        )
        await platform().saveInk(deckId, saved)
        // Keep the in-memory copy in step with what was written, so the preview and a
        // later show read the kept placements without a round trip to disk.
        if (activeTabId) useAppStore.getState().updateTab(activeTabId, { ink: saved, inkDirty: false })
        return null
      } catch (error) {
        // The write failed: say so rather than leave the presenter believing it was kept.
        return error instanceof Error ? error.message : String(error)
      }
    },
    [activeTabId, session]
  )

  const exitNow = useCallback((): void => {
    // Escape still has to honour placements the presenter kept: leaving without writing them
    // dropped the one thing they did in the show. Discard throws them away with the ink;
    // keep (and the ask default, treated as keep here because a modal would trap a hurried
    // exit) writes what the session holds.
    if (!inkDirty && !transformTouched) {
      leaveNow()
      return
    }
    const live = useAppStore.getState().tabs.find((entry) => entry.tabId === activeTabId)
    const strokes = inkOnExit === 'discard' ? inkAtEntry.current : live?.ink ?? []
    const answer: ExitInkAnswer = {
      remember: false,
      keepElementMove: inkOnExit === 'discard' ? false : keepElementMove,
      keepElementScale: inkOnExit === 'discard' ? false : keepElementScale
    }
    void persistKeptTransforms(answer, strokes).then((failure) => {
      if (failure) setToast('无法保存批注：' + failure)
      leaveNow()
    })
  }, [
    inkDirty,
    transformTouched,
    inkOnExit,
    activeTabId,
    keepElementMove,
    keepElementScale,
    persistKeptTransforms,
    leaveNow
  ])

  const decideExit = useCallback(
    (choice: 'keep' | 'discard', answer: ExitInkAnswer): void => {
      setExitPrompt(false)
      if (answer.remember) {
        setInkOnExit(choice)
        setKeepElementMove(answer.keepElementMove)
        setKeepElementScale(answer.keepElementScale)
        void platform().setSettings({
          inkOnExit: choice,
          keepElementMove: answer.keepElementMove,
          keepElementScale: answer.keepElementScale
        })
      }
      // The live tab holds everything drawn and moved during this show.
      const live = useAppStore.getState().tabs.find((entry) => entry.tabId === activeTabId)
      const draft = choice === 'discard' ? inkAtEntry.current : live?.ink ?? []
      // Wait for the write before leaving.
      //
      // It used to fire the save and exit in the same tick: the window tore the renderer
      // down first, so the file could be left as it was with no sign that anything failed.
      void (async () => {
        // One write, not two. persistKeptTransforms writes the whole annotation file —
        // strokes included — so a separate discard write to the same file would race it and
        // the last writer would win nondeterministically.
        const failure = await persistKeptTransforms(answer, draft)
        if (failure) {
          // Stay put and say what went wrong; exiting would hide the loss.
          setToast('无法保存批注：' + failure)
          setInkDirty(true)
          return
        }
        setInkDirty(false)
        leaveNow()
      })()
    },
    [persistInk, leaveNow, persistKeptTransforms, activeTabId]
  )

  // Presentation preferences, read once when the show starts.
  useEffect(() => {
    let cancelled = false
    void (async () => {
      const settings = await platform().getSettings()
      if (cancelled) return
      setTransitionsOn(settings.enableTransitions !== false)
      // Only an explicit "bottom" moves them into the bar. A settings file written before
      // the field existed has no opinion on the matter, and the default is the side.
      setNavPosition(settings.navButtonPosition === 'bottom' ? 'bottom' : 'side')
      setKeepToolbar(settings.keepToolbarInInkMode !== false)
      // The hide schedules, read before the first poke, so a show does not open with a bar
      // counting down on the fallback delay instead of the configured one.
      toolbarAutoHideRef.current = settings.toolbarAutoHide ?? DEFAULT_TOOLBAR_AUTO_HIDE
      sideNavAutoHideRef.current = settings.sideNavAutoHide ?? DEFAULT_SIDE_NAV_AUTO_HIDE
      setInkOnExit(settings.inkOnExit ?? 'ask')
      setKeepElementMove(settings.keepElementMove === true)
      setKeepElementScale(settings.keepElementScale === true)
      setPalmThreshold(clampPalmThreshold(settings.palmThreshold ?? PALM_DEFAULT))
      // The category decides how the file is read: a deck presents a slide at a
      // time, a document reads as one column. Older settings files carry no
      // bindings at all, so the fallback stays a slide with the familiar bar.
      const category = categoryOf(tab?.filePath ?? '')
      setBinding(settings.bindings?.[category] ?? FALLBACK_BINDING)
      // Only now is it safe to let the chrome make its first decision. Poking before this
      // point would use the fallback schedule, and poking *again* afterwards would undo a
      // hide the presenter had already seen: a second setVisible(true) is exactly the
      // flicker this flag exists to avoid.
      chromeReadyRef.current = true
      setChromeReady(true)
    })().catch(() => {
      // A settings read that fails must not leave the show frozen with its chrome
      // permanently on screen. The refs already hold the defaults, so releasing the gate
      // here means the toolbar hides on the default schedule instead of never hiding.
      if (cancelled) return
      chromeReadyRef.current = true
      setChromeReady(true)
    })
    return () => {
      cancelled = true
    }
    // Read once per show; the category cannot change without a new tab.
  }, [tab?.filePath])

  /**
   * The board's undo, reached through a ref.
   *
   * The key handler reads a stateRef built here, but the board's handlers are defined
   * further down — they depend on state declared below this point. A ref keeps the key
   * handler from closing over a stale callback without moving a hundred lines of code
   * above their own dependencies.
   */
  const undoBoardRef = useRef<() => void>(() => {})
  const stateRef = useRef({
    next,
    prev,
    boardOpen,
    toggleBoard,
    closeBoard,
    ballOpen,
    magnifierOn,
    setMagnifierOn,
    undoBoard: () => {},
    exitShow,
    exitNow,
    tab,
    menuOpen: false,
    closeMenu: () => {}
  })
  stateRef.current = {
    next,
    prev,
    boardOpen,
    toggleBoard,
    closeBoard,
    ballOpen,
    magnifierOn,
    setMagnifierOn,
    undoBoard: () => undoBoardRef.current(),
    exitShow,
    exitNow,
    tab,
    menuOpen: menuAt !== null,
    closeMenu: () => setMenuAt(null)
  }

  useEffect(() => {
    return platform().onPlayState((state) => {
      // The window already left fullscreen, so there is nothing left to ask about.
      if (!state.active && !leavingRef.current) exitNow()
    })
  }, [exitNow])

  /** A stroke is starting, so the ball collapses instead of sitting in the way. */
  const collapseBall = useCallback((): void => {
    setBallOpen(false)
  }, [])

  /** Pages of the column view, drawn by the same PDF renderer the stage uses. */
  const renderColumnPage = useCallback(
    (index: number, box: PageBox): ReactNode => {
      if (isDocx) {
        return tab?.deckId ? (
          <DocxColumnPage deckId={tab.deckId} pageIndex={index} box={box} />
        ) : null
      }
      if (isSheet) {
        // The grid is its own scroll surface, so it is drawn at the box's width rather
        // than scaled into it: a sheet is read by scrolling sideways as well as down.
        return tab?.deckId ? (
          <div className="xls-sheet-column-page" style={{ width: box.width }}>
            <SheetView
              deckId={tab.deckId}
              path={tab.filePath}
              api={platform()}
              pageIndex={index}
              onSelectSheet={(sheetIndex) =>
                activeTabId && useAppStore.getState().setPage(activeTabId, sheetIndex)
              }
              // The column's own sheet page follows the same decoration switch as the rest.
              strokes={decorations?.ink === false ? [] : tab?.ink.find((page) => page.pageIndex === index)?.strokes ?? []}
              drawing={(tool === 'pen' || tool === 'eraser') && decorations?.ink !== false}
              tool={tool === 'eraser' ? 'eraser' : 'pen'}
              color={penColor}
              widthPx={penWidth}
              onCommitStroke={(stroke) => commitStrokeOn(index, stroke)}
              onStrokeStart={collapseBall}
            />
          </div>
        ) : null
      }
      if (isNative) {
        return tab?.pptxParsed ? (
          <NativePageCanvas
            pageIndex={index}
            presentation={tab.pptxParsed}
            timing={tab.pptxTiming ?? undefined}
            highlights={tab.pptxHighlights ?? undefined}
            size={tab.pageSizes[index]}
          />
        ) : null
      }
      if (!doc) return null
      return (
        <PageCanvas
          doc={doc}
          pageIndex={index}
          width={box.width}
          height={box.height}
          zoom={box.zoom}
          queue={queue}
        />
      )
    },
    [
      isNative,
      isDocx,
      isSheet,
      tab?.pptxParsed,
      tab?.deckId,
      tab?.filePath,
      tab?.ink,
      activeTabId,
      doc,
      queue,
      tool,
      penColor,
      penWidth,
      commitStrokeOn,
      collapseBall
    ]
  )

  const strokesOfPage = useCallback(
    (index: number): InkStroke[] =>
      decorations?.ink === false ? [] : tab?.ink.find((p) => p.pageIndex === index)?.strokes ?? [],
    [tab?.ink, decorations?.ink]
  )

  /**
   * The column decided which page the reader is on.
   *
   * The tab follows it, so the page indicator, the ink history and the next stroke
   * all agree with what is on screen. It is a plain function, not a memoised one:
   * the column holds it in a ref and never needs a new identity.
   */
  const onColumnPage = (index: number): void => {
    if (!activeTabId) return
    const current = useAppStore.getState().tabs.find((t) => t.tabId === activeTabId)
    if (!current || current.currentPage === index) return
    useAppStore.getState().setPage(activeTabId, index)
  }

  const onStageContextMenu = (event: ReactMouseEvent<HTMLDivElement>): void => {
    // The browser's own menu offers "save image" and "back", neither of which is what a
    // presenter wants in front of a class. While an ink tool is active a right press is
    // not a menu gesture: it must not interrupt drawing or open a page menu.
    event.preventDefault()
    if (tool !== 'pointer') return
    setMenuAt({ x: event.clientX, y: event.clientY })
  }

  const onStageClick = (event: ReactMouseEvent<HTMLDivElement>): void => {
    if (tool !== 'pointer' || boardOpen || event.defaultPrevented) return
    // Anything interactive owns its click: a slide link, a video's controls, the audio
    // panel's scrubber. Without the media cases, pressing play also advanced the page.
    if (
      event.target instanceof Element &&
      event.target.closest(
        'a, [role="link"], video, audio, button, input, [data-luocast-media], .luocast-audio-panel'
      )
    ) {
      return
    }
    // A click on the slide no longer turns the page. Half the slide used to be a "next"
    // button, which meant pointing at something during a lesson changed the page; the
    // wheel and the keyboard are the deliberate ways to move.
    pokeChrome()
  }

  /**
   * Wheel paging.
   *
   * A trackpad delivers many small deltas per gesture, so the movement is accumulated and
   * one page turn is spent per threshold. The cooldown stops a single fast flick from
   * jumping several pages, which is what makes wheel paging usable rather than alarming.
   */
  const wheelRef = useRef({ delta: 0, last: 0 })
  const onStageWheel = (event: ReactWheelEvent<HTMLDivElement>): void => {
    if (boardOpen || event.ctrlKey) return
    if (
      event.target instanceof Element &&
      event.target.closest('a, [role="link"], video, audio, button, input, .luocast-audio-panel')
    ) {
      return
    }
    const now = Date.now()
    if (now - wheelRef.current.last < 320) return
    wheelRef.current.delta += event.deltaY
    if (Math.abs(wheelRef.current.delta) < 40) return
    const forward = wheelRef.current.delta > 0
    wheelRef.current.delta = 0
    wheelRef.current.last = now
    if (forward) next()
    else prev()
  }

  const ratio =
    isNative && slide
      ? slide.size.width / slide.size.height
      : tab?.pageSizes[0] && tab.pageSizes[0].height > 0
        ? tab.pageSizes[0].width / tab.pageSizes[0].height
        : 16 / 9

  // The active sheet's strokes. The first sheet is seeded from the tab so a reopened
  // deck still shows the board it had.
  const boardStrokes = boardPages[boardPageIndex] ?? []

  const setBoardStrokes = useCallback((next: InkStroke[]): void => {
    setBoardPages((pages) => pages.map((page, i) => (i === boardPageIndex ? next : page)))
  }, [boardPageIndex])

  /**
   * The board's undo stack for the sheet on screen.
   *
   * Every board edit goes through here — a stroke, a clear, an undo — so all three act on
   * one sheet and no other. The stack is seeded from the sheet's current strokes the first
   * time it is touched, which is what lets a clear be undone back to what was there before
   * the show even started.
   */
  const boardEntry = useCallback((): HistoryEntry => {
    return boardHistoryRef.current[boardPageIndex] ?? initHistory<InkStroke>(boardStrokes)
  }, [boardPageIndex, boardStrokes])

  /** Add a stroke to the current sheet, recording it so it can be undone. */
  const commitBoardStroke = useCallback(
    (stroke: InkStroke): void => {
      const next = [...boardStrokes, stroke]
      boardHistoryRef.current[boardPageIndex] = commitHistory(boardEntry(), next)
      setBoardStrokes(next)
    },
    [boardEntry, boardPageIndex, boardStrokes, setBoardStrokes]
  )

  /**
   * Step the board back one entry.
   *
   * This is what makes a clear reversible: clearing commits an empty stroke list, so the
   * previous state is one entry back and this restores it.
   */
  const undoBoardStroke = useCallback((): void => {
    const entry = boardEntry()
    if (!canUndo(entry)) return
    const stepped = undoHistory(entry)
    boardHistoryRef.current[boardPageIndex] = stepped
    setBoardStrokes(fromSnapshot<InkStroke>(stepped.present))
  }, [boardEntry, boardPageIndex, setBoardStrokes])

  /** Empty the current sheet as a history entry, so one undo brings it back. */
  const clearBoard = useCallback((): void => {
    boardHistoryRef.current[boardPageIndex] = commitHistory(boardEntry(), [])
    setBoardStrokes([])
  }, [boardEntry, boardPageIndex, setBoardStrokes])

  // Hand the keyboard the board's undo once it exists.
  undoBoardRef.current = undoBoardStroke

  const singleColumn = viewMode === 'single-column'

  return (
    <div
      className="playback"
      data-testid="playback-page"
      data-board={boardOpen}
      data-view={viewMode}
      data-toolbar={toolbarStyle}
      onMouseMove={(event) => {
        // The hot zones are checked first: in always mode they are the only thing that
        // decides, and pokeChrome would otherwise be a no-op that still cost a render.
        trackHotZones(event)
        pokeChrome()
      }}
      onMouseLeave={() => {
        // Leaving the window is leaving the hot zone. Without this the ref would keep
        // reporting "inside" and an always-hidden bar would stay up for good: no further
        // mousemove arrives to correct it, because the pointer is on another window.
        releaseHotZones()
      }}
    >
      {isSheet && tab?.deckId ? (
        // A spreadsheet is its own workspace in a show too: the grid scrolls, zooms and
        // takes ink itself, so it is not laid out as a page in a reading column.
        <div className="playback-sheet" data-testid="playback-sheet">
          <SheetView
            deckId={tab.deckId}
            path={tab.filePath}
            api={platform()}
            pageIndex={pageIndex}
            onSelectSheet={(sheetIndex) =>
              activeTabId && useAppStore.getState().setPage(activeTabId, sheetIndex)
            }
            strokes={decorations?.ink === false ? [] : tab.ink.find((page) => page.pageIndex === pageIndex)?.strokes ?? []}
            drawing={(tool === 'pen' || tool === 'eraser') && decorations?.ink !== false}
            tool={tool === 'eraser' ? 'eraser' : 'pen'}
            color={penColor}
            widthPx={penWidth}
            onCommitStroke={(stroke) => commitStrokeOn(pageIndex, stroke)}
            onStrokeStart={collapseBall}
          />
        </div>
      ) : singleColumn ? (
        <SingleColumnView
          category={categoryOf(tab?.filePath ?? '')}
          binding={{ viewMode, toolbarStyle }}
          pageCount={pageCount}
          pageSizes={tab?.pageSizes ?? []}
          renderPage={renderColumnPage}
          strokesOf={strokesOfPage}
          drawing={(tool === 'pen' || tool === 'eraser') && decorations?.ink !== false}
          tool={tool === 'eraser' ? 'eraser' : 'pen'}
          color={penColor}
          widthPx={penWidth}
          onCommitStroke={commitStrokeOn}
          initialPage={pageIndex}
          onVisiblePage={onColumnPage}
          onStrokeStart={collapseBall}
          // A sheet draws and owns its own ink; the column must not add a second layer.
          selfAnnotating={isSheet}
          controllerRef={columnRef}
        />
      ) : (
        <div
          className="slide-wrap"
          onClick={onStageClick}
          onWheel={onStageWheel}
          onContextMenu={onStageContextMenu}
          onPointerDown={() => {
            // A press on the slide only closes a settings panel. It used to fold the whole
            // ball whenever a pen was selected, so the arc vanished while the presenter was
            // still choosing a colour and had to reopen it for every change.
            if (popover) setPopover(null)
          }}
          onMouseMove={() => pokeChrome()}
          role="presentation"
        >
          <div
            className="slide-frame"
            ref={frameRef}
            data-testid="slide-frame"
            data-engine={isNative ? 'native-pptx' : 'pdf'}
            data-painted={isDocx ? true : isNative ? slide !== null : painted}
            style={{ ['--slide-ratio' as string]: String(ratio) }}
          >
            {isDocx ? (
              // A document in slide mode draws one page at a time, which is what the
              // presenter asked for by switching to it.
              <DocxView deckId={tab.deckId} pageIndex={pageIndex} fit />
            ) : isNative && slide ? (
              <PptxTransition
                slide={slide}
                step={step}
                transition={slide.transition}
                enabled={transitionsOn}
                slideKey={tab.tabId + ':' + pageIndex}
                triggerProgress={triggerProgress}
                inkActive={tool !== 'pointer' && decorations?.ink !== false}
                onTrigger={(triggerId) => {
                  const track = slide.triggers[triggerId]
                  if (!track) return
                  const done = triggerProgress[triggerId] ?? 0
                  // Clicking past the last step either restarts the track or holds it.
                  const nextStep = done >= track.steps.length ? (track.restart ? 1 : done) : done + 1
                  setTriggerState((prev) => prev.slide === slide
                    ? { slide, progress: { ...prev.progress, [triggerId]: nextStep } }
                    : prev)
                  pokeChrome()
                }}
                onNavigateSlide={goToSlide}
                onNavigateAction={followAction}
                onOpenUrl={openExternal}
                presentation={tab.pptxParsed ?? undefined}
                timing={tab.pptxTiming ?? undefined}
                highlights={tab.pptxHighlights ?? undefined}
                moveEnabled={moveAllowed && tool === 'pointer' && !boardOpen && decorations?.move !== false}
                elementTransforms={currentTransforms}
                allowElementTransform={transformAllowed && tool === 'pointer' && !boardOpen && decorations?.scale !== false}
                touchMoveMode={twoFingerMove ? 'two-finger' : 'single-finger'}
                onTouchMoveBlocked={showTouchMoveHint}
                onTransformCommit={commitTransform}
                // A gesture belongs to this tab:page. Turning the page mid-drag drops the
                // release instead of committing it to the next page's shape.
                sessionKey={tab.tabId + ':' + pageIndex}
              />
            ) : (
              <canvas ref={canvasRef} data-testid="playback-canvas" />
            )}
            <InkLayer
              canvasRef={slideInkRef}
              boxWidth={box.width}
              boxHeight={box.height}
              strokes={currentStrokes}
              drawing={(tool === 'pen' || tool === 'eraser') && decorations?.ink !== false}
              tool={tool === 'eraser' ? 'eraser' : 'pen'}
              color={penColor}
              widthPx={penWidth}
              palmThreshold={palmThreshold}
              eraserSize={eraserSize}
              onCommit={commitStroke}
              onPaint={noteInkPaint}
            />
          </div>
        </div>
      )}

      {boardOpen ? (
        <Whiteboard
          strokes={boardStrokes}
          tool={tool === 'eraser' ? 'eraser' : 'pen'}
          color={penColor}
          widthPx={penWidth}
          eraserSize={eraserSize}
          palmThreshold={palmThreshold}
          onCommit={commitBoardStroke}
          // The ^ on the roll bar asks the board to go away. Without a handler the button
          // was there and did nothing, which reads as a broken control rather than as a
          // missing feature.
          onCollapse={closeBoard}
          closing={boardClosing}
          sampleRef={boardSampleRef}
          onSampleChange={setBoardSampleVersion}
          pageKey={boardPageIndex}
          background={boardBackground}
          onBackgroundChange={setBoardBackground}
        >
          {/* Inside the paper, not beside it. As a sibling of the board this pill was
              positioned against the window and sat outside the sheet it belongs to —
              floating over the slide behind the board, which is where it looked wrong. */}
          <BoardPager
            index={boardPageIndex}
            total={boardPages.length}
            onPrev={() => setBoardPageIndex((i) => Math.max(0, i - 1))}
            onNext={() => setBoardPageIndex((i) => Math.min(boardPages.length - 1, i + 1))}
            onAdd={() => {
              setBoardPages((pages) => [...pages, []])
              setBoardPageIndex(boardPages.length)
            }}
          />
        </Whiteboard>
      ) : null}

      {/* The bar carries the page number in its own middle, so the corner pill would be the
          same number twice. The floating ball has no middle to put it in, so it keeps this. */}
      {toolbarStyle === 'bar' ? null : (
        <div className="page-indicator" data-visible={toolbarVisible} data-testid="page-indicator">
          {pageIndex + 1} / {pageCount}
          {isNative && totalSteps > 0 ? (
            <span className="step-indicator" data-testid="step-indicator">
              {' '}
              · {step}/{totalSteps}
            </span>
          ) : null}
        </div>
      )}

      {/* Never over the whiteboard: the lens samples the slide, and the board covers it. */}
      {magnifierOn ? (
        <MagnifierOverlay
          canvasRef={canvasRef}
          inkCanvasRef={slideInkRef}
          frameRef={frameRef}
          isNative={isNative}
          repaintKey={
            pageIndex + ':' + step + ':' + viewMode + ':' + box.width + ':' + currentStrokes.length + ':' + inkRevision
          }
          // Over the board it samples the board. It used to be forbidden there, which meant
          // the one surface a presenter writes on was the one that could not be magnified.
          source={
            boardOpen
              ? {
                  mode: 'whiteboard',
                  version: boardSampleVersion,
                  // The board keeps its sample current itself: it advances the version on
                  // every paint, so the lens follows a stroke while it is being drawn.
                  read: () => {
                    const sample = boardSampleRef.current
                    if (!sample) return null
                    return {
                      canvas: sample.canvas,
                      rect: sample.rect,
                      revision: sample.revision,
                      background: boardBackground === 'blackboard' ? '#111827' : '#fdfdfb'
                    }
                  }
                }
              : undefined
          }
          onClose={() => setMagnifierOn(false)}
        >
          {isDocx ? (
            tab?.deckId ? (
              // Authored size, for the same reason as the slide: the lens does the scaling.
              <DocxView deckId={tab.deckId} pageIndex={pageIndex} fixedScale={1} />
            ) : null
          ) : slide ? (
            <PptxSlideView
              slide={slide}
              step={step}
              showAll
              // The lens scales its copy itself, so the copy must be the slide at its
              // authored size. Letting it fit the lens box first scaled the copy down and
              // then magnified that — a blank rectangle, which is what the lens showed.
              fixedZoomPercent={100}
              presentation={tab?.pptxParsed ?? undefined}
              timing={tab?.pptxTiming ?? undefined}
            />
          ) : null}
        </MagnifierOverlay>
      ) : null}

      {menuAt ? (
        <>
          {/* A full-screen catcher, so any click outside the menu closes it — including a
              click that would otherwise turn the page behind it. */}
          <div
            className="stage-menu-catcher"
            onClick={() => setMenuAt(null)}
            onContextMenu={(event) => {
              event.preventDefault()
              setMenuAt(null)
            }}
            role="presentation"
          />
          <div
            className="stage-menu"
            data-testid="stage-menu"
            role="menu"
            // Clamped to the window: a right-click near an edge used to open most of the
            // menu outside the screen, where nothing could be reached.
            style={{
              left: Math.min(menuAt.x, window.innerWidth - 148),
              top: Math.min(menuAt.y, window.innerHeight - 180)
            }}
          >
            <button type="button" role="menuitem" onClick={() => { setMenuAt(null); prev() }}>
              上一页
            </button>
            <button type="button" role="menuitem" onClick={() => { setMenuAt(null); next() }}>
              下一页
            </button>
            <button
              type="button"
              role="menuitem"
              data-testid="stage-menu-move"
              onClick={() => {
                setMenuAt(null)
                setMoveAllowed((allowed) => {
                  // Resize and rotate are an extension of moving, so they go with it: a
                  // shape you cannot drag has nothing to resize, and leaving the switch on
                  // would put grips on a page whose shapes cannot be moved at all.
                  if (allowed) setTransformAllowed(false)
                  return !allowed
                })
              }}
            >
              {moveAllowed ? '禁用移动' : '允许移动'}
            </button>
            {/* Only offered once moving is allowed: eight grips on a shape you cannot
                drag is a control that does nothing. Both items are for this show only —
                the saved defaults live in 设置. */}
            {moveAllowed ? (
              <button
                type="button"
                role="menuitem"
                data-testid="stage-menu-transform"
                onClick={() => {
                  setMenuAt(null)
                  setTransformAllowed((allowed) => {
                    // Turning it on is useless without being told what to do next: the
                    // grips only appear after a shape is selected, which is not obvious.
                    if (!allowed) showToast('已开启缩放旋转：点击元素显示八个缩放点和上方旋转点（仅本场放映）')
                    return !allowed
                  })
                }}
              >
                {transformAllowed ? '禁用缩放旋转' : '允许缩放旋转'}
              </button>
            ) : null}
            {Object.keys(currentTransforms).length > 0 ? (
              <button
                type="button"
                role="menuitem"
                data-testid="stage-menu-reset-moves"
                onClick={() => { setMenuAt(null); resetTransforms() }}
              >
                还原元素变换
              </button>
            ) : null}

            <ContextSubmenu label="分享本页" testId="stage-menu-share">
              <button
                type="button"
                role="menuitem"
                data-testid="stage-menu-share-html"
                onClick={() => { setMenuAt(null); void sharePage('html') }}
              >
                网页（HTML）
              </button>
              <button
                type="button"
                role="menuitem"
                data-testid="stage-menu-share-png"
                onClick={() => { setMenuAt(null); void sharePage('png') }}
              >
                图片（PNG）
              </button>
            </ContextSubmenu>
            <button
              type="button"
              role="menuitem"
              className="stage-menu-end"
              onClick={() => { setMenuAt(null); exitShow() }}
            >
              结束放映
            </button>
          </div>
        </>
      ) : null}

      {navPosition === 'side' && !boardOpen ? (
        /* The page number and jump came with the side bar's own progress display, so these
           are required props now. They belong to that change, not to this one; passing them
           is all this file has to do about it. */
        <SideNav
          visible={sideNavVisible}
          onPrev={prev}
          onNext={next}
          pageIndex={pageIndex}
          pageCount={pageCount}
        />
      ) : null}

      {/* No eraser cursor here. InkLayer draws one that knows the contact size and whether
          the contact is a palm, and the whiteboard draws its own; a second copy at the
          pointer put two rings on top of each other, offset by however far apart the two
          event handlers last fired. */}

      {toolbarStyle === 'fab' ? (
        <FloatingBallToolbar
          tool={tool}
          boardOpen={boardOpen}
          canUndo={boardOpen ? canUndo(boardEntry()) : slideCanUndo(pageIndex)}
          penColor={penColor}
          penWidth={penWidth}
          eraserSize={eraserSize}
          visible={toolbarVisible}
          expanded={ballOpen}
          popover={popover}
          position={fabPosition}
          onPosition={(next) => {
            setFabPosition(next)
            writeFabPosition(next)
          }}
          onToggle={() => {
            setBallOpen((v) => !v)
            setPopover(null)
            pokeChrome()
          }}
          onTool={(nextTool) => {
            setTool(nextTool)
            pokeChrome()
          }}
          onPopover={setPopover}
          onColor={(nextColor) => {
            setPenColor(nextColor)
            setTool('pen')
          }}
          onWidth={(width) => {
            setPenWidth(width)
            setTool('pen')
          }}
          onEraserSize={setEraserSize}
          onUndo={boardOpen ? undoBoardStroke : undoStroke}
          onClear={boardOpen ? clearBoard : clearInk}
          onToggleBoard={() => {
            // The lens is left alone: it samples whichever surface is showing.
            toggleBoard()
            setPopover(null)
            setBallOpen(false)
            pokeChrome()
          }}
          onEnd={exitShow}
          fullscreen={fullscreen}
          onToggleFullscreen={toggleFullscreen}
        />
      ) : (
        <PlayToolbar
          tool={tool}
          boardOpen={boardOpen}
          canUndo={boardOpen ? canUndo(boardEntry()) : slideCanUndo(pageIndex)}
          penColor={penColor}
          penWidth={penWidth}
          eraserSize={eraserSize}
          visible={toolbarVisible}
          popover={popover}
          onCollapse={() => {
            // Only meaningful in the bottom bar, which is the style this renders.
            barCollapsed.current = true
            setToolbarVisible(false)
            setPopover(null)
          }}
          // The bar can be put away by its own handle as well. Keeping barCollapsed in step
          // is what stops a mousemove from bringing back a bar the presenter shut.
          onToggleVisible={(next) => {
            barCollapsed.current = !next
            setToolbarVisible(next)
            if (!next) setPopover(null)
          }}
          hidePaging={navPosition === 'side'}
          // With the buttons on the side, the column there already shows the page number
          // and the progress bar. Leaving the capsule in the bar as well showed the same
          // "14 / 62" twice on one screen.
          hidePageCapsule={navPosition === 'side'}
          magnifierOn={magnifierOn}
          pageIndex={pageIndex}
          pageCount={pageCount}
          step={step}
          totalSteps={isNative ? totalSteps : 0}
          onToggleMagnifier={() => {
            setMagnifierOn((on) => !on)
            // The lens and a drawing tool cannot both be active: the lens follows the
            // pointer, so over a page you are drawing on it would hide the stroke under
            // your own hand. Turning it on parks the tool at the pointer.
            if (!magnifierOn && tool !== 'pointer') setTool('pointer')
            pokeChrome()
          }}
          onJumpToPage={(page) => {
            if (!tab) return
            useAppStore.getState().setPage(tab.tabId, page - 1)
            pokeChrome()
          }}
          onTool={(nextTool) => {
            setTool(nextTool)
            pokeChrome()
          }}
          onPopover={setPopover}
          onPrev={prev}
          onNext={next}
          onToggleBoard={() => {
            // The lens is left alone: it samples whichever surface is showing.
            toggleBoard()
            setPopover(null)
            pokeChrome()
          }}
          onColor={(color) => {
            setPenColor(color)
            setTool('pen')
          }}
          onWidth={(width) => {
            setPenWidth(width)
            setTool('pen')
          }}
          onEraserSize={setEraserSize}
          onUndo={boardOpen ? undoBoardStroke : undoStroke}
          onClear={boardOpen ? clearBoard : clearInk}
          onEnd={exitShow}
        />
      )}

      <ExitInkDialog
        open={exitPrompt}
        onDecide={decideExit}
        onCancel={() => setExitPrompt(false)}
        hasTransforms={transformTouched}
        keepElementMove={keepElementMove}
        keepElementScale={keepElementScale}
      />

      {toast ? (
        <div
          className={toastAtBottom ? 'play-toast play-toast-bottom' : 'play-toast'}
          data-testid="play-toast"
          data-position={toastAtBottom ? 'bottom' : 'top'}
        >
          {toast}
        </div>
      ) : null}
    </div>
  )
}