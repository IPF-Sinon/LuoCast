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

export type EngineStatus = {
  available: boolean
  id: EngineId
  path: string
  version: string
  /** Where the engine came from: bundled, registry, path, custom, com. */
  origin: 'bundled' | 'installed' | 'path' | 'custom' | 'com' | 'none'
  detail: string
}

/** Progress of an on-demand engine download. */
export interface EngineDownloadProgress {
  stage: 'downloading' | 'verifying' | 'extracting' | 'done' | 'error'
  receivedBytes: number
  totalBytes: number
  /** 0..1, or -1 when the server did not report a length. */
  ratio: number
  message: string
}

export interface AppSettings {
  /** Explicit soffice path override, empty means auto. */
  loPathOverride: string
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
  /** Per-category default view and toolbar, so a document reads and a deck presents. */
  bindings: Record<DocumentCategory, CategoryBinding>
  /** Start with Windows to preload the webview, so a later launch is instant. */
  autostart: boolean
  /** The accent colour the whole UI derives from. Defaults to 天依蓝. */
  themeColor: string
  /** What the reading column's paper sits on. */
  readerBackground: ReaderBackground
  /** Used when readerBackground is 'custom'. */
  readerBackgroundCustom: string
  /** A colour for the floating ball alone. Empty means it follows the theme. */
  toolbarThemeColor: string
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
  /**
   * Which engine renders PPTX slides.
   *
   * 'native' is the built-in engine. 'react-pptx' is the library-backed one, kept
   * switchable so a deck can be compared in both. It stays opt-in: it still drops run
   * highlights, and it has not been checked against a real deck page by page.
   */
  pptxEngine: PptxEngine
}

/**
 * Which renderer draws PPTX slides.
 *
 * The value is stored in settings and read when a deck is opened, so switching it takes
 * effect on the next open rather than immediately — the deck is already parsed by the
 * time the user reaches the setting.
 */
export type PptxEngine = 'native' | 'react-pptx'

/**
 * Where the engine setting falls back when the stored value is missing or unknown.
 *
 * react-pptx is the default from v2.1. The built-in engine stays selectable: it is the
 * fallback when react-pptx cannot parse an archive, and the comparison engine when a
 * page looks wrong.
 *
 * A settings file written before this field existed has no value, and a value this build
 * does not recognise is equally untrustworthy. Both now mean react-pptx, which is a
 * behaviour change from v2.0.1 — there the built-in engine was the default. The native
 * engine is still one select away, and it is still what a failed react-pptx parse falls
 * back to.
 */
export const DEFAULT_PPTX_ENGINE: PptxEngine = 'react-pptx'

/**
 * Read a stored engine value.
 *
 * Only the two known engines are accepted. Anything else — a missing field, a value from
 * a newer build, a hand-edited file — takes the default rather than being passed through
 * to code that switches on it.
 */
export function pptxEngineOf(value: unknown): PptxEngine {
  return value === 'native' || value === 'react-pptx' ? value : DEFAULT_PPTX_ENGINE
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

export interface CategoryBinding {
  viewMode: ViewMode
  toolbarStyle: ToolbarStyle
}

/** Everything the first screen needs, returned in one IPC round trip. */
export interface BootstrapInfo {
  settings: AppSettings
  /** File requested at launch, consumed once. */
  pendingOpenPath: string | null
  /** True when the window is already fullscreen. */
  fullscreen: boolean
}

export interface InkStroke {
  tool: 'pen' | 'highlighter' | 'eraser'
  color: string
  width: number
  /** Flat [x0, y0, x1, y1, ...] in slide-normalised coordinates. */
  points: number[]
}

export type InkPage = { pageIndex: number; strokes: InkStroke[] }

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