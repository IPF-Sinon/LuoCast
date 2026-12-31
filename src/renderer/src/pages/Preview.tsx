import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { PointerEvent as ReactPointerEvent } from 'react'
import { zh } from '@shared/strings.zh'
import { categoryOf, formatLabel } from '@shared/formats'
import { samePath, useAppStore } from '../store'
import type { TabItem } from '../lib/tabs'
import { loadPdf, preloadPdfjs, readFirstPageSize, readPageSizes } from '../lib/pdf'
import { RenderQueue } from '../lib/render'
import { loadReactPptxDeck, readRawDeck } from '../lib/pptx/deck'
import { advanceProgress, nextStage, openProgress, progressMatches, type OpenProgress } from '../lib/open-progress'
import type { SlideModel } from '../lib/pptx/types'
import { forgetDocx, prepareDocx } from '../lib/docx/registry'
import { forgetSheet, loadSheet } from '../lib/sheet/registry'
import { DocxView } from '../components/DocxView'
import { SheetView } from '../components/SheetView'
import { ThumbRail } from '../components/ThumbRail'
import { SlideStage } from '../components/SlideStage'
import { PptxSlideView } from '../components/PptxSlideView'
import { PreviewInk } from '../components/PreviewInk'
import type { ElementTransform } from '../lib/element-transform'
import { captureSlideSnapshot } from '../lib/slide-snapshot'
import { useTimedNotice } from '../lib/timed-notice'
import { ContextSubmenu } from '../components/ContextSubmenu'
import { decorationVisibility } from '../lib/decorations'
import { PendingChangesDialog } from '../components/PendingChangesDialog'
import { discardSettingsDraft, settingsDraftIsDirty } from '../lib/settings-draft'
import { TabBar } from '../components/TabBar'
import { ChevronDown, ChevronUp, Folder, Play } from '../components/icons'
import { SettingsSheet } from '../components/Sheets'
import { ExitInkDialog } from '../components/ExitInkDialog'
import { HomeView } from '../components/HomeView'
import { InlineReader } from '../components/InlineReader'
import { AboutModal } from '../components/AboutModal'
import '../styles/preview.css'
import '../styles/home.css'
import '../styles/pptx.css'
import { platform } from '../platform/api'
import type { HomeCategory } from '../platform/api'
import type { AppSettings, InkPage, ShowStartMode } from '@shared/types'

/** The preview's zoom range. 1 is fit-to-stage. */
export const MIN_STAGE_ZOOM = 0.5
export const MAX_STAGE_ZOOM = 3

export interface StageView {
  zoom: number
  pan: { x: number; y: number }
}

interface Box {
  width: number
  height: number
}

type StageGesture =
  | { kind: 'pan'; id: number; startX: number; startY: number; baseX: number; baseY: number }
  | {
      kind: 'pinch'
      startDistance: number
      startMidX: number
      startMidY: number
      startZoom: number
      startPanX: number
      startPanY: number
    }

export function clampStageZoom(value: number): number {
  if (!Number.isFinite(value)) return 1
  return Math.min(MAX_STAGE_ZOOM, Math.max(MIN_STAGE_ZOOM, value))
}

/**
 * The fitted page, in CSS pixels, at a zoom of 1.
 *
 * Fitted is the largest rectangle of the page's own shape that fits the box it was given.
 * The box must be the stage's content box (clientWidth/clientHeight, which are layout
 * pixels and already exclude the padding) — measuring the padded box was what made the
 * page larger than its own whitespace and clipped two of its edges.
 */
export function fitPageBox(box: Box, ratio: number): Box {
  if (!(box.width > 0) || !(box.height > 0)) return { width: 0, height: 0 }
  const safeRatio = ratio > 0 && Number.isFinite(ratio) ? ratio : 16 / 9
  const width = Math.min(box.width, box.height * safeRatio)
  return { width, height: width / safeRatio }
}

/**
 * How far the page may travel before an edge would leave the stage empty.
 *
 * Computed from the page, not from the stage: a fitted page is smaller than the stage in
 * one direction, so the old bound let the reader drag a slide off-centre by the stage's
 * own size and stare at nothing.
 */
export function stagePanLimit(box: Box, fit: Box, zoom: number): { x: number; y: number } {
  return {
    x: Math.max(0, (fit.width * zoom - box.width) / 2),
    y: Math.max(0, (fit.height * zoom - box.height) / 2)
  }
}

export function clampStagePan(
  pan: { x: number; y: number },
  limit: { x: number; y: number }
): { x: number; y: number } {
  return {
    x: Math.min(limit.x, Math.max(-limit.x, pan.x)),
    y: Math.min(limit.y, Math.max(-limit.y, pan.y))
  }
}

/**
 * The zoom and pan that keep the point under an offset exactly where it is.
 *
 * Offsets are from the stage's centre, which is where the stylesheet scales and
 * translates from, so a zoom is a plain similarity transform: the point sits at
 * (offset - pan) / zoom in page units, and the new pan puts it back under the same pixel.
 */
export function zoomAboutPoint(
  current: StageView,
  box: Box,
  fit: Box,
  nextZoom: number,
  offsetX: number,
  offsetY: number
): StageView {
  const zoom = clampStageZoom(nextZoom)
  if (current.zoom <= 0) return { zoom, pan: current.pan }
  const worldX = (offsetX - current.pan.x) / current.zoom
  const worldY = (offsetY - current.pan.y) / current.zoom
  return {
    zoom,
    pan: clampStagePan(
      { x: offsetX - worldX * zoom, y: offsetY - worldY * zoom },
      stagePanLimit(box, fit, zoom)
    )
  }
}

export default function PreviewPage({ active = true }: { active?: boolean }) {
  const tabs = useAppStore((s) => s.tabs)
  const activeTabId = useAppStore((s) => s.activeTabId)
  const tab = useMemo(() => tabs.find((t) => t.tabId === activeTabId) ?? null, [tabs, activeTabId])
  const [recent, setRecent] = useState<string[]>([])

  const [settingsOpen, setSettingsOpen] = useState(false)
  /** Which start-show offers the footer makes, and whether the external-open button shows. */
  const [startMode, setStartMode] = useState<ShowStartMode>('prefer-here')
  /**
   * Preview zoom and pan, driven by a pinch, a drag, or the wheel.
   *
   * Held in one object on purpose: a zoom moves the pan with it to keep the pointer's
   * point still, and setting them separately would show one frame with the page in the
   * wrong place.
   */
  const [stage, setStage] = useState<StageView>({ zoom: 1, pan: { x: 0, y: 0 } })
  const stageZoom = stage.zoom
  const stagePan = stage.pan
  /**
   * The stage element, held in state rather than a ref.
   *
   * The wheel listener and the resize observer attach to it, and the stage is unmounted
   * while a document is open in the reading workspace — a ref would leave both attached to
   * the element that is gone.
   */
  const [stageEl, setStageEl] = useState<HTMLDivElement | null>(null)
  /** Every pointer currently down on the stage, by id. Two of them make a pinch. */
  const pointers = useRef(new Map<number, { x: number; y: number }>())
  /** The gesture in flight: a drag of one pointer, or a pinch of two. */
  const gesture = useRef<StageGesture | null>(null)
  /**
   * Pointers this stage has captured.
   *
   * Capture is taken when a gesture is actually recognised, never on a bare press: a
   * captured pointer retargets the click that follows it, so capturing every press would
   * take away the double click that starts the show.
   */
  const captured = useRef(new Set<number>())
  /**
   * The live view, page ratio and readiness, for listeners bound outside React.
   *
   * The wheel listener is attached once, so it cannot read the render closure it was
   * created in without going stale on every zoom.
   */
  const stageLive = useRef<{ view: StageView; ratio: number; enabled: boolean }>({
    view: { zoom: 1, pan: { x: 0, y: 0 } },
    ratio: 16 / 9,
    enabled: false
  })
  const [showExternal, setShowExternal] = useState(false)
  /** A short message shown over the footer; save successes dismiss themselves. */
  const { notice, showNotice, dismissNotice } = useTimedNotice()
  /** Where the preview's context menu is, in window coordinates, or null when closed. */
  const [previewMenu, setPreviewMenu] = useState<{ x: number; y: number } | null>(null)
  /** True while a share is being captured, so a second press cannot start another. */
  const [sharing, setSharing] = useState(false)
  const [aboutOpen, setAboutOpen] = useState(false)
  /**
   * A tab waiting on the "keep these annotations?" question.
   *
   * The close is parked here rather than done and undone: releaseTab has already thrown
   * the parsed deck away by the time a prompt could be shown, so the only honest order is
   * to ask first and close after. Null means no close is pending.
   */
  const [inkPrompt, setInkPrompt] = useState<{
    tabId: string
    /** 'cancel' means the user kept the tab open, so the close must not proceed. */
    resolve: (decision: 'keep' | 'discard' | 'cancel') => void
  } | null>(null)
  /** The annotations the tab held before this session's drawing, for "discard". */
  const inkBaseline = useRef<Map<string, InkPage[]>>(new Map())
  /** One close queue at a time: a second X must not interleave with the first. */
  const queueRunning = useRef(false)
  const [pendingPrompt, setPendingPrompt] = useState<{
    title: string
    detail?: string
    resolve: (choice: 'save' | 'discard' | 'cancel') => void
  } | null>(null)
  /** The setting that decides whether closing asks at all. */
  const [inkOnExit, setInkOnExit] = useState<'ask' | 'keep' | 'discard'>('ask')
  const [closeTabsOnMinimize, setCloseTabsOnMinimize] = useState(true)
  const minimizeHandled = useRef(false)
  /**
   * The home page configuration.
   *
   * Kept here rather than read inside HomeView so that closing the settings sheet can
   * refresh it: the sheet edits these values, and the page behind it should show the
   * change without a reload.
   */
  const [home, setHome] = useState<AppSettings['home'] | null>(null)
  /** Passed to a custom home page so it can theme itself to match the app. */
  const [themeColor, setThemeColor] = useState<string>('#66CCFF')
  /**
   * How each kind of document should be laid out.
   *
   * A document bound to single-column opens straight into the reading workspace, with no
   * preview stage and no "start presenting" step: a Word file is something you read, and
   * making the reader press a button meant for slides to reach their own text was the
   * whole complaint.
   */
  const [bindings, setBindings] = useState<AppSettings['bindings'] | null>(null)
  const [fullscreen, setFullscreen] = useState(false)
  /** Set when the lite build needs the engine to open the requested file. */
  /**
   * Bumped when a slide finishes parsing.
   *
   * The deck mutates its slide cache in place, so nothing React watches changes when
   * a slide arrives; this is the signal that a repaint is due.
   */
  const queue = useMemo(() => new RenderQueue(), [])
  /**
   * One open generation per tab, not one for the window.
   *
   * A single counter meant opening a second file invalidated the first file's callbacks:
   * its status updates were dropped and it sat on "loading" for good. Each tab now has
   * its own generation, so two decks open independently and the earlier one still finishes.
   */
  const openTokens = useRef<Record<string, number>>({})

  const store = useAppStore
  const update = store.getState().updateTab

  /** Release whatever the given tab holds, in renderer and main. */
  const releaseTarget = useCallback(async (target: TabItem): Promise<void> => {
    if (target.pdfDoc) {
      try {
        await target.pdfDoc.destroy()
      } catch {
        // Already gone is fine.
      }
    }
    if (target.deckId) {
      // The release now runs after the tab has left the store. If the same file was
      // reopened in the meantime, its tab already points at this deck id and the release
      // must not tear down the fresh copy it just prepared.
      const stillUsed = useAppStore
        .getState()
        .tabs.some((tab) => tab.tabId !== target.tabId && tab.deckId === target.deckId)
      if (stillUsed) return
      // A prepared document is keyed by deck id, and the id is derived from the
      // file's path, size and mtime: closing the deck must drop the parsed copy, or
      // an edited file would be reopened from a stale parse.
      forgetDocx(target.deckId)
      forgetSheet(target.deckId)
      await platform().closeDeck(target.deckId)
    }
  }, [])

  const releaseTab = useCallback(
    async (tabId: string): Promise<void> => {
      const target = useAppStore.getState().tabs.find((t) => t.tabId === tabId)
      if (target) await releaseTarget(target)
    },
    [releaseTarget]
  )

  const mountPdf = useCallback(
    async (
      tabId: string,
      deckId: string,
      url: string,
      token: number,
      extra: Partial<Parameters<typeof update>[1]> = {}
    ): Promise<void> => {
      const doc = await loadPdf(url)
      const first = await readFirstPageSize(doc)
      if (token !== openTokens.current[tabId]) {
        await doc.destroy()
        return
      }
      update(tabId, {
        pdfDoc: doc,
        pdfUrl: url,
        deckId,
        pageCount: doc.numPages,
        pageSizes: first ? [first] : [],
        status: 'ready',
        progressRatio: 1,
        ...extra
      })

      void readPageSizes(doc, (sizes) => {
        if (openTokens.current[tabId] !== token) return
        update(tabId, { pageSizes: sizes })
      }).then((sizes) => {
        if (openTokens.current[tabId] !== token) return
        void platform().reportMetrics(deckId, doc.numPages, sizes)
      })
    },
    [update]
  )

  const openFile = useCallback(
    async (filePath: string): Promise<void> => {
      // Re-focusing an already loaded tab must not re-open anything. This has to be
      // decided before openTab runs: openTab makes the tab active, so any comparison
      // against activeTabId afterwards is comparing a value it just set and can never
      // differ. The old check did exactly that and so always fell through to the reload
      // below — opening the same file twice tore down a perfectly good deck and rebuilt it.
      const loaded = useAppStore
        .getState()
        .tabs.find((t) => t.kind === 'document' && samePath(t.filePath, filePath))
      // A tab that is still loading counts as already open: focusing it is what the user
      // asked for. Falling through here re-ran the whole open path, and its release step
      // dropped the parsed document, so coming back to a Word file re-parsed it from
      // scratch and showed "loading" a second time.
      if (loaded && (loaded.status === 'ready' || loaded.status === 'loading')) {
        useAppStore.getState().setActiveTab(loaded.tabId)
        return
      }

      const tabId = useAppStore.getState().openTab(filePath)
      const token = (openTokens.current[tabId] = (openTokens.current[tabId] ?? 0) + 1)
      const existing = useAppStore.getState().tabs.find((t) => t.tabId === tabId)
      await releaseTab(tabId)
      update(tabId, {
        status: 'loading',
        error: null,
        progressRatio: null,
        progressMessage: zh.preview.stageProbe,
        pdfDoc: null,
        pdfUrl: null,
        deckId: ''
      })

      /**
       * Note a file in the home page's history.
       *
       * Only called once the document is actually on screen: a file that failed to parse
       * is not something to offer back. The host owns the de-duplication and the cap, so
       * every format lands in one list.
       */
      const noteOpened = (opened: string): void => {
        void platform()
          .recordRecentFile(opened)
          .then((list) => {
            // A host that breaks the Promise<string[]> contract must not turn the recent
            // list undefined: the next render reading recent.length would take the whole
            // window down with it.
            if (token === openTokens.current[tabId] && Array.isArray(list)) setRecent(list)
          })
          .catch(() => undefined)
      }

      let latestProgress: OpenProgress | null = null
      const report = (progress: OpenProgress) => {
        if (token !== openTokens.current[tabId]) return
        const next = advanceProgress(latestProgress, progress)
        if (next === latestProgress) return
        latestProgress = next
        update(tabId, { progressMessage: next.message, progressRatio: next.measured })
      }
      const openProgressChannel = platform().openProgressChannel((progress) => {
        if (!progressMatches(progress, filePath)) return
        const stage = nextStage(progress.stage)
        if (stage) report(openProgress(filePath, stage))
      })
      const unsubscribe = platform().onProgress((progress) => {
        if (token !== openTokens.current[tabId]) return
        // The engine's own conversion events. This build has no engine, so anything that
        // arrives here is a stage of the open path, and it must not wipe the measured
        // fraction the transfer reader is reporting: that was why the bar sat still while
        // a large archive was read. A real measurement therefore wins over a stage event
        // that carries none.
        const measured = typeof progress.ratio === 'number' && Number.isFinite(progress.ratio)
        if (!measured && latestProgress?.measured !== null && latestProgress !== null) return
        const message =
          progress.stage === 'convert'
            ? zh.preview.stageConvert
            : progress.stage === 'parse'
              ? zh.preview.stageParse
              : progress.stage === 'done'
                ? zh.preview.stageDone
                : zh.preview.stageProbe
        update(tabId, { progressMessage: message, progressRatio: progress.ratio })
      })

      try {
        // A spreadsheet is not a ZIP of OOXML parts the renderer can parse: calamine
        // reads it on the Rust side, so it is opened through its own call and never
        // reaches open_native. On the lite build there is no engine, so this is the
        // only path that can succeed at all.
        if (categoryOf(filePath) === 'xls') {
          update(tabId, { progressMessage: '正在读取表格', progressRatio: null })
          // Keyed by path rather than by deck id: the id is computed on the Rust side
          // and only arrives with the model, so the path is the only thing known here.
          const book = await loadSheet(filePath, platform(), filePath, {})
          if (token !== openTokens.current[tabId]) return
          // One page per worksheet: a workbook is a set of sheets, and the tab bar is
          // the sheet selector, so the page count is the sheet count.
          update(tabId, {
            engineMode: 'native-pptx',
            deckId: book.deckId,
            pageCount: Math.max(1, book.sheets.length),
            pageSizes: [],
            status: 'ready',
            progressRatio: 1,
            convertMs: 0
          })
          const ink = await platform().loadInk(book.deckId)
          inkBaseline.current.set(tabId, ink)
          update(tabId, { ink })
          document.title = zh.windowTitle(existing?.title ?? '')
          noteOpened(filePath)
          return
        }

        // Native first: a PPTX needs no conversion at all.
        await openProgressChannel.ready
        if (token !== openTokens.current[tabId]) return
        const native = await platform().openNative(filePath)
        if (token !== openTokens.current[tabId]) return

        if (native && native.ok) {
          // A Word document has no slides: open_native reports an empty slide list
          // for one, and the document supplies the page count and the page boxes
          // once it has been parsed and paginated.
          if (categoryOf(filePath) === 'docx') {
            // Publish the deck id before the long pagination pass, so the reading view can
            // be opened straight away ("边查看边解析") instead of waiting for the count.
            update(tabId, { engineMode: 'native-pptx', deckId: native.deckId })
            // Reading the bytes is measurable, so it gets a real fraction; parsing is one
            // WASM call with no progress API, so it gets an honest indeterminate bar and a
            // sentence rather than a frozen window with nothing on it.
            const sizeMb = native.sourceBytes > 0 ? (native.sourceBytes / (1024 * 1024)).toFixed(1) + ' MB' : ''
            update(tabId, {
              progressMessage: sizeMb ? '正在读取文档 ' + sizeMb : '正在读取文档',
              progressRatio: 0
            })
            // Hand the tab to the reader NOW, before parsing finishes.
            //
            // Waiting for prepareDocx meant the full-screen progress overlay stayed up for
            // the whole parse and pagination — the reported "the window is fullscreen but
            // nothing changes until the DOCX is parsed". The reader mounts immediately with
            // an empty document and fills in as the engine reports progress; the overlay is
            // gone because the tab is no longer "loading".
            update(tabId, {
              engineMode: 'native-pptx',
              deckId: native.deckId,
              pageCount: 1,
              pageSizes: [],
              status: 'ready',
              progressRatio: 1,
              convertMs: 0
            })
            const docx = await prepareDocx(native.deckId, platform(), (stage) => {
              if (token !== openTokens.current[tabId]) return
              if (stage === 'parse') {
                update(tabId, {
                  progressMessage: '正在解析文档结构…' + (sizeMb ? '（' + sizeMb + '）' : ''),
                  progressRatio: null
                })
              } else {
                update(tabId, {
                  progressMessage: '正在排版分页…' + (sizeMb ? '（' + sizeMb + '）' : ''),
                  progressRatio: null
                })
              }
            })
            if (token !== openTokens.current[tabId]) return
            if (docx) {
              update(tabId, {
                engineMode: 'native-pptx',
                deckId: native.deckId,
                pageCount: docx.pages.length,
                pageSizes: docx.pageSizes,
                hasComplexObjects: docx.document.hasComplexObjects,
                status: 'ready',
                progressRatio: 1,
                convertMs: 0
              })
              const ink = await platform().loadInk(native.deckId)
              inkBaseline.current.set(tabId, ink)
          update(tabId, { ink })
              document.title = zh.windowTitle(existing?.title ?? '')
              noteOpened(filePath)
              return
            }
            // The archive held no word/document.xml, so there is nothing to draw
            // natively. Fall through to the engine rather than show a blank stage.
          } else {
            report(openProgress(filePath, 'transfer'))
            // A large archive is read with a real byte count, and the parser that follows
            // cannot report a fraction: it is one WASM call that returns when it is done.
            // Both are announced, so a 277 MB deck does not look like a hang.
            let announcedParse = false
            const announceParse = (): void => {
              if (announcedParse) return
              announcedParse = true
              report(openProgress(filePath, 'parse'))
            }
            const loaded = await loadReactPptxDeck(native.deckId, native.slideSize, platform(), async () => {
              const raw = await readRawDeck(native.deckId, (progress) => {
                if (token !== openTokens.current[tabId]) return
                const received = (progress.received / (1024 * 1024)).toFixed(1)
                const total = progress.total > 0 ? (progress.total / (1024 * 1024)).toFixed(1) : null
                update(tabId, {
                  progressMessage: zh.preview.stageReading(
                    total ? received + ' / ' + total + ' MB' : received + ' MB'
                  ),
                  progressRatio: progress.total > 0 ? Math.min(1, progress.received / progress.total) : null
                })
              })
              if (raw) {
                announceParse()
                // The parser runs synchronously inside one call, so the only honest thing
                // to say is that it is working and how big the deck is.
                update(tabId, {
                  progressMessage: zh.preview.stageParsingLarge,
                  progressRatio: null
                })
              }
              return raw
            })
            if (token !== openTokens.current[tabId]) return
            // No fallback engine any more: a deck that cannot be parsed has to say so,
            // with something the user can act on. A blank stage reads as a bug.
            if (!loaded.deck) {
              update(tabId, {
                status: 'error',
                error: { message: loaded.error ?? '该演示文稿无法打开' }
              })
              return
            }
            update(tabId, {
              engineMode: 'native-pptx',
              deckId: native.deckId,
              pptxParsed: loaded.deck.presentation,
              pptxTiming: loaded.deck.timing,
              pptxHighlights: loaded.highlights ?? null,
              pageCount: loaded.deck.slideCount,
              pageSizes: [{ width: loaded.deck.size.width, height: loaded.deck.size.height }],
              hasComplexObjects: false,
              status: 'ready',
              progressRatio: 1,
              convertMs: 0
            })
            const ink = await platform().loadInk(native.deckId)
            inkBaseline.current.set(tabId, ink)
          update(tabId, { ink })
            document.title = zh.windowTitle(existing?.title ?? '')
            noteOpened(filePath)
            return
          }
        }

        // What is left after the native paths decline: a PDF, or a format this build
        // cannot open. The command answers with a message naming the way forward, so the
        // failure is shown as it arrives rather than prompting for an engine to download.
        const result = await platform().open(filePath)
        if (token !== openTokens.current[tabId]) return
        if (!result.ok) {
          update(tabId, { status: 'error', error: { message: result.error.message, detail: result.error.detail } })
          return
        }
        const info = result.info
        await mountPdf(tabId, info.deckId, platform().deckUrl(info.deckId), token, {
          engineMode: 'pdf',
          convertMs: info.convertMs,
          cached: info.cached
        })
        const ink = await platform().loadInk(info.deckId)
        inkBaseline.current.set(tabId, ink)
        update(tabId, { ink })
        document.title = zh.windowTitle(existing?.title ?? '')
        noteOpened(filePath)
      } catch (err) {
        // Log what failed: the message alone names no line, and a failed open is exactly the
        // case where the log is all a bug report has.
        console.error('open failed', err)
        update(tabId, { status: 'error', error: { message: '无法打开该文件', detail: String(err) } })
      } finally {
        unsubscribe()
        openProgressChannel.unsubscribe()
      }
    },
    [mountPdf, releaseTab, update]
  )

  /**
   * Undo this session's annotations: restore the baseline and write that to disk.
   *
   * Writing the restored set rather than merely dropping the in-memory copy is what makes
   * "discard" mean the same thing as it does at the end of a show: the file on disk is the
   * one that decides what the next open shows.
   */
  const discardInk = useCallback(async (tabId: string): Promise<void> => {
    const target = useAppStore.getState().tabs.find((t) => t.tabId === tabId)
    if (!target) return
    const baseline = inkBaseline.current.get(tabId) ?? []
    update(tabId, { ink: baseline, inkDirty: false })
    if (target.deckId) {
      await platform()
        .saveInk(target.deckId, baseline)
        .catch(() => {
          // Nothing more can be done here, and the close must not hang on it.
        })
    }
  }, [update])

  const askPending = useCallback(
    (title: string, detail?: string): Promise<'save' | 'discard' | 'cancel'> =>
      new Promise((resolve) => setPendingPrompt({ title, detail, resolve })),
    []
  )

  /**
   * Drain every unsaved domain in order, stopping at the first cancel or failed save.
   * Settings are one item; each dirty tab is one item. This is shared by tab close,
   * app exit and the controlled minimize path.
   */
  const drainPendingChanges = useCallback(
    async (reason: 'close-tab' | 'app-exit' | 'minimize', targetId?: string): Promise<boolean> => {
      if (queueRunning.current) return false
      queueRunning.current = true
      try {
        // Closing one tab is about that tab: an unsaved settings draft is not the tab's
        // loss to answer for, and prompting for it here blocks closing an untouched
        // neighbour. The draft is asked about where it is actually at risk — app exit
        // and the minimize-then-close path — not on every individual close.
        const asksAboutSettings = reason !== 'close-tab' || targetId === useAppStore.getState().tabs.find((t) => t.kind === 'settings')?.tabId
        if (asksAboutSettings && settingsDraftIsDirty()) {
          const decision = await askPending('是否保存未保存的设置项？', '有设置修改尚未写入磁盘。')
          if (decision === 'cancel') return false
          if (decision === 'save') {
            try {
              const { saveSettingsDraft } = await import('../lib/settings-draft')
              await saveSettingsDraft()
            } catch {
              return false
            }
          } else {
            discardSettingsDraft()
          }
        }

        const tabs = useAppStore.getState().tabs
        const targets =
          reason === 'close-tab'
            ? tabs.filter((t) => t.tabId === targetId)
            : tabs.filter((t) => t.inkDirty)
        for (const target of targets) {
          if (!target.inkDirty) continue
          const ask = inkOnExit === 'ask'
          let decision: 'save' | 'discard' | 'cancel'
          if (ask) {
            decision = await askPending('是否保留“' + target.title + '”中的未保存项？', '批注笔迹尚未写入磁盘。')
          } else {
            decision = inkOnExit === 'keep' ? 'save' : 'discard'
          }
          if (decision === 'cancel') return false
          if (decision === 'discard') {
            await discardInk(target.tabId)
          } else {
            try {
              if (target.deckId) await platform().saveInk(target.deckId, target.ink)
              update(target.tabId, { inkDirty: false })
            } catch {
              return false
            }
          }
        }
        return true
      } finally {
        queueRunning.current = false
      }
    },
    [askPending, discardInk, inkOnExit, update]
  )

  /**
   * Close a tab, first asking about annotations that exist only in memory.
   *
   * The prompt is skipped in two cases, and both matter: a tab that was never drawn on
   * has nothing to lose, and a user who chose 'keep' or 'discard' in settings has already
   * answered the question once and does not want it again on every close.
   */
  const closeTab = useCallback(
    async (tabId: string): Promise<void> => {
      const target = useAppStore.getState().tabs.find((t) => t.tabId === tabId)
      if (!target) return

      if (!inkBaseline.current.has(tabId)) inkBaseline.current.set(tabId, target.ink)
      const proceed = await drainPendingChanges('close-tab', tabId)
      if (!proceed) return

      // Drop the tab from the store first so the neighbour becomes active on this frame.
      // Awaiting the release used to hold the switch until the deck/PDF was torn down,
      // which is what made closing a tab feel like a hitch.
      useAppStore.getState().closeTab(tabId)
      inkBaseline.current.delete(tabId)
      void releaseTarget(target)
    },
    [releaseTarget, drainPendingChanges]
  )

  const pick = useCallback(async (category?: HomeCategory): Promise<void> => {
    // The home page's format cards each narrow the dialog to their own kind of file.
    const path = category
      ? await platform().pickFileOfCategory(category)
      : await platform().pickFile()
    if (path) await openFile(path)
  }, [openFile])

  // The X button in hide-to-tray mode is the "minimize" flow. The native shell waits for
  // this handler before hiding, so an unsaved prompt is shown in the still-visible window
  // instead of being discovered only after reopening the tray window. The minus minimize
  // button never enters this path and keeps its tabs.
  useEffect(() => {
    return platform().onTrayHideRequest(() => {
      if (minimizeHandled.current) return
      minimizeHandled.current = true
      void (async () => {
        try {
          if (!closeTabsOnMinimize) {
            await platform().hideToTray().catch(() => undefined)
            return
          }
          const dirty = useAppStore.getState().tabs.some((t) => t.inkDirty) || settingsDraftIsDirty()
          if (dirty) {
            const proceed = await drainPendingChanges('minimize')
            if (!proceed) return
          }
          for (const t of useAppStore.getState().tabs) {
            if (t.kind === 'home') continue
            await releaseTab(t.tabId)
            useAppStore.getState().closeTab(t.tabId)
          }
          await platform().hideToTray().catch(() => undefined)
        } finally {
          minimizeHandled.current = false
        }
      })()
    })
  }, [closeTabsOnMinimize, drainPendingChanges, releaseTab])

  /**
   * The shell is about to exit, and annotations may still be only in memory.
   *
   * Every dirty tab is offered the same choice the close button gives, one at a time; the
   * exit is held until the last answer arrives, and abandoned entirely if any of them is
   * cancelled. Annotations belong to a file rather than to the window, so one unanswered
   * tab is enough reason not to quit.
   */
  useEffect(() => {
    return platform().onCloseRequest(() => {
      void (async () => {
        const proceed = await drainPendingChanges('app-exit')
        if (!proceed) return
        await platform().exitApp()
      })()
    })
  }, [drainPendingChanges])

  // Tauri takes over the platform drop handler, so the DOM drop event never fires and
  // a dropped File carries no path. The real path arrives through onFileDrop instead.
  useEffect(() => {
    return platform().onFileDrop((path) => {
      void openFile(path)
    })
  }, [openFile])

  const startShow = useCallback(
    async (fromStart = false): Promise<void> => {
      if (!tab || tab.status !== 'ready') return
      const page = fromStart ? 0 : tab.currentPage
      useAppStore.getState().setPage(tab.tabId, page)
      await platform().enterPlayback(tab.deckId, page)
    },
    [tab]
  )

  // Startup: one round trip, then the tab bar and the deck.
  useEffect(() => {
    let cancelled = false
    void (async () => {
      const boot = await platform().bootstrap()
      if (cancelled) return
      setHome(boot.settings.home)
      setThemeColor(boot.settings.themeColor)
      setBindings(boot.settings.bindings)
      setStartMode(boot.settings.showStartMode)
      setShowExternal(boot.settings.showOpenExternal)
      setFullscreen(boot.fullscreen)
      setRecent(boot.settings.recentFiles)
      // Say where a portable build keeps its files, the first time it creates them.
      //
      // The data folder travels with the executable, so a teacher who copies the program to
      // a USB stick has to know the folder goes with it. The settings sheet shows this too,
      // but only to someone who opens it; the point of the notice is not needing to.
      //
      // Nothing is ever copied in from an install build: the two profiles are separate, so
      // the message only ever states where this program's own data lives.
      if (boot.dataRoot?.mode === 'portable' && boot.dataRoot.created) {
        showNotice('便携版：数据保存在程序所在目录。移动程序时请一并移动该目录：' + boot.dataRoot.path)
      }
      if (boot.dataRoot?.error) showNotice(boot.dataRoot.error)
      // Asked in the background, and only when the preference is on. The answer is kept
      // by the host, so the settings sheet shows the result without another request; a
      // failure is silent here and reported where the user asked for it.
      if (boot.settings.updateAutoCheck) {
        void platform()
          .checkForUpdates()
          .catch(() => undefined)
      }
      setInkOnExit(boot.settings.inkOnExit)
      setCloseTabsOnMinimize(boot.settings.closeTabsOnMinimize ?? true)
      if (boot.pendingOpenPath) {
        await openFile(boot.pendingOpenPath)
      } else if (useAppStore.getState().tabs.length === 0) {
        // Nothing to show: the home page is the answer to "what now", so the window is
        // never an empty shell on launch.
        useAppStore.getState().openHomeTab()
      }
    })()
    // The window can leave fullscreen without the UI asking: F11, the system menu, a
    // projector being unplugged. Following the host keeps the toggle honest.
    const offWindowState = platform().onWindowState((state) => setFullscreen(state.fullscreen))
    const off = platform().onExternalOpen((path) => {
      void openFile(path)
    })
    preloadPdfjs()
    return () => {
      cancelled = true
      off()
      offWindowState()
    }
    // openFile is stable; re-running this would re-open the launch file.
  }, [openFile])

  // Keyboard: F5 starts the show, Ctrl+T opens, Ctrl+W closes, Ctrl+Tab cycles.
  useEffect(() => {
    if (!active) return
    const onKey = (event: KeyboardEvent): void => {
      // A close-queue prompt owns the keyboard; global shortcuts must not start a show,
      // switch or close a tab behind the modal.
      if (pendingPrompt !== null || inkPrompt !== null) return
      const target = event.target as HTMLElement | null
      const typing = target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')

      if (event.key === 'F5') {
        event.preventDefault()
        void startShow(!event.shiftKey)
        return
      }
      if (event.ctrlKey && event.key.toLowerCase() === 't') {
        // Ctrl+T means "new tab", not "open a file": the new tab is the page that offers
        // every way of opening one.
        event.preventDefault()
        useAppStore.getState().openHomeTab()
        return
      }
      if (event.ctrlKey && event.key.toLowerCase() === 'w') {
        event.preventDefault()
        const active = useAppStore.getState().activeTabId
        if (active) void closeTab(active)
        return
      }
      if (event.ctrlKey && event.key === 'Tab') {
        event.preventDefault()
        useAppStore.getState().cycleTab(event.shiftKey ? -1 : 1)
        return
      }
      if (typing) return

      const state = useAppStore.getState()
      const current = state.tabs.find((t) => t.tabId === state.activeTabId)
      if (!current || current.pageCount === 0) return
      if (event.key === 'ArrowRight' || event.key === 'ArrowDown' || event.key === 'PageDown') {
        event.preventDefault()
        state.setPage(current.tabId, current.currentPage + 1)
      } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp' || event.key === 'PageUp') {
        event.preventDefault()
        state.setPage(current.tabId, current.currentPage - 1)
      } else if (event.key === 'Home') {
        event.preventDefault()
        state.setPage(current.tabId, 0)
      } else if (event.key === 'End') {
        event.preventDefault()
        state.setPage(current.tabId, current.pageCount - 1)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [active, startShow, closeTab, pendingPrompt, inkPrompt])

  /** The home tab holds no document, so every document-shaped control is about nothing. */
  const isHome = tab?.kind === 'home'
  const isUtility = tab?.kind === 'settings' || tab?.kind === 'about'

  // The window title names the open document. Opening a file sets it, but nothing put it
  // back when the document went away, so the title bar kept naming a deck that had been
  // closed while the home page was on screen.
  useEffect(() => {
    document.title = isHome ? zh.appName : zh.windowTitle(tab?.title ?? '')
  }, [isHome, tab?.title])

  const pageCount = tab?.pageCount ?? 0
  const pageIndex = tab?.currentPage ?? 0

  /**
   * The placements this page was left in, keyed by shape.
   *
   * They are saved beside the ink, so the preview reads the same file the show does and
   * shows what the presenter arranged rather than the deck as authored.
   */
  // Escape closes the preview menu, like every other menu in the app. Without it the menu
  // could only be dismissed by clicking its backdrop, which a keyboard user cannot do.
  useEffect(() => {
    if (!previewMenu) return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      setPreviewMenu(null)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [previewMenu])

  const keptTransforms = useMemo(() => {
    const saved = tab?.ink.find((page) => page.pageIndex === pageIndex)?.transforms ?? []
    const out: Record<string, ElementTransform> = {}
    const visibility = decorationVisibility(tab)
    for (const entry of saved) {
      out[entry.nodeId] = {
        x: visibility.move ? entry.x : 0,
        y: visibility.move ? entry.y : 0,
        scaleX: visibility.scale ? entry.scaleX : 1,
        scaleY: visibility.scale ? entry.scaleY : 1,
        rotationDeg: visibility.scale ? entry.rotationDeg : 0
      }
    }
    return out
  }, [tab?.ink, tab?.decorations, pageIndex])

  /**
   * Save the page on screen.
   *
   * The preview has no element editing of its own, so it captures the stage as it stands:
   * the fitted page and the ink drawn over it. The page is read from the tab rather than
   * from this render's copy, because the menu can stay open across a page turn.
   */
  const shareCurrentPage = useCallback(async (format: 'png' | 'html'): Promise<void> => {
    const root = stageEl
    const item = useAppStore.getState().tabs.find((t) => t.tabId === activeTabId)
    if (!root || !item || item.status !== 'ready' || sharing) return
    const page = item.currentPage
    const total = item.pageCount
    setPreviewMenu(null)
    setSharing(true)
    try {
      const snapshot = await captureSlideSnapshot({
        root,
        inkLayer: root.querySelector<HTMLCanvasElement>('canvas.preview-ink'),
        state: {
          tab: item.title,
          deck: item.title,
          page,
          pageCount: total,
          step: 0,
          triggerProgress: {},
          transform: keptTransforms,
          // Sharing always includes the annotations the presenter drew; the display switch
          // only controls what is painted on screen.
          strokes: item.ink.find((entry) => entry.pageIndex === page)?.strokes ?? []
        }
      })
      const result = await platform().saveSlideSnapshot({
        pngBase64: snapshot.pngBase64,
        format,
        title: item.title,
        pageIndex: page,
        pageCount: total
      })
      // Cancelling is not a failure: nothing was written, so nothing is claimed.
      if (!result.saved) return
      // A capture warning is about the capture, not the save, and must not replace the
      // message that says the file is on disk.
      const saved = format === 'html' ? '本页已保存为 HTML' : '本页已保存为图片' + (result.path ? '：' + result.path : '')
      showNotice(saved, 3000)
    } catch (error) {
      showNotice(error instanceof Error ? error.message : String(error))
    } finally {
      setSharing(false)
    }
  }, [stageEl, activeTabId, sharing, keptTransforms])
  const isNative = tab?.engineMode === 'native-pptx'
  /**
   * A Word document rendered natively.
   *
   * It shares the native engine mode with a deck because it goes through the same
   * container and the same part scheme, but it has no slides and no slide stage, so
   * every branch that assumes a deck has to know the difference.
   */
  const isDocx = isNative && categoryOf(tab?.filePath ?? '') === 'docx'
  /** A spreadsheet drawn natively: no slides either, and no page stage. */
  const isSheet = isNative && categoryOf(tab?.filePath ?? '') === 'xls'

  // ------------------------------------------------------------------ stage gestures
  /**
   * The shape of the page being shown.
   *
   * Read per page rather than once for the document: a PDF or a deck that mixes page sizes
   * has to be fitted to the shape it actually has, not to page one's.
   */
  const sizeForPage = tab?.pageSizes?.[pageIndex] ?? tab?.pageSizes?.[0]
  const stageRatio =
    sizeForPage && sizeForPage.width > 0 && sizeForPage.height > 0
      ? sizeForPage.width / sizeForPage.height
      : 16 / 9
  // A spreadsheet scrolls and zooms itself, so the stage must leave its pointers alone.
  const gesturesOn = Boolean(tab && tab.status === 'ready' && !isSheet)
  // Written during render on purpose: the listeners below are attached once, and each
  // one needs the values from the frame that actually painted.
  stageLive.current = { view: stage, ratio: stageRatio, enabled: gesturesOn }

  /**
   * Commit a view, and record it as the one the next gesture starts from.
   *
   * The pointer handlers can run several times between two renders, so the closure's
   * copy of the view is not a safe starting point — a second finger landing right after a
   * pinch would otherwise snap the page back to the pan of the frame before it.
   */
  const applyStage = useCallback((next: StageView): void => {
    stageLive.current.view = next
    setStage(next)
  }, [])

  /** Zoom about a point of the window, given in screen coordinates. */
  const zoomAt = useCallback((nextZoom: number, clientX: number, clientY: number): void => {
    const element = stageEl
    if (!element) return
    const rect = element.getBoundingClientRect()
    // Offsets from the centre: the stylesheet scales and translates from there.
    const offsetX = clientX - (rect.left + rect.width / 2)
    const offsetY = clientY - (rect.top + rect.height / 2)
    const box = { width: element.clientWidth, height: element.clientHeight }
    const fit = fitPageBox(box, stageLive.current.ratio)
    applyStage(zoomAboutPoint(stageLive.current.view, box, fit, nextZoom, offsetX, offsetY))
  }, [stageEl, applyStage])

  /**
   * The wheel: a mouse wheel zooms the page, and a trackpad pinch arrives as ctrl+wheel.
   *
   * Bound here rather than through onWheel because React attaches wheel listeners as
   * passive, and a passive listener cannot stop the window from scrolling as well.
   */
  useEffect(() => {
    const element = stageEl
    if (!element) return
    const onWheel = (event: WheelEvent): void => {
      const live = stageLive.current
      if (!live.enabled) return
      event.preventDefault()
      // A wheel tick is 100 pixels in pixel mode and 3 lines in line mode; normalising it is
      // what keeps one notch moving a page by the same amount on every device.
      const delta = event.deltaMode === 1 ? event.deltaY * 16 : event.deltaY
      // A gentler curve than the old 0.0015/0.01: the steeper one moved the page several
      // steps per tick, which read as the preview jumping rather than zooming. A trackpad
      // pinch still gets a longer reach, but not ten times the wheel's.
      const factor = Math.exp(-delta * (event.ctrlKey ? 0.003 : 0.0009))
      zoomAt(live.view.zoom * factor, event.clientX, event.clientY)
    }
    element.addEventListener('wheel', onWheel, { passive: false })
    return () => element.removeEventListener('wheel', onWheel)
  }, [zoomAt, stageEl])

  // A resize, a page turn or a late page-size measurement can leave the pan outside the
  // new bounds; clamp rather than let the page drift off-centre.
  useLayoutEffect(() => {
    const element = stageEl
    if (!element) return
    const clampNow = (): void => {
      const box = { width: element.clientWidth, height: element.clientHeight }
      const fit = fitPageBox(box, stageLive.current.ratio)
      const view = stageLive.current.view
      const pan = clampStagePan(view.pan, stagePanLimit(box, fit, view.zoom))
      // Only when it actually moved: a clamp on every resize would otherwise re-render
      // for nothing and feed itself.
      if (pan.x === view.pan.x && pan.y === view.pan.y) return
      applyStage({ zoom: view.zoom, pan })
    }
    clampNow()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(clampNow)
    observer.observe(element)
    return () => observer.disconnect()
  }, [stageEl, pageIndex, stageRatio, tab?.tabId, applyStage])

  // A different file starts at fit: keeping the previous document's zoom would open the
  // next one smaller or larger than the stage for no reason the reader asked for.
  useEffect(() => {
    applyStage({ zoom: 1, pan: { x: 0, y: 0 } })
  }, [tab?.tabId, applyStage])

  const onStagePointerDown = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (!gesturesOn) return
    // A control inside the stage keeps its own gesture.
    if (
      event.target instanceof Element &&
      event.target.closest('button, input, a, [role="link"], video, audio')
    ) {
      return
    }
    if (event.pointerType === 'mouse' && event.button !== 0) return
    if (event.isPrimary) {
      // A primary contact is proof that nothing else is down. Anything left in the map was
      // a pointer the stage never saw lift — released outside it, or taken by the system —
      // and a stale entry would make the next single press look like a pinch.
      pointers.current.clear()
      captured.current.clear()
      gesture.current = null
    }
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY })

    if (pointers.current.size >= 2) {
      // A pinch is never a click, so both fingers are captured at once: they may drift
      // outside the stage and the gesture still has to keep tracking them.
      for (const id of pointers.current.keys()) {
        event.currentTarget.setPointerCapture(id)
        captured.current.add(id)
      }
      const [first, second] = [...pointers.current.values()]
      const rect = event.currentTarget.getBoundingClientRect()
      gesture.current = {
        kind: 'pinch',
        startDistance: Math.max(1, Math.hypot(first.x - second.x, first.y - second.y)),
        startMidX: (first.x + second.x) / 2 - (rect.left + rect.width / 2),
        startMidY: (first.y + second.y) / 2 - (rect.top + rect.height / 2),
        startZoom: stage.zoom,
        startPanX: stage.pan.x,
        startPanY: stage.pan.y
      }
      return
    }
    // Dragging needs somewhere to go. Asking the pan limit — rather than "is the zoom
    // above 1" — covers both a zoomed page and a page that already overflows its stage,
    // and still refuses to start a gesture that would swallow the click that selects text
    // or the double click that starts the show.
    const box = { width: event.currentTarget.clientWidth, height: event.currentTarget.clientHeight }
    const fit = fitPageBox(box, stageLive.current.ratio)
    const limit = stagePanLimit(box, fit, stage.zoom)
    if (limit.x <= 0 && limit.y <= 0) return
    gesture.current = {
      kind: 'pan',
      id: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      baseX: stage.pan.x,
      baseY: stage.pan.y
    }
  }

  const onStagePointerMove = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const active = pointers.current.get(event.pointerId)
    if (!active) return
    active.x = event.clientX
    active.y = event.clientY
    const current = gesture.current
    if (!current) return

    const box = { width: event.currentTarget.clientWidth, height: event.currentTarget.clientHeight }
    const fit = fitPageBox(box, stageLive.current.ratio)

    if (current.kind === 'pinch') {
      if (pointers.current.size < 2) return
      const [first, second] = [...pointers.current.values()]
      const rect = event.currentTarget.getBoundingClientRect()
      const distance = Math.max(1, Math.hypot(first.x - second.x, first.y - second.y))
      const midX = (first.x + second.x) / 2 - (rect.left + rect.width / 2)
      const midY = (first.y + second.y) / 2 - (rect.top + rect.height / 2)
      const zoom = clampStageZoom(current.startZoom * (distance / current.startDistance))
      // The page point that began under the fingers stays under them: the scale is the
      // ratio of the two distances, and the pan follows the midpoint wherever it moved.
      const worldX = (current.startMidX - current.startPanX) / current.startZoom
      const worldY = (current.startMidY - current.startPanY) / current.startZoom
      applyStage({
        zoom,
        pan: clampStagePan(
          { x: midX - worldX * zoom, y: midY - worldY * zoom },
          stagePanLimit(box, fit, zoom)
        )
      })
      return
    }

    if (current.id !== event.pointerId) return
    // A press that has not travelled is still a click. Capture only once the drag is real,
    // or the click and the double click would be retargeted at the stage.
    const travelled = Math.hypot(event.clientX - current.startX, event.clientY - current.startY)
    if (travelled > 3 && !captured.current.has(event.pointerId)) {
      event.currentTarget.setPointerCapture(event.pointerId)
      captured.current.add(event.pointerId)
    }
    const zoom = stageLive.current.view.zoom
    applyStage({
      zoom,
      pan: clampStagePan(
        {
          x: current.baseX + (event.clientX - current.startX),
          y: current.baseY + (event.clientY - current.startY)
        },
        stagePanLimit(box, fit, zoom)
      )
    })
  }

  const onStagePointerEnd = (event: ReactPointerEvent<HTMLDivElement>): void => {
    pointers.current.delete(event.pointerId)
    const element = event.currentTarget
    if (captured.current.delete(event.pointerId) && element.hasPointerCapture(event.pointerId)) {
      element.releasePointerCapture(event.pointerId)
    }
    const current = gesture.current
    if (current?.kind === 'pinch' && pointers.current.size === 1) {
      // One finger is still down, so it carries on as a drag from where it is now rather
      // than snapping the page back. The pan comes from the committed view: the pinch may
      // have set it a moment ago, before this render.
      const [id, point] = [...pointers.current.entries()][0]
      const view = stageLive.current.view
      gesture.current =
        view.zoom > 1
          ? { kind: 'pan', id, startX: point.x, startY: point.y, baseX: view.pan.x, baseY: view.pan.y }
          : null
      return
    }
    if (pointers.current.size === 0) gesture.current = null
  }

  /** A pointer the system took away (a palm, a cancelled touch): forget it entirely. */
  const onStagePointerLost = (event: ReactPointerEvent<HTMLDivElement>): void => {
    pointers.current.delete(event.pointerId)
    captured.current.delete(event.pointerId)
    if (pointers.current.size === 0) gesture.current = null
  }
  /**
   * The slide model for the page the stage is showing.
   *
   * react-pptx parses the whole archive when the deck opens, so there is no per-slide
   * parse to wait for: the model is just the page index plus the deck's timing.
   */
  const currentSlide: SlideModel | null =
    isNative && !isDocx && tab?.pptxParsed
      ? {
          index: pageIndex,
          size: tab.pageSizes[pageIndex] ?? tab.pageSizes[0] ?? { width: 1280, height: 720 },
          elements: [],
          steps: tab.pptxTiming?.[pageIndex]?.steps ?? [],
          triggers: tab.pptxTiming?.[pageIndex]?.triggers ?? {},
          hasComplexObjects: false
        }
      : null

  /**
   * A document whose category is bound to single-column opens straight into the reading
   * workspace. A deck is presented and a document is read; making the reader press a button
   * meant for slides to reach their own text was the whole complaint.
   */
  const boundCategory = tab && tab.kind === 'document' ? categoryOf(tab.filePath) : null
  const binding = boundCategory && bindings ? bindings[boundCategory] : null
  const singleColumn =
    Boolean(
      tab &&
        tab.status === 'ready' &&
        (tab.viewMode ?? binding?.viewMode) === 'single-column'
    )


  return (
    <div className="preview" data-testid="preview-page" data-fullscreen={fullscreen ? 'true' : undefined}>
      <TabBar
        tabs={tabs}
        activeTabId={activeTabId}
        onActivate={(id) => useAppStore.getState().setActiveTab(id)}
        onClose={(id) => void closeTab(id)}
        onNewTab={() => useAppStore.getState().openHomeTab()}
        onPick={() => void pick()}
        onSettings={() => useAppStore.getState().openUtilityTab('settings')}
        // A normal window can be dragged from the empty title strip; fullscreen must not
        // let the same drag pull the window out of fullscreen.
        draggable={!fullscreen}
        // Only offered for a document that has a reading mode at all: a slide deck has no
        // column layout, and the home tab has no document.
        viewMode={
          tab && tab.kind === 'document'
            ? tab.viewMode ?? binding?.viewMode ?? 'slide'
            : undefined
        }
        onViewMode={
          tab && tab.kind === 'document' && binding
            ? (mode) => {
                // Reading layout belongs to this tab. Writing the category default here
                // made every other deck of the same kind switch to the reading column too.
                useAppStore.getState().setViewMode(tab.tabId, mode)
              }
            : undefined
        }
      />

      {tab?.kind === 'settings' ? null : tab?.kind === 'about' ? (
        <AboutModal open embedded onClose={() => void closeTab(tab.tabId)} />
      ) : tab?.kind === 'home' ? (
        <div className="preview-body" data-testid="preview-body">
          <HomeView
            title={home?.title}
            subtitle={home?.subtitle}
            idleImagePath={home?.idleImagePath}
            dragImagePath={home?.dragImagePath}
            dragBadgeImagePath={home?.dragBadgeImagePath}
            customHtmlPath={home?.mode === 'custom-html' ? home?.customHtmlPath : ''}
            accentColor={themeColor}
            onOpenSettings={() => useAppStore.getState().openUtilityTab('settings')}
            onOpenAbout={() => useAppStore.getState().openUtilityTab('about')}
            onPick={(category) => void pick(category)}
            recent={recent}
            onOpenRecent={(path) => void openFile(path)}
            onRemoveRecent={(path) => {
              const next = recent.filter((item) => item !== path)
              setRecent(next)
              void platform().setSettings({ recentFiles: next })
            }}
            onClearRecent={() => {
              setRecent([])
              void platform().setSettings({ recentFiles: [] })
            }}
          />
        </div>
      ) : singleColumn && tab && binding ? (
        // The reading workspace replaces the whole body: no rail, no stage, no footer. The
        // tab bar stays, which is the difference between this and playback.
        <InlineReader
          tab={tab}
          binding={{ ...binding, viewMode: tab.viewMode ?? binding.viewMode }}
          onToggleFullscreen={() => {
            const next = !fullscreen
            void platform()
              .setFullscreen(next)
              .then((actual) => setFullscreen(actual))
              // The host also announces it; both agree because the host reports what
              // actually took, and the announcement keeps other surfaces in step.
              .catch(() => {
                // The shell refused; leave the flag alone rather than lying about it.
              })
          }}
        />
      ) : (
      <div className="preview-body" data-testid="preview-body">
        <ThumbRail
          tab={tab}
          queue={queue}
          onSelect={(page) => tab && useAppStore.getState().setPage(tab.tabId, page)}
        />

        <div
          className="stage-wrap"
          data-testid="stage-wrap"
          data-zoomed={stageZoom > 1 ? 'true' : 'false'}
          data-gesture={gesturesOn ? 'on' : 'off'}
          ref={setStageEl}
          style={{
            // A sheet scrolls itself; scaling it here would fight its own scrollbars.
            ['--stage-zoom' as string]: String(isSheet ? 1 : stageZoom),
            ['--stage-pan-x' as string]: stagePan.x + 'px',
            ['--stage-pan-y' as string]: stagePan.y + 'px',
            // The page's shape, for the CSS fit of formats that size themselves with it.
            ['--stage-ratio' as string]: String(stageRatio)
          }}
          // Capture, not bubble: the slide renders its own DOM, and a pointer listener on
          // any shape inside it would otherwise be able to swallow the gesture before it
          // reached the stage.
          // The stage's own right-click menu. There is no element editing in the preview,
          // so it offers navigation, sharing and the window only.
          onContextMenu={(event) => {
            if (!tab || tab.status !== 'ready') return
            event.preventDefault()
            setPreviewMenu({ x: event.clientX, y: event.clientY })
          }}
          onPointerDownCapture={onStagePointerDown}
          onPointerMoveCapture={onStagePointerMove}
          onPointerUpCapture={onStagePointerEnd}
          onPointerCancelCapture={onStagePointerEnd}
          // The system can take a pointer away without a pointerup: a palm on a touch
          // screen, a pen leaving range. Without this the map keeps a finger that is gone
          // and the next pinch starts from the wrong distance.
          onLostPointerCapture={onStagePointerLost}
        >
          {tab && tab.status === 'ready' ? (
            isNative && isDocx ? (
              // A Word document has no slides: the stage draws the page the pager is
              // on, fitted to the window, exactly as the reading column draws it.
              <DocxView
                deckId={tab.deckId}
                pageIndex={pageIndex}
                fit
                onDoubleClick={() => void startShow()}
              />
            ) : isSheet ? (
              // A spreadsheet is drawn as a grid, with the page index selecting the
              // sheet tab rather than a page within it.
              <SheetView
                deckId={tab.deckId}
                path={tab.filePath}
                api={platform()}
                pageIndex={pageIndex}
                onSelectSheet={(index) => useAppStore.getState().setPage(tab.tabId, index)}
                fit
                strokes={
                  tab.decorations?.ink === false
                    ? []
                    : tab.ink.find((page) => page.pageIndex === pageIndex)?.strokes ?? []
                }
                drawing={false}
                tool="pen"
                color="#ef4444"
                widthPx={2}
                onCommitStroke={() => undefined}
                onDoubleClick={() => void startShow()}
              />
            ) : isNative && currentSlide ? (
              // Annotations are part of what the page shows, so the preview draws them the
              // same way the show does. They used to be passed only to a spreadsheet, so a
              // deck's ink was visible during the show and gone the moment you came back.
              <div className="preview-page-frame">
                <PptxSlideView
                  slide={currentSlide}
                  step={0}
                  showAll
                  fit
                  presentation={tab.pptxParsed ?? undefined}
                  timing={tab.pptxTiming ?? undefined}
                  highlights={tab?.pptxHighlights ?? undefined}
                  // The placements a show was told to keep. Without them the preview showed
                  // the deck as authored while a show opened it rearranged, so the same page
                  // looked different in the two places.
                  elementTransforms={keptTransforms}
                  onDoubleClick={() => void startShow()}
                />
                {/* Ink is stored as a fraction of the page, so the overlay only has to be
                    the same shape as the page; its own canvas size is what the fractions
                    are measured against. Drawing it here is what makes a deck's
                    annotations survive leaving the show. */}
                <PreviewInk
                  ratio={stageRatio}
                  strokes={
                    tab.decorations?.ink === false
                      ? []
                      : tab.ink.find((page) => page.pageIndex === pageIndex)?.strokes ?? []
                  }
                />
              </div>
            ) : tab.pdfDoc ? (
              <SlideStage
                doc={tab.pdfDoc}
                pageIndex={pageIndex}
                // The shape of the page actually being shown: a PDF that mixes portrait
                // and landscape pages must not be fitted to page one for all of them.
                ratio={stageRatio}
                onDoubleClick={() => void startShow()}
              />
            ) : null
          ) : (
            <div className="stage" data-testid="stage-empty">
              <div className="stage-empty">
                <Folder size={28} style={{ color: 'var(--text-faint)' }} />
                <h2>{zh.open.title}</h2>
                <p>{zh.open.dropHint}</p>
                <button type="button" className="btn btn-primary" onClick={() => void pick()} data-testid="pick-file">
                  {zh.open.chooseFile}
                </button>
                <div className="recent-list">
                  {recent.length === 0 ? (
                    <p style={{ color: 'var(--text-faint)' }}>{zh.open.noRecent}</p>
                  ) : (
                    recent.map((path) => (
                      <button
                        key={path}
                        type="button"
                        className="recent-item"
                        onClick={() => void openFile(path)}
                        title={path}
                      >
                        <span>{path.split(/[\\/]/).pop()}</span>
                      </button>
                    ))
                  )}
                </div>
              </div>
            </div>
          )}

          {tab && tab.status === 'loading' ? (
            <div className="progress-overlay" data-testid="progress-overlay">
              <div className="progress-track" role="progressbar" aria-label={tab.progressMessage || zh.preview.converting}
                aria-valuenow={tab.progressRatio === null ? undefined : Math.round(tab.progressRatio * 100)}>
                <div className="progress-fill" data-indeterminate={tab.progressRatio === null}
                  style={tab.progressRatio === null ? undefined : { width: Math.round(tab.progressRatio * 100) + '%' }} />
              </div>
              <span className="progress-text">{tab.progressMessage || zh.preview.converting}</span>
              {/* Opening a file is a read now, not a conversion, so there is nothing to
                  abort in the shell. The button still dismisses the overlay: a stalled read
                  on a network share would otherwise leave the tab stuck with no way out. */}
              {tab && categoryOf(tab.filePath) === 'docx' && tab.deckId ? (
                // Pagination is the slow part and it is one long pass we cannot split.
                // This lets the reader open on the pages already parsed while the rest
                // finishes, instead of staring at a full-screen progress bar.
                <button
                  type="button"
                  className="btn"
                  data-testid="read-while-parsing"
                  onClick={() =>
                    update(tab.tabId, {
                      status: 'ready',
                      error: null,
                      pageCount: Math.max(1, tab.pageCount),
                      progressRatio: 1
                    })
                  }
                >
                  边查看边解析
                </button>
              ) : null}
              <button
                type="button"
                className="btn"
                data-testid="cancel-convert"
                onClick={() => tab && update(tab.tabId, { status: 'ready', error: null })}
              >
                {zh.common.cancel}
              </button>
            </div>
          ) : null}

          {tab && tab.status === 'error' && tab.error ? (
            <div className="progress-overlay" data-testid="error-overlay">
              <div className="error-card">
                <h2>{zh.error.title}</h2>
                <p>{tab.error.message}</p>
                {tab.error.detail ? <pre>{tab.error.detail}</pre> : null}
                <div className="error-actions">
                  <button type="button" className="btn" onClick={() => void platform().openLog()}>
                    {zh.error.openLog}
                  </button>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => tab && update(tab.tabId, { status: 'ready', error: null })}
                  >
                    {zh.common.close}
                  </button>
                </div>
              </div>
            </div>
          ) : null}

          {/* Only while zoomed: at 100% there is nothing to say and nothing to undo. */}
          {stageZoom !== 1 ? (
            <button
              type="button"
              className="stage-zoom-pill"
              data-testid="stage-zoom"
              title="恢复 100%"
              onClick={() => setStage({ zoom: 1, pan: { x: 0, y: 0 } })}
            >
              {Math.round(stageZoom * 100)}%
            </button>
          ) : null}
        </div>
      </div>
      )}

      {/* The home page has no document behind it, so the document chrome is not drawn:
          a pager reading "1 / 0", a format badge derived from an empty path, and a
          start-show button that would enter playback on an empty deck id are all
          statements about a file that is not there. */}
      {isHome || singleColumn || isUtility ? null : (
      <footer className="bottombar" data-testid="bottombar">
        <div className="bottombar-group">
          <button
            type="button"
            className="icon-btn"
            onClick={() => tab && useAppStore.getState().setPage(tab.tabId, pageIndex - 1)}
            disabled={!tab || pageIndex <= 0}
            aria-label={zh.playback.prev}
            data-testid="preview-prev"
          >
            <ChevronUp size={16} />
          </button>
          <span className="pager" data-testid="preview-pager">
            {zh.preview.page(pageCount === 0 ? 0 : pageIndex + 1, pageCount)}
          </span>
          <button
            type="button"
            className="icon-btn"
            onClick={() => tab && useAppStore.getState().setPage(tab.tabId, pageIndex + 1)}
            disabled={!tab || pageIndex >= pageCount - 1}
            aria-label={zh.playback.next}
            data-testid="preview-next"
          >
            <ChevronDown size={16} />
          </button>
        </div>

        {tab && tab.status === 'ready' ? (
          <div className="bottombar-group">
            {/* The badge names what the file IS, taken from the extension rather than
                from the engine. Deriving it from isNative labelled every native format
                PPTX: a .csv and a .docx were both reported as a deck, which tells the
                reader something false about their own file. */}
            <span className="badge" data-testid="deck-format">
              {formatLabel(tab.filePath, isNative, tab.engineMode)}
            </span>
            {tab.hasComplexObjects ? (
              <span className="badge badge-warn" data-testid="complex-hint" title="含图表或公式，部分内容可能无法显示">
                复杂元素
              </span>
            ) : null}
          </div>
        ) : null}

        <div className="topbar-spacer" />

        <div className="bottombar-group">
          {showExternal ? (
            <button
              type="button"
              className="btn"
              data-testid="open-external"
              disabled={!tab}
              onClick={() => {
                if (!tab) return
                void platform()
                  .openInWps(tab.filePath)
                  .then((result) => {
                    // A launch that did not happen must say so: the old button swallowed
                    // the failure and looked broken.
                    if (!result.launched) showNotice(result.error || '无法启动 WPS')
                  })
                  .catch(() => showNotice('无法启动 WPS'))
              }}
            >
              使用 WPS 打开
            </button>
          ) : null}
          {startMode !== 'start-only' ? (
            <button
              type="button"
              className={
                // here-only means this is the ONLY way to start a show, so it must look
                // like the primary action. It was styled as a secondary button and lost its
                // icon, which read as "disabled" beside a highlighted alternative that was
                // not even on screen.
                startMode === 'here-only' || startMode === 'prefer-here'
                  ? 'btn btn-primary btn-play'
                  : 'btn'
              }
              disabled={!tab || tab.status !== 'ready'}
              onClick={() => void startShow(false)}
              data-testid="start-here"
            >
              {startMode === 'here-only' || startMode === 'prefer-here' ? <Play size={15} /> : null}
              {zh.preview.startFromHere}
            </button>
          ) : null}
          {startMode !== 'here-only' ? (
            <button
              type="button"
              className={
                startMode === 'prefer-start' || startMode === 'start-only'
                  ? 'btn btn-primary btn-play'
                  : 'btn'
              }
              disabled={!tab || tab.status !== 'ready'}
              onClick={() => void startShow(true)}
              data-testid="start-show"
            >
              {startMode !== 'prefer-here' ? <Play size={15} /> : null}
              {zh.preview.startShow}
            </button>
          ) : null}
        </div>
      </footer>
      )}

      {tab?.kind === 'settings' ? (
        <SettingsSheet
          open
          embedded
          onClose={() => void closeTab(tab.tabId)}
          onSaved={(settings) => {
            setRecent(settings.recentFiles)
            setHome(settings.home)
            setThemeColor(settings.themeColor)
            setBindings(settings.bindings)
            setStartMode(settings.showStartMode)
            setShowExternal(settings.showOpenExternal)
            setCloseTabsOnMinimize(settings.closeTabsOnMinimize ?? true)
          }}
        />
      ) : null}

      <SettingsSheet
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        onSaved={() => {
          void (async () => {
            const settings = await platform().getSettings()
            setRecent(settings.recentFiles)
            // The sheet edits the home page's own wording and art, so the page behind it
            // has to see the new values without a reload.
            setHome(settings.home)
            setThemeColor(settings.themeColor)
            setBindings(settings.bindings)
            setStartMode(settings.showStartMode)
            setShowExternal(settings.showOpenExternal)
            setCloseTabsOnMinimize(settings.closeTabsOnMinimize ?? true)
          })()
        }}
      />

      {previewMenu ? (
        <>
          <div
            className="stage-menu-catcher"
            onClick={() => setPreviewMenu(null)}
            onContextMenu={(event) => {
              event.preventDefault()
              setPreviewMenu(null)
            }}
            role="presentation"
          />
          <div
            className="stage-menu"
            data-testid="preview-menu"
            role="menu"
            style={{
              left: Math.min(previewMenu.x, window.innerWidth - 148),
              top: Math.min(previewMenu.y, window.innerHeight - 200)
            }}
          >
            <button
              type="button"
              role="menuitem"
              data-testid="preview-menu-prev"
              disabled={!tab || pageIndex <= 0}
              onClick={() => {
                setPreviewMenu(null)
                if (tab) useAppStore.getState().setPage(tab.tabId, Math.max(0, pageIndex - 1))
              }}
            >
              上一页
            </button>
            <button
              type="button"
              role="menuitem"
              data-testid="preview-menu-next"
              disabled={!tab || pageIndex >= pageCount - 1}
              onClick={() => {
                setPreviewMenu(null)
                if (tab) useAppStore.getState().setPage(tab.tabId, Math.min(pageCount - 1, pageIndex + 1))
              }}
            >
              下一页
            </button>
            <button
              type="button"
              role="menuitem"
              data-testid="preview-menu-start"
              onClick={() => {
                setPreviewMenu(null)
                void startShow(false)
              }}
            >
              从当前页开始放映
            </button>
            <ContextSubmenu label="显示修饰" testId="preview-menu-decorations">
              <button
                type="button"
                role="menuitemcheckbox"
                aria-checked={tab?.decorations?.ink !== false}
                data-testid="preview-menu-decoration-ink"
                onClick={() => {
                  if (!tab) return
                  useAppStore.getState().setDecorationVisibility(tab.tabId, {
                    ink: tab.decorations?.ink === false
                  })
                }}
              >
                {tab?.decorations?.ink !== false ? '✓ ' : '　'}批注
              </button>
              <button
                type="button"
                role="menuitemcheckbox"
                aria-checked={tab?.decorations?.move !== false}
                data-testid="preview-menu-decoration-move"
                onClick={() => {
                  if (!tab) return
                  useAppStore.getState().setDecorationVisibility(tab.tabId, {
                    move: tab.decorations?.move === false
                  })
                }}
              >
                {tab?.decorations?.move !== false ? '✓ ' : '　'}移动
              </button>
              <button
                type="button"
                role="menuitemcheckbox"
                aria-checked={tab?.decorations?.scale !== false}
                data-testid="preview-menu-decoration-scale"
                onClick={() => {
                  if (!tab) return
                  useAppStore.getState().setDecorationVisibility(tab.tabId, {
                    scale: tab.decorations?.scale === false
                  })
                }}
              >
                {tab?.decorations?.scale !== false ? '✓ ' : '　'}缩放
              </button>
            </ContextSubmenu>
            <ContextSubmenu
              label={sharing ? '正在分享…' : '分享本页'}
              testId="preview-menu-share"
              disabled={sharing || !tab || tab.status !== 'ready'}
            >
              <button
                type="button"
                role="menuitem"
                data-testid="preview-menu-share-html"
                disabled={sharing}
                onClick={() => void shareCurrentPage('html')}
              >
                网页（HTML）
              </button>
              <button
                type="button"
                role="menuitem"
                data-testid="preview-menu-share-png"
                disabled={sharing}
                onClick={() => void shareCurrentPage('png')}
              >
                图片（PNG）
              </button>
            </ContextSubmenu>
          </div>
        </>
      ) : null}

      {notice ? (
        <div className="preview-notice" role="status" data-testid="preview-notice">
          <span>{notice}</span>
          <button type="button" onClick={dismissNotice} aria-label="关闭提示">
            ×
          </button>
        </div>
      ) : null}

      {tab?.kind === 'about' ? null : (
        <AboutModal open={aboutOpen} onClose={() => setAboutOpen(false)} />
      )}

      {/* Asked before the tab closes, never after: closing releases the parsed deck, so a
          prompt shown afterwards would be asking about annotations that no longer exist. */}
      <PendingChangesDialog
        open={pendingPrompt !== null}
        title={pendingPrompt?.title ?? ''}
        detail={pendingPrompt?.detail}
        onDecide={(choice) => {
          const pending = pendingPrompt
          if (!pending) return
          setPendingPrompt(null)
          pending.resolve(choice)
        }}
      />

      <ExitInkDialog
        open={inkPrompt !== null}
        onDecide={(choice) => {
          const pending = inkPrompt
          if (!pending) return
          setInkPrompt(null)
          pending.resolve(choice)
        }}
        onCancel={() => {
          const pending = inkPrompt
          if (!pending) return
          setInkPrompt(null)
          pending.resolve('cancel')
        }}
      />
    </div>
  )
}
