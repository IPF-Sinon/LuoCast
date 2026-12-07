import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { zh } from '@shared/strings.zh'
import { categoryOf, formatLabel } from '@shared/formats'
import { samePath, useAppStore } from '../store'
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

export default function PreviewPage({ active = true }: { active?: boolean }) {
  const tabs = useAppStore((s) => s.tabs)
  const activeTabId = useAppStore((s) => s.activeTabId)
  const tab = useMemo(() => tabs.find((t) => t.tabId === activeTabId) ?? null, [tabs, activeTabId])
  const [recent, setRecent] = useState<string[]>([])

  const [settingsOpen, setSettingsOpen] = useState(false)
  /** Which start-show offers the footer makes, and whether the external-open button shows. */
  const [startMode, setStartMode] = useState<ShowStartMode>('prefer-here')
  /** Preview zoom, driven by the wheel over the stage. 1 is fit-to-stage. */
  const [stageZoom, setStageZoom] = useState(1)
  /** Pan of the zoomed page, in CSS pixels from the centre. Zero at fit. */
  const [stagePan, setStagePan] = useState({ x: 0, y: 0 })
  const panDrag = useRef<{ id: number; startX: number; startY: number; baseX: number; baseY: number } | null>(null)
  const [showExternal, setShowExternal] = useState(false)
  /** A short message shown over the footer, dismissed on its own. */
  const [notice, setNotice] = useState<string | null>(null)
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
  /** The setting that decides whether closing asks at all. */
  const [inkOnExit, setInkOnExit] = useState<'ask' | 'keep' | 'discard'>('ask')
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
  const openToken = useRef(0)

  const store = useAppStore
  const update = store.getState().updateTab

  /** Release whatever the given tab holds, in renderer and main. */
  const releaseTab = useCallback(async (tabId: string): Promise<void> => {
    const target = useAppStore.getState().tabs.find((t) => t.tabId === tabId)
    if (!target) return
    if (target.pdfDoc) {
      try {
        await target.pdfDoc.destroy()
      } catch {
        // Already gone is fine.
      }
    }
    if (target.deckId) {
      // A prepared document is keyed by deck id, and the id is derived from the
      // file's path, size and mtime: closing the deck must drop the parsed copy, or
      // an edited file would be reopened from a stale parse.
      forgetDocx(target.deckId)
      forgetSheet(target.deckId)
      await platform().closeDeck(target.deckId)
    }
  }, [])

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
      if (token !== openToken.current) {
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
        if (openToken.current !== token) return
        update(tabId, { pageSizes: sizes })
      }).then((sizes) => {
        if (openToken.current !== token) return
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
      if (loaded && loaded.status === 'ready') {
        useAppStore.getState().setActiveTab(loaded.tabId)
        return
      }

      const token = ++openToken.current
      const tabId = useAppStore.getState().openTab(filePath)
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
            if (token === openToken.current) setRecent(list)
          })
          .catch(() => undefined)
      }

      let latestProgress: OpenProgress | null = null
      const report = (progress: OpenProgress) => {
        if (token !== openToken.current) return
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
        if (token !== openToken.current) return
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
          if (token !== openToken.current) return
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
          update(tabId, { ink })
          document.title = zh.windowTitle(existing?.title ?? '')
          noteOpened(filePath)
          return
        }

        // Native first: a PPTX needs no conversion at all.
        await openProgressChannel.ready
        if (token !== openToken.current) return
        const native = await platform().openNative(filePath)
        if (token !== openToken.current) return

        if (native && native.ok) {
          // A Word document has no slides: open_native reports an empty slide list
          // for one, and the document supplies the page count and the page boxes
          // once it has been parsed and paginated.
          if (categoryOf(filePath) === 'docx') {
            const docx = await prepareDocx(native.deckId, platform())
            if (token !== openToken.current) return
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
                if (token !== openToken.current) return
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
            if (token !== openToken.current) return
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
        if (token !== openToken.current) return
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
        update(tabId, { ink })
        document.title = zh.windowTitle(existing?.title ?? '')
        noteOpened(filePath)
      } catch (err) {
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

      if (target.inkDirty && inkOnExit === 'ask') {
        // Remember what the annotations were before this session drew on them, so
        // "discard" can restore exactly that rather than guessing at an empty list.
        if (!inkBaseline.current.has(tabId)) {
          inkBaseline.current.set(tabId, target.ink)
        }
        // The decision comes back as a value rather than being inferred from the tab
        // afterwards: a cancel and a keep both leave the strokes in memory, and only the
        // decision says which one happened.
        const decision = await new Promise<'keep' | 'discard' | 'cancel'>((resolve) => {
          setInkPrompt({ tabId, resolve })
        })
        if (decision === 'cancel') return
        if (decision === 'discard') await discardInk(tabId)
      } else if (target.inkDirty && inkOnExit === 'discard') {
        // The setting says never keep them, so undo rather than write.
        await discardInk(tabId)
      } else if (target.inkDirty && inkOnExit === 'keep' && target.deckId) {
        // The setting says always keep, so make sure the strokes are on disk before the
        // tab goes away.
        await platform()
          .saveInk(target.deckId, target.ink)
          .catch(() => {
            // A failed save must not block the close; the user asked to close.
          })
      }

      await releaseTab(tabId)
      useAppStore.getState().closeTab(tabId)
      inkBaseline.current.delete(tabId)
    },
    [releaseTab, inkOnExit]
  )

  const pick = useCallback(async (category?: HomeCategory): Promise<void> => {
    // The home page's format cards each narrow the dialog to their own kind of file.
    const path = category
      ? await platform().pickFileOfCategory(category)
      : await platform().pickFile()
    if (path) await openFile(path)
  }, [openFile])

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
        const dirty = useAppStore.getState().tabs.filter((t) => t.inkDirty)
        if (dirty.length === 0) {
          await platform().exitApp()
          return
        }

        for (const target of dirty) {
          if (inkOnExit === 'keep' && target.deckId) {
            await platform().saveInk(target.deckId, target.ink).catch(() => {
              // Nothing more can be done; do not hold the exit on a failed write.
            })
            continue
          }
          if (inkOnExit === 'discard') {
            await discardInk(target.tabId)
            continue
          }
          // 'ask': the same dialog the close button shows.
          const decision = await new Promise<'keep' | 'discard' | 'cancel'>((resolve) => {
            setInkPrompt({ tabId: target.tabId, resolve })
          })
          if (decision === 'cancel') return
          if (decision === 'discard') await discardInk(target.tabId)
        }
        await platform().exitApp()
      })()
    })
  }, [inkOnExit, discardInk])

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
      // Asked in the background, and only when the preference is on. The answer is kept
      // by the host, so the settings sheet shows the result without another request; a
      // failure is silent here and reported where the user asked for it.
      if (boot.settings.updateAutoCheck) {
        void platform()
          .checkForUpdates()
          .catch(() => undefined)
      }
      setInkOnExit(boot.settings.inkOnExit)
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
  }, [active, startShow, closeTab])

  /** The home tab holds no document, so every document-shaped control is about nothing. */
  const isHome = tab?.kind === 'home'

  // The window title names the open document. Opening a file sets it, but nothing put it
  // back when the document went away, so the title bar kept naming a deck that had been
  // closed while the home page was on screen.
  useEffect(() => {
    document.title = isHome ? zh.appName : zh.windowTitle(tab?.title ?? '')
  }, [isHome, tab?.title])

  const pageCount = tab?.pageCount ?? 0
  const pageIndex = tab?.currentPage ?? 0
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
    Boolean(tab && tab.status === 'ready' && binding?.viewMode === 'single-column')


  return (
    <div className="preview" data-testid="preview-page">
      <TabBar
        tabs={tabs}
        activeTabId={activeTabId}
        onActivate={(id) => useAppStore.getState().setActiveTab(id)}
        onClose={(id) => void closeTab(id)}
        onNewTab={() => useAppStore.getState().openHomeTab()}
        onPick={() => void pick()}
        onSettings={() => setSettingsOpen(true)}
        // Only offered for a document that has a reading mode at all: a slide deck has no
        // column layout, and the home tab has no document.
        viewMode={tab && tab.kind === 'document' ? binding?.viewMode ?? 'slide' : undefined}
        onViewMode={
          boundCategory && binding
            ? (mode) => {
                const next = { ...bindings!, [boundCategory]: { ...binding, viewMode: mode } }
                setBindings(next)
                void platform().setSettings({ bindings: next })
              }
            : undefined
        }
      />

      {tab?.kind === 'home' ? (
        <div className="preview-body" data-testid="preview-body">
          <HomeView
            title={home?.title}
            subtitle={home?.subtitle}
            idleImagePath={home?.idleImagePath}
            dragImagePath={home?.dragImagePath}
            dragBadgeImagePath={home?.dragBadgeImagePath}
            customHtmlPath={home?.mode === 'custom-html' ? home?.customHtmlPath : ''}
            accentColor={themeColor}
            onOpenSettings={() => setSettingsOpen(true)}
            onOpenAbout={() => setAboutOpen(true)}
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
          binding={binding}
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
          style={{
            // A sheet scrolls itself; scaling it here would fight its own scrollbars.
            ['--stage-zoom' as string]: String(isSheet ? 1 : stageZoom),
            ['--stage-pan-x' as string]: stagePan.x + 'px',
            ['--stage-pan-y' as string]: stagePan.y + 'px'
          }}
          onPointerDown={(event) => {
            // Dragging the page is only meaningful when it is bigger than its box.
            if (stageZoom <= 1 || isSheet || event.button !== 0) return
            if (
              event.target instanceof Element &&
              event.target.closest('button, input, a, [role="link"], video, audio')
            ) {
              return
            }
            panDrag.current = {
              id: event.pointerId,
              startX: event.clientX,
              startY: event.clientY,
              baseX: stagePan.x,
              baseY: stagePan.y
            }
            event.currentTarget.setPointerCapture(event.pointerId)
          }}
          onPointerMove={(event) => {
            const drag = panDrag.current
            if (!drag || drag.id !== event.pointerId) return
            const box = event.currentTarget.getBoundingClientRect()
            // Clamp so an edge of the page can never be dragged past the middle of the box,
            // which would leave the reader staring at empty space.
            const maxX = ((stageZoom - 1) * box.width) / 2
            const maxY = ((stageZoom - 1) * box.height) / 2
            setStagePan({
              x: Math.max(-maxX, Math.min(maxX, drag.baseX + (event.clientX - drag.startX))),
              y: Math.max(-maxY, Math.min(maxY, drag.baseY + (event.clientY - drag.startY)))
            })
          }}
          onPointerUp={(event) => {
            if (panDrag.current?.id === event.pointerId) panDrag.current = null
          }}
          onPointerCancel={() => {
            panDrag.current = null
          }}
          onWheel={(event) => {
            // Wheel zooms the preview. It used to do nothing here, and the reading column
            // was the only place a document could be made bigger.
            if (!tab || tab.status !== 'ready') return
            event.preventDefault()
            setStageZoom((current) => {
              const next = Math.min(3, Math.max(0.5, Math.round((current - event.deltaY * 0.0015) * 100) / 100))
              // Back at fit means there is nothing to pan.
              if (next <= 1) setStagePan({ x: 0, y: 0 })
              return next
            })
          }}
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
                strokes={tab.ink.find((page) => page.pageIndex === pageIndex)?.strokes ?? []}
                drawing={false}
                tool="pen"
                color="#ef4444"
                widthPx={2}
                onCommitStroke={() => undefined}
                onDoubleClick={() => void startShow()}
              />
            ) : isNative && currentSlide ? (
              <PptxSlideView
                slide={currentSlide}
                step={0}
                showAll
                fit
                presentation={tab.pptxParsed ?? undefined}
                timing={tab.pptxTiming ?? undefined}
                highlights={tab?.pptxHighlights ?? undefined}
                onDoubleClick={() => void startShow()}
              />
            ) : tab.pdfDoc ? (
              <SlideStage
                doc={tab.pdfDoc}
                pageIndex={pageIndex}
                ratio={
                  tab.pageSizes[0] && tab.pageSizes[0].height > 0
                    ? tab.pageSizes[0].width / tab.pageSizes[0].height
                    : 16 / 9
                }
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
              onClick={() => {
                setStageZoom(1)
                setStagePan({ x: 0, y: 0 })
              }}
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
      {isHome || singleColumn ? null : (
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
                    if (!result.launched) setNotice(result.error || '无法启动 WPS')
                  })
                  .catch(() => setNotice('无法启动 WPS'))
              }}
            >
              使用 WPS 打开
            </button>
          ) : null}
          {startMode !== 'start-only' ? (
            <button
              type="button"
              className={
                startMode === 'prefer-here' ? 'btn btn-primary btn-play' : 'btn'
              }
              disabled={!tab || tab.status !== 'ready'}
              onClick={() => void startShow(false)}
              data-testid="start-here"
            >
              {startMode === 'prefer-here' ? <Play size={15} /> : null}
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
          })()
        }}
      />

      {notice ? (
        <div className="preview-notice" role="status" data-testid="preview-notice">
          <span>{notice}</span>
          <button type="button" onClick={() => setNotice(null)} aria-label="关闭提示">
            ×
          </button>
        </div>
      ) : null}

      <AboutModal open={aboutOpen} onClose={() => setAboutOpen(false)} />

      {/* Asked before the tab closes, never after: closing releases the parsed deck, so a
          prompt shown afterwards would be asking about annotations that no longer exist. */}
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