import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { MouseEvent as ReactMouseEvent, ReactNode } from 'react'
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
import { DEFAULT_NAV_POSITION, useAppStore } from '../store'
import { RenderQueue, renderPageToCanvas } from '../lib/render'
import {
  canUndo,
  commitHistory,
  fromSnapshot,
  initHistory,
  undoHistory,
  type HistoryEntry
} from '../lib/ink-history'
import type { SlideModel } from '../lib/pptx/types'
import { PlayToolbar, type PlayTool, type PopoverKind } from '../components/PlayToolbar'
import { ExitInkDialog } from '../components/ExitInkDialog'
import { SideNav } from '../components/SideNav'
import { BoardPager } from '../components/BoardPager'
import { InkLayer } from '../components/InkLayer'
import { Whiteboard } from '../components/Whiteboard'
import { PptxTransition } from '../components/PptxTransition'
import { PptxSlideView } from '../components/PptxSlideView'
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

/** The magnifier's diameter, in CSS pixels. Big enough to hold a line of body text. */
export const MAGNIFIER_SIZE = 240
/** Lens power at the moment it is switched on. */
export const MAGNIFIER_DEFAULT_ZOOM = 2
/** What the wheel and the pinch gesture can push the lens to. */
export const MAGNIFIER_MIN_ZOOM = 1.5
export const MAGNIFIER_MAX_ZOOM = 4

function clampMagnifierZoom(value: number): number {
  return Math.min(MAGNIFIER_MAX_ZOOM, Math.max(MAGNIFIER_MIN_ZOOM, value))
}

/**
 * Paint the canvas lens.
 *
 * A PDF page is already a canvas, so the lens is a second canvas that samples the first
 * one. Sampling is exact, costs one blit per pointer move, and works whatever the page
 * contains — no re-parsing, no re-rendering, nothing to flicker.
 *
 * `point` is in the source canvas's own CSS pixels, and the lens is measured in device
 * pixels, so the transform carries both the lens power and the device ratio.
 */
function paintMagnifierLens(
  lens: HTMLCanvasElement,
  source: HTMLCanvasElement,
  point: { x: number; y: number },
  zoom: number,
  size: number
): void {
  const dpr = Math.min(2, window.devicePixelRatio || 1)
  const pixels = Math.max(1, Math.floor(size * dpr))
  if (lens.width !== pixels) lens.width = pixels
  if (lens.height !== pixels) lens.height = pixels

  const ctx = lens.getContext('2d')
  if (!ctx) return
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.clearRect(0, 0, lens.width, lens.height)

  // The backing store is bigger than the CSS box whenever the device ratio is above 1,
  // so the source has to be drawn at its CSS size for the two to line up.
  const cssWidth = Math.max(1, source.clientWidth)
  const cssHeight = Math.max(1, source.clientHeight)

  ctx.save()
  ctx.translate(lens.width / 2, lens.height / 2)
  ctx.scale(zoom * dpr, zoom * dpr)
  ctx.translate(-point.x, -point.y)
  ctx.drawImage(source, 0, 0, source.width, source.height, 0, 0, cssWidth, cssHeight)
  ctx.restore()
}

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
  const [boardOpen, setBoardOpen] = useState(false)
  /** The whiteboard supports several sheets; each keeps its own strokes. */
  const [boardPages, setBoardPages] = useState<InkStroke[][]>([[]])
  const [boardPageIndex, setBoardPageIndex] = useState(0)
  const [toast, setToast] = useState('')
  const [penColor, setPenColor] = useState('#ef4444')
  // 2px reads as a pen on a projector; the old 5px default looked like a marker.
  const [penWidth, setPenWidth] = useState(2)
  const [eraserSize, setEraserSize] = useState(24)
  const [popover, setPopover] = useState<PopoverKind>(null)
  const [navPosition, setNavPosition] = useState<'bottom' | 'side'>(DEFAULT_NAV_POSITION)
  /**
   * The magnifier, which is a lens rather than a fourth tool.
   *
   * It is kept as its own state rather than a `PlayTool` value, so it does not sit in the
   * pen/eraser group and can be dismissed without disturbing which of those was selected.
   * It is exclusive with drawing all the same: a lens over a page you are drawing on would
   * follow the pen and hide what you just wrote, so switching it on parks the tool at the
   * pointer. Escape and the toolbar button turn it off.
   */
  const [magnifierOn, setMagnifierOn] = useState(false)
  /** Lens centre, in window coordinates. Null until the pointer has been over the slide. */
  const [magnifierAt, setMagnifierAt] = useState<{ x: number; y: number } | null>(null)
  /** Lens power. 2x is the default: enough to read a footnote, not so much that the
   *  reader loses the line they were on. */
  const [magnifierZoom, setMagnifierZoom] = useState(MAGNIFIER_DEFAULT_ZOOM)
  const [keepToolbar, setKeepToolbar] = useState(true)
  const [inkOnExit, setInkOnExit] = useState<'ask' | 'keep' | 'discard'>('ask')
  const [exitPrompt, setExitPrompt] = useState(false)
  /** True when this show changed the annotations, so exiting has something to ask about. */
  const [inkDirty, setInkDirty] = useState(false)
  /** Cursor position while erasing, for the footprint circle. */
  const [eraserAt, setEraserAt] = useState<{ x: number; y: number } | null>(null)
  /** True while a palm rests on the screen, so the eraser cue shows even in pen mode. */
  const [palmActive, setPalmActive] = useState(false)
  const [palmThreshold, setPalmThreshold] = useState(PALM_DEFAULT)
  const [painted, setPainted] = useState(false)
  const [box, setBox] = useState({ width: 0, height: 0 })
  const [slide, setSlide] = useState<SlideModel | null>(null)
  /** Per-trigger progress, reset whenever the page changes. */
  const [triggerProgress, setTriggerProgress] = useState<Record<string, number>>({})
  const [transitionsOn, setTransitionsOn] = useState(true)
  /**
   * How this show is read.
   *
   * One piece of state rather than two: the view mode and the toolbar style are
   * written back together, and keeping them apart let the two drift during a switch.
   * Seeded from the category binding as soon as settings arrive.
   */
  const [binding, setBinding] = useState<CategoryBinding>(FALLBACK_BINDING)
  const { viewMode, toolbarStyle } = binding
  const [ballOpen, setBallOpen] = useState(false)
  const [fabPosition, setFabPosition] = useState<FabPosition | null>(() => readFabPosition())

  const frameRef = useRef<HTMLDivElement | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const toolbarTimer = useRef<number | null>(null)
  const sideNavTimer = useRef<number | null>(null)
  const toastTimer = useRef<number | null>(null)
  const queue = useMemo(() => new RenderQueue(), [])
  /** Undo stacks per slide, kept outside render so they survive repaints. */
  const historyRef = useRef<Record<number, HistoryEntry>>({})
  /** Ink as it was when the show started, so "discard" can roll back. */
  const inkAtEntry = useRef<InkPage[]>([])
  /** The column view's imperative handle, used to follow the current page. */
  const columnRef = useRef<SingleColumnController | null>(null)
  /** The lens's own canvas, for the bitmap strategy. */
  const magnifierCanvasRef = useRef<HTMLCanvasElement | null>(null)
  /**
   * Where the page box sits in the window, captured when the lens is switched on.
   *
   * The DOM strategy translates a copy of the page, and a copy laid out inside the lens is
   * positioned relative to the lens, not to the page. Measuring the origin once per lens
   * session rather than per pointer move keeps the lens from doing a layout read on every
   * mousemove, which is the difference between a smooth lens and a stuttering one.
   */
  const lensOriginRef = useRef({ x: 0, y: 0 })
  const lensOrigin = lensOriginRef.current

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

  const showToast = useCallback((message: string): void => {
    if (toastTimer.current) window.clearTimeout(toastTimer.current)
    setToast(message)
    toastTimer.current = window.setTimeout(() => setToast(''), 1600)
  }, [])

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

  /** Load the slide the presenter is on, parsing it if this is the first visit. */
  useEffect(() => {
    if (!isNative || isDocx || !tab?.nativeDeck) {
      setSlide(null)
      return
    }
    let cancelled = false
    void (async () => {
      const model = await tab.nativeDeck!.loadSlide(pageIndex)
      if (!cancelled) {
        setSlide(model)
        // Each slide starts with none of its trigger tracks run.
        setTriggerProgress({})
      }
    })()
    return () => {
      cancelled = true
    }
  }, [isNative, isDocx, tab?.nativeDeck, pageIndex])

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
      if (isNative && tab.nativeDeck) {
        void tab.nativeDeck.loadSlide(target).then((model) => {
          if (model) useAppStore.getState().setStep(tab.tabId, model.steps.length)
        })
      }
      pokeChrome()
      return
    }
    showToast(zh.playback.startOfDeck)
  }, [tab, isNative, step, pageIndex, pokeChrome, showToast])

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

  /**
   * The eraser footprint in the column view.
   *
   * The stage tracks the pointer on its own wrapper, but the column is a scroller
   * with many pages, so the position is taken from the window instead. Without this
   * the eraser works in the column and shows no circle at all.
   */
  useEffect(() => {
    if (viewMode !== 'single-column' || tool !== 'eraser') {
      setEraserAt(null)
      return
    }
    const onMove = (event: MouseEvent): void => setEraserAt({ x: event.clientX, y: event.clientY })
    window.addEventListener('mousemove', onMove)
    return () => window.removeEventListener('mousemove', onMove)
  }, [viewMode, tool])

  /**
   * Track the pointer for the lens.
   *
   * Bound to the window rather than to the stage because the lens has to follow the
   * pointer over the column view and the board as well, and because a lens that stopped
   * updating at the edge of the slide box would look frozen.
   */
  useEffect(() => {
    if (!magnifierOn) {
      setMagnifierAt(null)
      return
    }
    const onMove = (event: MouseEvent): void => setMagnifierAt({ x: event.clientX, y: event.clientY })
    window.addEventListener('mousemove', onMove)
    return () => window.removeEventListener('mousemove', onMove)
  }, [magnifierOn])

  // Capture the page box's origin for the lens. Re-measured when the page, the view or the
  // box changes, because a page turn or a window resize moves it.
  useEffect(() => {
    if (!magnifierOn) return
    const frame = frameRef.current
    if (!frame) return
    const rect = frame.getBoundingClientRect()
    lensOriginRef.current = { x: rect.left, y: rect.top }
  }, [magnifierOn, pageIndex, viewMode, box.width, box.height])

  /**
   * The lens power.
   *
   * The wheel is taken only while the lens is on, and only with the usual zoom modifier:
   * a plain wheel over a document still scrolls it, which is what a reader expects when
   * the lens happens to be open. Two fingers do the same thing on a touch screen.
   */
  useEffect(() => {
    if (!magnifierOn) return
    const onWheel = (event: WheelEvent): void => {
      if (!event.ctrlKey && !event.metaKey) return
      event.preventDefault()
      setMagnifierZoom((z) => clampMagnifierZoom(z * (event.deltaY < 0 ? 1.12 : 1 / 1.12)))
    }
    window.addEventListener('wheel', onWheel, { passive: false })
    return () => window.removeEventListener('wheel', onWheel)
  }, [magnifierOn])

  // Repaint the bitmap lens whenever anything it shows could have changed: the pointer,
  // the power, or the page itself. Without the page in the deps a page turn would leave
  // the lens showing the previous page.
  useEffect(() => {
    if (!magnifierOn || !magnifierAt) return
    const lens = magnifierCanvasRef.current
    const source = canvasRef.current
    if (!lens || !source) return
    const rect = source.getBoundingClientRect()
    if (rect.width < 1 || rect.height < 1) return
    paintMagnifierLens(
      lens,
      source,
      { x: magnifierAt.x - rect.left, y: magnifierAt.y - rect.top },
      magnifierZoom,
      MAGNIFIER_SIZE
    )
  })

  // One stable key listener reading the latest handlers through a ref.
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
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
          if (state.ballOpen) {
            setBallOpen(false)
            return
          }
          // The lens goes before anything else, and before the show: a presenter who
          // reached for the magnifier to read one line expects Escape to put the lens
          // away, not to end the presentation they are in the middle of.
          if (state.magnifierOn) {
            state.setMagnifierOn(false)
            return
          }
          if (state.boardOpen) {
            setBoardOpen(false)
            return
          }
          // Escape leaves straight away; only the explicit end button asks.
          state.exitNow()
          return
        case 'd':
        case 'D':
          setBoardOpen((v) => !v)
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
          // The lens is a toggle, not a mode: it does not disturb whichever pen is in
          // the presenter's hand.
          state.setMagnifierOn((on) => !on)
          return
        case 'u':
        case 'U':
          undoStroke()
          return
        case 'z':
        case 'Z':
          if (event.ctrlKey) {
            event.preventDefault()
            undoStroke()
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
  }, [pageIndex])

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

  const currentStrokes = tab?.ink.find((p) => p.pageIndex === pageIndex)?.strokes ?? []

  // Snapshot the annotations once when the show opens; "discard" restores exactly this.
  const capturedEntry = useRef(false)
  useEffect(() => {
    if (capturedEntry.current) return
    const current = useAppStore.getState().tabs.find((x) => x.tabId === activeTabId)
    if (!current) return
    capturedEntry.current = true
    inkAtEntry.current = current.ink
  }, [activeTabId])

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
      // Remember the pre-stroke state so undo can step back through history.
      const entry = historyRef.current[page] ?? initHistory<InkStroke>(pageStrokes)
      historyRef.current[page] = commitHistory(entry, [...pageStrokes, stroke])
      persistInk(nextPages)
      setInkDirty(true)
    },
    [activeTabId, persistInk]
  )

  const commitStroke = useCallback(
    (stroke: InkStroke): void => commitStrokeOn(pageIndex, stroke),
    [commitStrokeOn, pageIndex]
  )

  /** Step back one history entry. Clearing is undoable exactly like a stroke. */
  const undoStroke = useCallback((): void => {
    const current = useAppStore.getState().tabs.find((t) => t.tabId === activeTabId)
    if (!current) return
    const entry = historyRef.current[pageIndex]
    if (!entry || !canUndo(entry)) return
    const stepped = undoHistory(entry)
    historyRef.current[pageIndex] = stepped
    const restored = fromSnapshot<InkStroke>(stepped.present)
    const exists = current.ink.some((p) => p.pageIndex === pageIndex)
    const nextPages = exists
      ? current.ink.map((p) => (p.pageIndex === pageIndex ? { ...p, strokes: restored } : p))
      : [...current.ink, { pageIndex, strokes: restored }]
    persistInk(nextPages)
    setInkDirty(true)
  }, [activeTabId, pageIndex, persistInk])

  const clearInk = useCallback((): void => {
    const current = useAppStore.getState().tabs.find((t) => t.tabId === activeTabId)
    if (!current) return
    // Clearing is recorded as a change, so one undo brings every stroke back.
    const entry = historyRef.current[pageIndex] ?? initHistory<InkStroke>(currentStrokes)
    historyRef.current[pageIndex] = commitHistory(entry, [])
    const nextPages = current.ink.map((p) => (p.pageIndex === pageIndex ? { ...p, strokes: [] } : p))
    persistInk(nextPages)
    setInkDirty(true)
  }, [activeTabId, pageIndex, persistInk, currentStrokes])

  /** Leave the show immediately, without touching the annotations. */
  const leaveNow = useCallback((): void => {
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
  const exitNow = useCallback((): void => {
    if (inkDirty && inkOnExit === 'discard') persistInk(inkAtEntry.current)
    leaveNow()
  }, [inkDirty, inkOnExit, persistInk, leaveNow])

  const exitShow = useCallback((): void => {
    if (!inkDirty || inkOnExit === 'keep') {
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
  }, [inkDirty, inkOnExit, leaveNow, persistInk])

  const decideExit = useCallback(
    (choice: 'keep' | 'discard', remember: boolean): void => {
      setExitPrompt(false)
      if (remember) {
        setInkOnExit(choice)
        void platform().setSettings({ inkOnExit: choice })
      }
      if (choice === 'discard') persistInk(inkAtEntry.current)
      setInkDirty(false)
      leaveNow()
    },
    [persistInk, leaveNow]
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

  const stateRef = useRef({
    next,
    prev,
    boardOpen,
    ballOpen,
    magnifierOn,
    setMagnifierOn,
    exitShow,
    exitNow,
    tab
  })
  stateRef.current = { next, prev, boardOpen, ballOpen, magnifierOn, setMagnifierOn, exitShow, exitNow, tab }

  useEffect(() => {
    return platform().onPlayState((state) => {
      // The window already left fullscreen, so there is nothing left to ask about.
      if (!state.active) exitNow()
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
              strokes={tab?.ink.find((page) => page.pageIndex === index)?.strokes ?? []}
              drawing={tool === 'pen' || tool === 'eraser'}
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
        return tab?.nativeDeck ? <NativePageCanvas deck={tab.nativeDeck} pageIndex={index} /> : null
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
      tab?.nativeDeck,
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
    (index: number): InkStroke[] => tab?.ink.find((p) => p.pageIndex === index)?.strokes ?? [],
    [tab?.ink]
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

  const onStageClick = (event: ReactMouseEvent<HTMLDivElement>): void => {
    if (tool !== 'pointer' || boardOpen) return
    const rect = event.currentTarget.getBoundingClientRect()
    const position = (event.clientX - rect.left) / rect.width
    if (position > 0.66) next()
    else if (position < 0.34) prev()
    else pokeChrome()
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
      {singleColumn ? (
        <SingleColumnView
          category={categoryOf(tab?.filePath ?? '')}
          binding={{ viewMode, toolbarStyle }}
          pageCount={pageCount}
          pageSizes={tab?.pageSizes ?? []}
          renderPage={renderColumnPage}
          strokesOf={strokesOfPage}
          drawing={tool === 'pen' || tool === 'eraser'}
          tool={tool === 'eraser' ? 'eraser' : 'pen'}
          color={penColor}
          widthPx={penWidth}
          onCommitStroke={commitStrokeOn}
          initialPage={pageIndex}
          onVisiblePage={onColumnPage}
          onStrokeStart={collapseBall}
          controllerRef={columnRef}
        />
      ) : (
        <div
          className="slide-wrap"
          onClick={onStageClick}
          onPointerDown={() => {
            // The same rule as the column: a stroke starting puts the ball away.
            if (tool === 'pen' || tool === 'eraser') collapseBall()
          }}
          onMouseMove={(event) => {
            if (tool === 'eraser') setEraserAt({ x: event.clientX, y: event.clientY })
            else if (eraserAt) setEraserAt(null)
            pokeChrome()
          }}
          onMouseLeave={() => setEraserAt(null)}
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
                inkActive={tool !== 'pointer'}
                onTrigger={(triggerId) => {
                  const track = slide.triggers[triggerId]
                  if (!track) return
                  const done = triggerProgress[triggerId] ?? 0
                  // Clicking past the last step either restarts the track or holds it.
                  const nextStep = done >= track.steps.length ? (track.restart ? 1 : done) : done + 1
                  setTriggerProgress((prev) => ({ ...prev, [triggerId]: nextStep }))
                  pokeChrome()
                }}
              />
            ) : (
              <canvas ref={canvasRef} data-testid="playback-canvas" />
            )}
            <InkLayer
              boxWidth={box.width}
              boxHeight={box.height}
              strokes={currentStrokes}
              drawing={tool === 'pen' || tool === 'eraser'}
              tool={tool === 'eraser' ? 'eraser' : 'pen'}
              color={penColor}
              widthPx={penWidth}
              palmThreshold={palmThreshold}
              eraserSize={eraserSize}
              onPalmChange={setPalmActive}
              onCommit={commitStroke}
            />
          </div>
        </div>
      )}

      {boardOpen ? (
        <>
          <Whiteboard
            strokes={boardStrokes}
            tool={tool === 'eraser' ? 'eraser' : 'pen'}
            color={penColor}
            widthPx={penWidth}
            eraserSize={eraserSize}
            palmThreshold={palmThreshold}
            onCommit={(stroke) => setBoardStrokes([...boardStrokes, stroke])}
          />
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
        </>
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

      {magnifierOn && magnifierAt ? (
        <div
          className="magnifier"
          data-testid="magnifier"
          style={{
            left: magnifierAt.x - MAGNIFIER_SIZE / 2,
            top: magnifierAt.y - MAGNIFIER_SIZE / 2,
            width: MAGNIFIER_SIZE,
            height: MAGNIFIER_SIZE
          }}
          aria-hidden="true"
        >
          {isNative ? (
            /* A natively drawn page — a slide or a Word page — is live DOM, so the lens
               draws a second copy of it at the same authored size and scales that. Vector
               text stays vector: there is no re-rasterisation to flicker, and the glyph
               edges stay sharp at 4x, which is the whole reason to magnify a page of text.

               The copy is anchored to the page box, not to the window, so the transform
               has to put the point under the pointer in the middle of the circle in page
               coordinates. */
            <div className="magnifier-dom">
              <div
                className="magnifier-dom-scale"
                style={{
                  width: box.width > 0 ? box.width : undefined,
                  height: box.height > 0 ? box.height : undefined,
                  transform:
                    'translate(' +
                    (MAGNIFIER_SIZE / 2 - (magnifierAt.x - lensOrigin.x)) +
                    'px, ' +
                    (MAGNIFIER_SIZE / 2 - (magnifierAt.y - lensOrigin.y)) +
                    'px) scale(' +
                    magnifierZoom +
                    ')'
                }}
              >
                {isDocx ? (
                  tab?.deckId ? (
                    <DocxView deckId={tab.deckId} pageIndex={pageIndex} fit />
                  ) : null
                ) : slide ? (
                  <PptxSlideView slide={slide} step={step} showAll fit />
                ) : null}
              </div>
            </div>
          ) : (
            /* A PDF page, or a document drawn into a canvas, is already a bitmap: sampling
               it is exact and costs one blit per pointer move. */
            <canvas
              ref={magnifierCanvasRef}
              className="magnifier-canvas"
              data-testid="magnifier-canvas"
              style={{ width: MAGNIFIER_SIZE, height: MAGNIFIER_SIZE }}
            />
          )}

          <span className="magnifier-badge" data-testid="magnifier-badge">
            {magnifierZoom.toFixed(1)}×
          </span>
        </div>
      ) : null}

      {navPosition === 'side' && !boardOpen ? (
        <SideNav visible={sideNavVisible} onPrev={prev} onNext={next} />
      ) : null}

      {(tool === 'eraser' || palmActive) && eraserAt ? (
        <div
          className="eraser-cursor"
          data-testid="eraser-cursor"
          style={{ left: eraserAt.x, top: eraserAt.y, width: eraserSize, height: eraserSize }}
          aria-hidden="true"
        />
      ) : null}

      {toolbarStyle === 'fab' ? (
        <FloatingBallToolbar
          tool={tool}
          boardOpen={boardOpen}
          canUndo={boardOpen ? boardStrokes.length > 0 : canUndo(historyRef.current[pageIndex] ?? initHistory())}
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
          onUndo={boardOpen ? () => setBoardStrokes(boardStrokes.slice(0, -1)) : undoStroke}
          onClear={boardOpen ? () => setBoardStrokes([]) : clearInk}
          onToggleBoard={() => {
            setBoardOpen((v) => !v)
            setPopover(null)
            setBallOpen(false)
            pokeChrome()
          }}
          onEnd={exitShow}
        />
      ) : (
        <PlayToolbar
          tool={tool}
          boardOpen={boardOpen}
          canUndo={boardOpen ? boardStrokes.length > 0 : canUndo(historyRef.current[pageIndex] ?? initHistory())}
          penColor={penColor}
          penWidth={penWidth}
          eraserSize={eraserSize}
          visible={toolbarVisible}
          popover={popover}
          hidePaging={navPosition === 'side'}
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
            setBoardOpen((v) => !v)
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
          onUndo={
            boardOpen
              ? () => setBoardStrokes(boardStrokes.slice(0, -1))
              : undoStroke
          }
          onClear={boardOpen ? () => setBoardStrokes([]) : clearInk}
          onEnd={exitShow}
        />
      )}

      <ExitInkDialog
        open={exitPrompt}
        onDecide={decideExit}
        onCancel={() => setExitPrompt(false)}
      />

      {toast ? (
        <div className="play-toast" data-testid="play-toast">
          {toast}
        </div>
      ) : null}
    </div>
  )
}