/**
 * The application, running in a plain browser.
 *
 * This is not a mock of the UI: the real Preview, Playback and reading column are rendered
 * with the real styles, and only the shell seam is replaced. Decks are served from a local
 * static server, so the app's own deck loader — including its table repair and timing parse —
 * is what runs. A harness that imported the viewer directly could not have caught the table
 * identifier bug, because it never reached the app's repair pass at all.
 */

import { setPlatform, type PlatformApi } from '../src/renderer/src/platform/api'
import type { AppSettings, NativeOpenResult, InkPage } from '@shared/types'

const DECK_BASE = new URL('./decks/', location.href).toString()

interface DeckEntry {
  id: string
  file: string
  bytes: number
  slides: number
}

let deckIndex: DeckEntry[] = []
/** Whether a show is running, and who wants to know — the shell's play-state event. */
let playActive = false
let fullscreenActive = false
const playListeners: Array<(state: { active: boolean }) => void> = []
const hiddenActive = false
const windowListeners: Array<(state: { fullscreen: boolean; maximized: boolean; minimized: boolean; hidden: boolean }) => void> = []
function notifyWindowState(): void {
  for (const listener of windowListeners) {
    listener({ fullscreen: fullscreenActive, maximized: false, minimized: false, hidden: hiddenActive })
  }
}

const SETTINGS_DEFAULT: AppSettings = {
  cacheBudgetMb: 512,
  recentFiles: [],
  enableTransitions: true,
  navButtonPosition: 'side',
  keepToolbarInInkMode: true,
  inkOnExit: 'ask',
  keepElementMove: false,
  keepElementScale: false,
  // Keyed by DocumentCategory ('ppt'), not by engine name: a 'pptx' key matched no
  // category, so the preview found no binding and the reading-mode switch never appeared.
  bindings: {
    ppt: { viewMode: 'slide', showToolbar: true },
    docx: { viewMode: 'single-column', showToolbar: true },
    xls: { viewMode: 'single-column', showToolbar: true },
    pdf: { viewMode: 'slide', showToolbar: true }
  },
  autostart: false,
  closeToTray: true,
  themeColor: '#66CCFF',
  readerBackground: 'follow-theme',
  readerBackgroundCustom: '',
  toolbarThemeColor: '',
  palmThreshold: 28,
  showStartMode: 'prefer-here',
  showOpenExternal: false,
  wpsPath: '',
  allowElementMove: true,
  allowElementTransform: false,
  updateAutoCheck: false,
  updateMirror: '',
  toolbarOpacity: 82,
  sideNavOpacity: 82,
  home: {
    mode: 'builtin',
    title: '',
    subtitle: '',
    idleImagePath: '',
    dragImagePath: '',
    cursorImagePath: ''
  } as AppSettings['home']
} as AppSettings

let settings: AppSettings = SETTINGS_DEFAULT
const ink = new Map<string, InkPage[]>()

const noop = (): void => undefined

/** The extension a staged deck is served under, taken from its real file name. */
function extensionOf(id: string): string {
  const entry = deckIndex.find((item) => item.id === id)
  const match = entry?.file.match(/\.[^.]+$/)
  return match ? match[0].toLowerCase() : '.pptx'
}

/**
 * The shell the application talks to, backed by the local static server.
 *
 * Every method the app actually uses during a show is implemented for real; the ones that
 * need an operating system — dialogs, tray, updates, WPS — resolve to the empty answer a
 * user would get from a machine without those things, rather than pretending to succeed.
 */
const browserApi: PlatformApi = {
  probe: async () => ({ ok: false, error: { code: 'browser', message: 'not available' } }),
  // The PDF/engine fallback cannot exist in a browser: there is no converter behind it. Saying
  // so is correct — the app then shows its own message rather than a stack trace from a
  // half-built answer.
  open: async () => ({
    ok: false,
    error: { message: '浏览器验收环境没有 PDF 转换引擎', detail: 'browser harness' }
  }),
  openNative: async (path: string) => {
    const entry = deckIndex.find((item) => item.file === path)
    if (!entry) return null
    return {
      ok: true,
      deckId: entry.id,
      engineMode: 'native-pptx',
      slideCount: entry.slides,
      slideSize: { width: 1280, height: 720 },
      slidePaths: [],
      sourcePath: entry.file,
      sourceBytes: entry.bytes,
      format: {
        kind: 'deck',
        container: 'zip',
        declaredExt: 'pptx',
        extMismatch: false,
        encrypted: false,
        label: 'PPTX',
        reason: null
      }
    } as NativeOpenResult
  },
  openSpreadsheet: async () => ({ sheets: [] }),
  closeDeck: async () => undefined,
  reportMetrics: async () => undefined,
  pickFile: async () => null,
  pickFileOfCategory: async () => null,
  pickImage: async () => null,
  pickHomeHtml: async () => null,
  getPathForFile: () => '',
  onFileDrop: () => noop,
  onDragEvent: () => noop,
  // The app asks for the whole archive and then for individual parts; the harness server
  // answers both from the same staged file. The extension has to be the real one: a Word
  // document fetched under a .pptx name is a 404, which is how an unopenable deck was
  // mistaken for a renderer fault during acceptance.
  deckUrl: (deckId) => DECK_BASE + deckId + extensionOf(deckId),
  rawDeckUrl: (deckId) => DECK_BASE + deckId + extensionOf(deckId),
  pptxUrl: (deckId, partPath) =>
    new URL('parts/' + deckId + '/' + encodeURIComponent(partPath), location.href).toString(),
  setFullscreen: async (on: boolean) => {
    fullscreenActive = on
    notifyWindowState()
    return on
  },
  isFullscreen: async () => fullscreenActive,
  // The shell tells the app when a show starts and ends; without that the app never leaves
  // the preview page, so playback could not be exercised here at all.
  enterPlayback: async () => {
    fullscreenActive = true
    notifyWindowState()
    playActive = true
    for (const listener of playListeners) listener({ active: true })
  },
  exitPlayback: async () => {
    playActive = false
    for (const listener of playListeners) listener({ active: false })
    // Match the native command: keep the window fullscreen through the exit motion, then
    // release it and announce the final window state.
    window.setTimeout(() => {
      fullscreenActive = false
      notifyWindowState()
    }, 230)
  },
  onPlayState: (cb) => {
    playListeners.push(cb)
    return () => {
      const index = playListeners.indexOf(cb)
      if (index >= 0) playListeners.splice(index, 1)
    }
  },
  onWindowState: (cb) => {
    windowListeners.push(cb)
    return () => {
      const index = windowListeners.indexOf(cb)
      if (index >= 0) windowListeners.splice(index, 1)
    }
  },
  // Progress is reported through openProgressChannel, not through these.
  onProgress: () => noop,
  onOpenProgress: () => noop,
  // The shell's events are absent here, so the channel resolves at once and never fires.
  openProgressChannel: () => ({ ready: Promise.resolve(), unsubscribe: () => undefined }),
  onExternalOpen: () => noop,
  onCloseRequest: () => noop,
  onTrayHideRequest: () => noop,
  exitApp: async () => undefined,
  resetWindowLayout: async () => undefined,
  getCurrentWindowGeometry: async () => ({
    width: window.innerWidth,
    height: window.innerHeight,
    x: 0,
    y: 0,
    maximized: false
  }),
  minimizeWindow: async () => undefined,
  restoreWindow: async () => undefined,
  hideToTray: async () => undefined,
  listFontPacks: async () => [
    {
      id: 'noto-sans-sc',
      name: 'Noto Sans SC',
      description: '思源黑体风格的简体中文无衬线字体',
      license: 'SIL Open Font License 1.1',
      sizeMb: 17,
      installed: false,
      path: null
    }
  ],
  installFontPack: async (id: string) => ({
    id,
    name: 'Noto Sans SC',
    description: '思源黑体风格的简体中文无衬线字体',
    license: 'SIL Open Font License 1.1',
    sizeMb: 17,
    installed: true,
    path: 'browser://fonts/NotoSansSC-VF.ttf'
  }),
  openPathExternally: async () => ({ launched: false, error: 'browser' }),
  openInWps: async () => ({ launched: false, error: 'browser' }),
  pickWpsExecutable: async () => null,
  // A real save would open a dialog; the harness reports what the app asked for.
  saveSlideSnapshot: async (request) => ({
    saved: true,
    path: 'browser://snapshot/' + request.pageIndex,
    bytes: request.pngBase64.length
  }),
  recordRecentFile: async (path) => {
    // The real IPC returns the updated list; returning undefined made the renderer's
    // recent list undefined and crashed the next render that read recent.length.
    const next = [path, ...settings.recentFiles.filter((item) => item !== path)].slice(0, 12)
    settings = { ...settings, recentFiles: next }
    return next
  },
  getUpdateStatus: async () => ({ status: 'idle' }),
  checkForUpdates: async () => undefined,
  openUpdatePage: async () => undefined,
  loadInk: async (deckId) => ink.get(deckId) ?? [],
  saveInk: async (deckId, pages) => {
    ink.set(deckId, pages)
    // Keep a copy the page can be asked about, so a test can read what the app wrote.
    ;(window as unknown as { __ink: Map<string, InkPage[]> }).__ink = ink
  },
  getSettings: async () => settings,
  setSettings: async (patch) => {
    settings = { ...settings, ...patch } as AppSettings
    return settings
  },
  bootstrap: async () => ({
    settings,
    // A query parameter lets the harness open one deck through the app's own startup path.
    pendingOpenPath: new URLSearchParams(location.search).get('deck')
      ? fileOf(new URLSearchParams(location.search).get('deck') ?? '')
      : null,
    fullscreen: false,
    dataRoot: { mode: 'install', path: 'browser', created: false, migrated: false }
  }),
  reportReady: () => {
    ;(window as unknown as { __ready: boolean }).__ready = true
  },
  appVersion: async () => 'harness',
  onSettingsChanged: () => noop,
  openUrl: async () => undefined,
  openLog: async () => undefined,
  revealCache: async () => undefined,
  clearCache: async () => undefined,
  playState: () => ({ active: playActive, deckId: '', pageIndex: 0 }),
  windowState: () => ({ fullscreen: fullscreenActive, maximized: false, minimized: false, hidden: hiddenActive }),
  progress: () => ({ deckId: '', stage: 'probe', ratio: 0, message: '' }),
  openProgress: () => ({ deckId: '', path: '', stage: 'transfer', ratio: null, message: '' }),
  externalOpen: () => noop
} as unknown as PlatformApi

setPlatform(browserApi)

/** Start a show through the same seam the app's own control uses. */
export async function enterPlaybackForCheck(deckId: string, page: number): Promise<void> {
  await browserApi.enterPlayback(deckId, page)
}

/** End it again. */
export async function exitPlaybackForCheck(): Promise<void> {
  await browserApi.exitPlayback()
}

/** The decks this page can open, in a fixed order so a run is reproducible. */
export async function loadDeckIndex(): Promise<DeckEntry[]> {
  const response = await fetch(DECK_BASE + 'index.json')
  deckIndex = (await response.json()) as DeckEntry[]
  return deckIndex
}

export function deckIdOf(file: string): string | null {
  return deckIndex.find((entry) => entry.file === file)?.id ?? null
}

/** The file a deck id names, for a page that opens by short name. */
export function fileOf(id: string): string | null {
  return deckIndex.find((entry) => entry.id === id)?.file ?? null
}
