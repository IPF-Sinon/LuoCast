/** Shared types used by main, preload and renderer. */

export type DeckKind =
  | 'ooxml-presentation'
  | 'odp'
  | 'legacy-ppt'
  | 'encrypted-ooxml'
  | 'ooxml-document'
  | 'legacy-doc'
  | 'ooxml-sheet'
  | 'legacy-sheet'
  | 'pdf'
  | 'unsupported'

export type ContainerKind = 'zip' | 'cfb' | 'pdf' | 'unknown'

export type EngineId = 'com' | 'libreoffice' | 'none'

export interface FormatInfo {
  /** Detected kind, based on file content only. */
  kind: DeckKind
  container: ContainerKind
  /** Lower-case extension without the dot, as found on disk. */
  declaredExt: string
  /** True when the content disagrees with the declared extension. */
  extMismatch: boolean
  /** True when the payload is password protected. */
  encrypted: boolean
  /** Short human readable format label, e.g. "PPTX" or "PPT". */
  label: string
  /** Reason the file was rejected, present only when kind is unsupported. */
  reason?: string
}

export interface DeckInfo {
  deckId: string
  sourcePath: string
  sourceBytes: number
  sourceMtimeMs: number
  format: FormatInfo
  pageCount: number
  /** Page sizes in PDF points, in document order. */
  pageSizes: Array<{ width: number; height: number }>
  engine: EngineId
  /** Engine binary actually used, for the info drawer. */
  enginePath: string
  convertMs: number
  cached: boolean
  /** True when the deck contains at least one slide whose aspect ratio differs from the first page. */
  mixedAspect: boolean
  warnings: string[]
}

export type ConvertStage = 'probe' | 'convert' | 'parse' | 'done' | 'failed'

export interface ConvertProgress {
  deckId: string
  stage: ConvertStage
  /** 0..1, best effort. */
  ratio: number
  message: string
}

/**
 * A window size the app is pinned to, instead of one it remembers.
 *
 * Kept apart from the remembered geometry because the two answer different questions: the
 * remembered size is where the user last left the window, and this is a size they have
 * decided the app should always open at. A fixed size wins over a remembered one, and the
 * remembered one is left untouched, so turning the switch off brings the old behaviour back.
 */
export interface FixedWindowSize {
  enabled: boolean
  width: number
  height: number
  /** Fixed logical window position; null keeps the remembered position. */
  x?: number | null
  y?: number | null
  /** Put the size back after the window is restored from minimized. */
  applyOnUnminimize: boolean
}

/** One optional, license-curated font pack. */
export interface FontPackInfo {
  id: string
  name: string
  description: string
  license: string
  sizeMb: number
  installed: boolean
  path: string | null
}

/** Current logical window geometry, for the "take current value" buttons. */
export interface CurrentWindowGeometry {
  width: number
  height: number
  x: number | null
  y: number | null
  maximized: boolean
}

/** The smallest window the app will restore or accept as a fixed size. */
export const MIN_WINDOW_WIDTH = 480
export const MIN_WINDOW_HEIGHT = 360

/** The largest fixed size the app accepts. A sanity bound, not a real display size. */
export const MAX_FIXED_WINDOW_SIZE = 8192

/** The size a first launch opens at. Must match DEFAULT_WINDOW_* in src-tauri/src/types.rs. */
export const DEFAULT_WINDOW_WIDTH = 660
export const DEFAULT_WINDOW_HEIGHT = 432

/** The default fixed-window preference: off, at the default size. */
export const DEFAULT_FIXED_WINDOW_SIZE: FixedWindowSize = {
  enabled: false,
  width: DEFAULT_WINDOW_WIDTH,
  height: DEFAULT_WINDOW_HEIGHT,
  applyOnUnminimize: false
}

/** Clamp one dimension into the range Rust accepts, rounding to a whole pixel. */
export function clampWindowDimension(value: number, min: number): number {
  if (!Number.isFinite(value)) return min
  return Math.min(MAX_FIXED_WINDOW_SIZE, Math.max(min, Math.round(value)))
}

/**
 * The fixed size with every field in range, matching FixedWindowSize::clamped on the Rust
 * side, so the UI cannot show a number the backend would refuse.
 */
export function clampFixedWindowSize(size: FixedWindowSize): FixedWindowSize {
  return {
    enabled: size.enabled,
    width: clampWindowDimension(size.width, MIN_WINDOW_WIDTH),
    height: clampWindowDimension(size.height, MIN_WINDOW_HEIGHT),
    ...(size.x !== undefined
      ? { x: typeof size.x === 'number' && Number.isFinite(size.x) ? Math.round(size.x) : null }
      : {}),
    ...(size.y !== undefined
      ? { y: typeof size.y === 'number' && Number.isFinite(size.y) ? Math.round(size.y) : null }
      : {}),
    applyOnUnminimize: size.applyOnUnminimize
  }
}
export interface AppSettings {
  /** Slide cache budget in megabytes. */
  cacheBudgetMb: number
  /** Recent files, newest first. */
  recentFiles: string[]
  /** Play slide transitions during fullscreen playback. */
  enableTransitions: boolean
  /** Where the previous/next buttons live during a show. */
  navButtonPosition: 'bottom' | 'side'
  /** Keep the toolbar visible while an ink tool is active. */
  keepToolbarInInkMode: boolean
  /** What to do with this session's annotations when the show ends. */
  inkOnExit: 'ask' | 'keep' | 'discard'
  /**
   * Whether a show's element moves are kept after the show ends.
   *
   * Separate from allowElementMove, which is permission to drag at all: a presenter may want
   * to move an answer out of the way for one lesson without the deck staying that way, and
   * may equally want the new position to survive. Default off, so nothing changes silently.
   */
  keepElementMove: boolean
  /** Whether a show's element scale and rotation are kept after the show ends. */
  keepElementScale: boolean
  /** Per-category default view and toolbar, so a document reads and a deck presents. */
  bindings: Record<DocumentCategory, CategoryBinding>
  /** Start with Windows to preload the webview, so a later launch is instant. */
  autostart: boolean
  /** Whether closing the window hides it in the tray. */
  closeToTray: boolean
  /** The accent colour the whole UI derives from. Defaults to 天依蓝. */
  themeColor: string
  /** What the reading column's paper sits on. */
  readerBackground: ReaderBackground
  /** Used when readerBackground is 'custom'. */
  readerBackgroundCustom: string
  /** A colour for the floating ball alone. Empty means it follows the theme. */
  toolbarThemeColor: string
  /** How opaque the floating toolbar is, 30..100 as a percentage. */
  toolbarOpacity: number
  /** Whether the window reopens at the size it was last closed at. */
  rememberWindowSize: boolean
  /** How opaque the side paging rail is, 30..100 as a percentage. */
  sideNavOpacity: number
  /** Which "start the show" offer the preview footer makes. */
  showStartMode: ShowStartMode
  /** Whether the preview shows a button that opens the file in another program. */
  showOpenExternal: boolean
  /** The WPS executable to use, or empty to detect it. */
  wpsPath: string
  /** Whether elements can be dragged during a show by default. */
  allowElementMove: boolean
  /** Whether elements can be resized and rotated during a show by default. */
  allowElementTransform: boolean
  /** Whether a launch quietly asks whether a newer release exists. */
  updateAutoCheck: boolean
  /** An HTTPS base URL that proxies the release API, or empty for GitHub itself. */
  updateMirror: string
  /** Contact size, in CSS pixels, at which a touch counts as a palm. */
  palmThreshold: number
  /** How large the interface text is. */
  uiFontSize: UiFontSize
  /** What the home page shows. */
  home: HomeConfig
  /** When the bottom toolbar gets out of the way during a show. */
  toolbarAutoHide: AutoHideConfig
  /** When the side paging buttons get out of the way during a show. */
  sideNavAutoHide: AutoHideConfig
  /** A size the app should always open at, ignoring the remembered one while it is on. */
  fixedWindowSize: FixedWindowSize
  /** Close document tabs when the app is minimized. Default true. */
  closeTabsOnMinimize?: boolean
}

/**
 * What the preview footer offers for starting a show.
 *
 * - prefer-here  both, with "from this page" as the primary
 * - prefer-start both, with "from the beginning" as the primary
 * - here-only    only "from this page"
 * - start-only   only "from the beginning"
 */
export type ShowStartMode = 'prefer-here' | 'prefer-start' | 'here-only' | 'start-only'

/** One page handed to the native save dialog. */
export interface SlideSnapshotPayload {
  /** A complete PNG, base64 encoded. */
  pngBase64: string
  format: 'png' | 'html'
  /** Suggested document title; the native side sanitises it into a file name. */
  title: string
  pageIndex: number
  pageCount: number
}

/** What the save dialog did. */
export interface SlideSnapshotSaveResult {
  saved: boolean
  path: string | null
  bytes: number
  format: 'png' | 'html'
}

/** What happened when a document was handed to WPS Office. */
export interface WpsLaunch {
  launched: boolean
  /** Why it did not start, empty when it did. */
  error: string
  /** The executable used, for the settings hint. */
  program: string
}

/** What an update check found, as the settings sheet shows it. */
export interface UpdateStatus {
  current: string
  latest: string
  available: boolean
  url: string
  notes: string
  error: string
}

/**
 * How a piece of chrome decides whether to be on screen.
 *
 * - never  it stays put; the presenter decides when it goes away.
 * - delay  it fades after a few idle seconds and comes back on any pointer movement.
 * - always it is hidden until the pointer enters its hot zone at the screen edge, and
 *          hides again when the pointer leaves. For a projector, where a bar sitting at
 *          the bottom of the frame is the one thing an audience keeps looking at.
 */
export type AutoHideMode = 'never' | 'always' | 'delay'

export interface AutoHideConfig {
  mode: AutoHideMode
  /** Idle seconds before hiding. Only meaningful when mode is 'delay'. */
  seconds: number
}

/** The range the settings UI offers for the idle delay. */
export const AUTO_HIDE_MIN_SECONDS = 1
export const AUTO_HIDE_MAX_SECONDS = 60
export const AUTO_HIDE_DEFAULT_SECONDS = 3

/**
 * How close to the screen edge the pointer has to be for a hot zone to open.
 *
 * The bottom bar sits 26px off the bottom edge, so 28 covers it; the side paging
 * buttons are narrower than they are tall, so they get 32.
 */
export const TOOLBAR_HOT_ZONE_PX = 28
export const SIDE_NAV_HOT_ZONE_PX = 32

/** The default for both new fields, kept here so Rust and the UI cannot disagree. */
export const DEFAULT_TOOLBAR_AUTO_HIDE: AutoHideConfig = { mode: 'delay', seconds: 3 }
export const DEFAULT_SIDE_NAV_AUTO_HIDE: AutoHideConfig = { mode: 'never', seconds: 3 }

/**
 * How large the interface text is.
 *
 * A classroom projector is read from the back of a room and a 13-inch laptop from 50 cm,
 * so one size cannot serve both. The steps are fixed rather than a number: every value in
 * the stylesheet is derived from --ui-font-size, so an arbitrary number would scale
 * layout that was never checked at that size.
 */
export type UiFontSize = 'small' | 'normal' | 'large'

/** The pixel size each step maps to. */
export const UI_FONT_SIZE_PX: Record<UiFontSize, number> = {
  small: 13,
  normal: 14,
  large: 16
}

/**
 * What the reading column's backdrop is.
 *
 * A document is white paper. Putting it on near-black is the most fatiguing pairing there is
 * and the one a classroom projector shows worst, so the default follows the accent.
 */
export type ReaderBackground = 'follow-theme' | 'grey' | 'white' | 'night' | 'custom'

/** How the home page is built and what it displays. */
export interface HomeConfig {
  mode: 'builtin' | 'custom-html'
  title: string
  subtitle: string
  /** Empty means the bundled mascot. */
  idleImagePath: string
  dragImagePath: string
  /** The small image that follows the cursor during a drag. Empty means the built-in bun. */
  dragBadgeImagePath: string
  /** Absolute path to the user's own .html entry file. */
  customHtmlPath: string
}

/** What a file is for the purpose of choosing a view. */
export type DocumentCategory = 'ppt' | 'pdf' | 'docx' | 'xls'

/** How pages are laid out. */
export type ViewMode = 'slide' | 'single-column'

/** How the playback toolbar is presented. */
export type ToolbarStyle = 'bar' | 'fab'

/** Where the previous/next buttons sit during a show. */
export type NavPosition = 'bottom' | 'side'

export interface CategoryBinding {
  viewMode: ViewMode
  toolbarStyle: ToolbarStyle
  /**
   * Presentation chrome overrides, per file type. Absent means "follow the app-wide
   * default" — the four rows at the top of the reading section — so an older settings
   * file keeps behaving exactly as it did, and only an explicit choice here wins.
   */
  navPosition?: NavPosition
  toolbarAutoHide?: AutoHideConfig
  sideNavAutoHide?: AutoHideConfig
  keepToolbarInInkMode?: boolean
}

/** Which layout this launch is using on disk. */
export type DataMode = 'install' | 'portable'

/**
 * Where this launch is keeping its data.
 *
 * Runtime information, never written back to settings.json: it describes what the backend
 * actually resolved, so the settings sheet can show the path and say when a portable folder
 * was created. A portable launch never imports an install profile, so `migrated` is always
 * false; the field is kept so the bootstrap shape does not change.
 */
export interface DataRootInfo {
  mode: DataMode
  /** Absolute path the app reads and writes settings, ink and cache under. */
  path: string
  /** True when this launch created the folder for the first time. */
  created: boolean
  /** True when settings and annotations were copied in from a previous install. */
  migrated: boolean
  /** Set when the folder cannot be used; the UI must show it rather than pretend. */
  error?: string
}

/** Everything the first screen needs, returned in one IPC round trip. */
export interface BootstrapInfo {
  settings: AppSettings
  /** File requested at launch, consumed once. */
  pendingOpenPath: string | null
  /** True when the window is already fullscreen. */
  fullscreen: boolean
  /** Where this launch is keeping its data. */
  dataRoot: DataRootInfo
}

export interface InkStroke {
  tool: 'pen' | 'highlighter' | 'eraser'
  color: string
  width: number
  /**
   * The width sampled at each point, in CSS pixels, when it is not constant along the
   * stroke. A palm eraser is as wide as the hand, and a hand changes size as it rolls off
   * the panel; recording a width per point lets a repaint reproduce exactly what was
   * erased instead of repainting the whole swipe at its widest contact.
   *
   * Optional and aligned with `points` (one entry per point). Absent — a pen, the ordinary
   * eraser, or an annotation saved before this field existed — means `width` is used for
   * the whole stroke. Unknown to older readers, so keeping it optional is what makes it
   * backward compatible.
   */
  pointWidths?: number[]
  /** Flat [x0, y0, x1, y1, ...] in slide-normalised coordinates. */
  points: number[]
}

/** One element's kept placement, in slide pixels and scale from the shape as authored. */
export interface InkTransform {
  nodeId: string
  x: number
  y: number
  scaleX: number
  scaleY: number
  rotationDeg: number
}

export type InkPage = {
  pageIndex: number
  strokes: InkStroke[]
  /**
   * Moves and scale the presenter asked to keep.
   *
   * Absent in every file written before the option existed, so a reader must treat a
   * missing list as "nothing kept" rather than as an error.
   */
  transforms?: InkTransform[]
}

/** Lightweight format probe result, used before committing to a conversion. */
export type ProbeResult =
  | {
      ok: true
      format: FormatInfo
      bytes: number
      mtimeMs: number
    }
  | {
      ok: false
      error: AppErrorPayload
    }

export type OpenResult =
  | {
      ok: true
      info: DeckInfo
    }
  | {
      ok: false
      error: AppErrorPayload
    }

/** Result of opening a deck with the native PPTX engine. */
export type NativeOpenResult =
  | {
      ok: true
      deckId: string
      engineMode: 'native-pptx'
      slideCount: number
      /** Slide canvas size in CSS pixels. */
      slideSize: { width: number; height: number }
      /** Internal part path per slide, in presentation order. */
      slidePaths: string[]
      sourcePath: string
      sourceBytes: number
      format: FormatInfo
    }
  | {
      ok: false
      error: AppErrorPayload
    }

export interface AppErrorPayload {
  code: AppErrorCode
  message: string
  detail?: string
}

export type AppErrorCode =
  | 'ENOENT'
  | 'EACCES'
  | 'EEMPTY'
  | 'ETOOBIG'
  | 'EBADFORMAT'
  | 'EUNSUPPORTED'
  | 'EENCRYPTED'
  | 'ENOENGINE'
  | 'ECONVERT'
  | 'ETIMEOUT'
  | 'ECANCELLED'
  | 'EINTERNAL'
