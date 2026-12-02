import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { zh } from '@shared/strings.zh'
import { DEFAULT_PPTX_ENGINE, pptxEngineOf, type PptxEngine } from '@shared/types'
import { categoryOf, formatLabel } from '@shared/formats'
import { samePath, useAppStore } from '../store'
import { loadPdf, preloadPdfjs, readFirstPageSize, readPageSizes } from '../lib/pdf'
import { RenderQueue } from '../lib/render'
import { loadDeckForSettings } from '../lib/pptx/deck'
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
import { EngineDownloadModal } from '../components/EngineDownloadModal'
import { HomeView } from '../components/HomeView'
import { InlineReader } from '../components/InlineReader'
import { AboutModal } from '../components/AboutModal'
import '../styles/preview.css'
import '../styles/home.css'
import '../styles/pptx.css'
import { platform } from '../platform/api'
import type { HomeCategory } from '../platform/api'
import type { AppSettings, InkPage } from '@shared/types'

export default function PreviewPage() {
  const tabs = useAppStore((s) => s.tabs)
  const activeTabId = useAppStore((s) => s.activeTabId)
  const tab = useMemo(() => tabs.find((t) => t.tabId === activeTabId) ?? null, [tabs, activeTabId])
  const [recent, setRecent] = useState<string[]>([])

  const [settingsOpen, setSettingsOpen] = useState(false)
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
   * Which engine to open the next deck with.
   *
   * Read at open time and stored on the tab, so changing it does not swap the engine out
   * from under a deck that is already parsed. Defaults to native; anything the settings
   * file does not say keeps it that way.
   */
  const [pptxEngine, setPptxEngine] = useState<PptxEngine>(DEFAULT_PPTX_ENGINE)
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
  const [enginePrompt, setEnginePrompt] = useState<{ bytes: number; retry: () => void } | null>(null)
  /**
   * Bumped when a slide finishes parsing.
   *
   * The deck mutates its slide cache in place, so nothing React watches changes when
   * a slide arrives; this is the signal that a repaint is due.
   */
  const [, setSlideTick] = useState(0)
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
        progressRatio: 0.05,
        progressMessage: zh.preview.stageProbe,
        pdfDoc: null,
        pdfUrl: null,
        nativeDeck: null,
        deckId: ''
      })

      const unsubscribe = platform().onProgress((progress) => {
        if (token !== openToken.current) return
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
          update(tabId, { progressMessage: '正在读取表格', progressRatio: 0.4 })
          // Keyed by path rather than by deck id: the id is computed on the Rust side
          // and only arrives with the model, so the path is the only thing known here.
          const book = await loadSheet(filePath, platform(), filePath, {})
          if (token !== openToken.current) return
          // One page per worksheet: a workbook is a set of sheets, and the tab bar is
          // the sheet selector, so the page count is the sheet count.
          update(tabId, {
            engineMode: 'native-pptx',
            deckId: book.deckId,
            nativeDeck: null,
            pageCount: Math.max(1, book.sheets.length),
            pageSizes: [],
            status: 'ready',
            progressRatio: 1,
            convertMs: 0
          })
          const ink = await platform().loadInk(book.deckId)
          update(tabId, { ink })
          document.title = zh.windowTitle(existing?.title ?? '')
          return
        }

        // Native first: a PPTX needs no conversion at all.
        update(tabId, { progressMessage: '正在建立索引', progressRatio: 0.2 })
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
                nativeDeck: null,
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
              return
            }
            // The archive held no word/document.xml, so there is nothing to draw
            // natively. Fall through to the engine rather than show a blank stage.
          } else {
            const loaded = await loadDeckForSettings(
              pptxEngine,
              native.deckId,
              native.slidePaths,
              native.slideSize,
              platform()
            )
            if (token !== openToken.current) return
            const deck = loaded.native
            update(tabId, {
              engineMode: 'native-pptx',
              deckId: native.deckId,
              nativeDeck: deck,
              pptxEngine: loaded.engine,
              pptxParsed: loaded.parsed ?? null,
              pptxTiming: loaded.timing ?? null,
              pptxFallbackReason: loaded.fallbackReason ?? null,
              pptxHighlights: loaded.highlights ?? null,
              pageCount: native.slideCount,
              pageSizes: [{ width: native.slideSize.width, height: native.slideSize.height }],
              hasComplexObjects: deck.hasComplexObjects,
              status: 'ready',
              progressRatio: 1,
              convertMs: 0
            })
            const ink = await platform().loadInk(native.deckId)
            update(tabId, { ink })
            document.title = zh.windowTitle(existing?.title ?? '')
            return
          }
        }

        // Fall back to conversion for legacy, ODP and encrypted-free decks.
        const result = await platform().open(filePath)
        if (token !== openToken.current) return
        if (!result.ok) {
          // The lite build has no engine; offer to fetch it instead of failing.
          const status = await platform().engineStatus()
          const variant = await platform().engineVariant()
          if (!status.available && variant.variant === 'lite') {
            update(tabId, { status: 'error', error: { message: '需要兼容引擎才能打开该格式' } })
            setEnginePrompt({ bytes: variant.engineBytes, retry: () => void openFile(filePath) })
            return
          }
          update(tabId, { status: 'error', error: { message: result.error.message, detail: result.error.detail } })
          return
        }
        const info = result.info
        await mountPdf(tabId, info.deckId, platform().deckUrl(info.deckId), token, {
          engineMode: 'libreoffice',
          convertMs: info.convertMs,
          cached: info.cached
        })
        const ink = await platform().loadInk(info.deckId)
        update(tabId, { ink })
        document.title = zh.windowTitle(existing?.title ?? '')
      } catch (err) {
        update(tabId, { status: 'error', error: { message: '无法打开该文件', detail: String(err) } })
      } finally {
        unsubscribe()
      }
    },
    [mountPdf, releaseTab, update]
  )

  /** Switch the active tab between native rendering and conversion. */
  const switchEngine = useCallback(
    async (mode: 'native-pptx' | 'libreoffice'): Promise<void> => {
      if (!tab) return
      const token = ++openToken.current
      await releaseTab(tab.tabId)
      update(tab.tabId, { engineMode: mode, status: 'loading', error: null, pdfDoc: null, nativeDeck: null })
      if (mode === 'libreoffice') {
        const result = await platform().open(tab.filePath)
        if (token !== openToken.current) return
        if (!result.ok) {
          const status = await platform().engineStatus()
          const variant = await platform().engineVariant()
          if (!status.available && variant.variant === 'lite') {
            update(tab.tabId, { status: 'error', error: { message: '需要兼容引擎才能使用兼容模式' } })
            setEnginePrompt({ bytes: variant.engineBytes, retry: () => void switchEngine('libreoffice') })
            return
          }
          update(tab.tabId, { status: 'error', error: { message: result.error.message } })
          return
        }
        await mountPdf(tab.tabId, result.info.deckId, platform().deckUrl(result.info.deckId), token, {
          engineMode: 'libreoffice'
        })
        return
      }
      const native = await platform().openNative(tab.filePath)
      if (token !== openToken.current) return
      if (!native || !native.ok) {
        update(tab.tabId, { status: 'error', error: { message: '该文件不支持极速动画模式' } })
        return
      }
      if (categoryOf(tab.filePath) === 'docx') {
        const docx = await prepareDocx(native.deckId, platform())
        if (token !== openToken.current) return
        if (!docx) {
          update(tab.tabId, { status: 'error', error: { message: '该文件不支持极速模式' } })
          return
        }
        update(tab.tabId, {
          engineMode: 'native-pptx',
          deckId: native.deckId,
          nativeDeck: null,
          pageCount: docx.pages.length,
          pageSizes: docx.pageSizes,
          hasComplexObjects: docx.document.hasComplexObjects,
          status: 'ready',
          progressRatio: 1
        })
        return
      }
      const loaded = await loadDeckForSettings(
        pptxEngine,
        native.deckId,
        native.slidePaths,
        native.slideSize,
        platform()
      )
      const deck = loaded.native
      update(tab.tabId, {
        engineMode: 'native-pptx',
        deckId: native.deckId,
        nativeDeck: deck,
        pptxEngine: loaded.engine,
        pptxParsed: loaded.parsed ?? null,
        pptxTiming: loaded.timing ?? null,
        pptxFallbackReason: loaded.fallbackReason ?? null,
        pptxHighlights: loaded.highlights ?? null,
        pageCount: native.slideCount,
        pageSizes: [{ width: native.slideSize.width, height: native.slideSize.height }],
        hasComplexObjects: deck.hasComplexObjects,
        status: 'ready',
        progressRatio: 1
      })
    },
    [tab, releaseTab, update, mountPdf]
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
      if (!tab) return
      if (fromStart) useAppStore.getState().setPage(tab.tabId, 0)
      await platform().enterPlayback(tab.deckId, fromStart ? 0 : tab.currentPage)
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
      setFullscreen(boot.fullscreen)
      setRecent(boot.settings.recentFiles)
      setInkOnExit(boot.settings.inkOnExit)
      setPptxEngine(pptxEngineOf(boot.settings.pptxEngine))
      if (boot.pendingOpenPath) {
        await openFile(boot.pendingOpenPath)
      } else if (useAppStore.getState().tabs.length === 0) {
        // Nothing to show: the home page is the answer to "what now", so the window is
        // never an empty shell on launch.
        useAppStore.getState().openHomeTab()
      }
    })()
    const off = platform().onExternalOpen((path) => {
      void openFile(path)
    })
    preloadPdfjs()
    return () => {
      cancelled = true
      off()
    }
    // openFile is stable; re-running this would re-open the launch file.
  }, [openFile])

  // Keyboard: F5 starts the show, Ctrl+T opens, Ctrl+W closes, Ctrl+Tab cycles.
  useEffect(() => {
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
  }, [startShow, pick, closeTab])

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
  const nativeDeck = isNative && !isDocx ? tab?.nativeDeck ?? null : null
  const currentSlide = nativeDeck?.slides[pageIndex] ?? null

  /**
   * A document whose category is bound to single-column opens straight into the reading
   * workspace. A deck is presented and a document is read; making the reader press a button
   * meant for slides to reach their own text was the whole complaint.
   */
  const boundCategory = tab && tab.kind === 'document' ? categoryOf(tab.filePath) : null
  const binding = boundCategory && bindings ? bindings[boundCategory] : null
  const singleColumn =
    Boolean(tab && tab.status === 'ready' && binding?.viewMode === 'single-column')

  /**
   * Parse the slide the stage is showing.
   *
   * Only the first slide is parsed when a deck opens, so jumping to a later page
   * found an empty cache entry and drew nothing. The rail parses in the background,
   * but a jump can outrun it, and jumping is what a presenter actually does.
   */
  useEffect(() => {
    if (!isNative || !nativeDeck) return
    if (nativeDeck.slides[pageIndex]) return
    let cancelled = false
    void nativeDeck.loadSlide(pageIndex).then(() => {
      // The cache is mutated in place, so a render has to be asked for.
      if (!cancelled) setSlideTick((n) => n + 1)
    })
    return () => {
      cancelled = true
    }
  }, [isNative, nativeDeck, pageIndex])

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

        <div className="stage-wrap">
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
                engine={tab.pptxEngine ?? 'native'}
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
              <div className="progress-track">
                <div className="progress-fill" style={{ width: Math.round(tab.progressRatio * 100) + '%' }} />
              </div>
              <span className="progress-text">{tab.progressMessage || zh.preview.converting}</span>
              <button
                type="button"
                className="btn"
                data-testid="cancel-convert"
                onClick={() => void platform().cancelOpen()}
              >
                {zh.common.cancel}
              </button>
            </div>
          ) : null}

          {tab && tab.status === 'error' && tab.error ? (
            <div className="progress-overlay" data-testid="error-overlay">
              <div className="error-card">
                <h2>{zh.engine.errorTitle}</h2>
                <p>{tab.error.message}</p>
                {tab.error.detail ? <pre>{tab.error.detail}</pre> : null}
                <div className="error-actions">
                  <button type="button" className="btn" onClick={() => void platform().openLog()}>
                    {zh.engine.openLog}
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
            {isNative ? (
              <span className="badge badge-soft" data-testid="engine-badge">
                {isDocx || isSheet ? '原生渲染' : '极速动画'}
              </span>
            ) : null}
            {tab.hasComplexObjects ? (
              <span className="badge badge-warn" data-testid="complex-hint" title="含图表或公式，建议切到兼容模式">
                复杂元素
              </span>
            ) : null}
          </div>
        ) : null}

        {isNative ? (
          <div className="bottombar-group">
            <button
              type="button"
              className="btn btn-ghost"
              data-testid="switch-engine"
              title="切到 LibreOffice 渲染，保真度更高但不支持动画"
              onClick={() => void switchEngine('libreoffice')}
            >
              兼容模式
            </button>
          </div>
        ) : tab && tab.status === 'ready' ? (
          <div className="bottombar-group">
            <button
              type="button"
              className="btn btn-ghost"
              data-testid="switch-engine"
              title="尝试原生渲染，支持点击动画"
              onClick={() => void switchEngine('native-pptx')}
            >
              极速模式
            </button>
          </div>
        ) : null}

        <div className="topbar-spacer" />

        <div className="bottombar-group">
          <button
            type="button"
            className="btn"
            disabled={!tab || tab.status !== 'ready'}
            onClick={() => void startShow(false)}
            data-testid="start-here"
          >
            {zh.preview.startFromHere}
          </button>
          <button
            type="button"
            className="btn btn-primary btn-play"
            disabled={!tab || tab.status !== 'ready'}
            onClick={() => void startShow(true)}
            data-testid="start-show"
          >
            <Play size={15} />
            {zh.preview.startShow}
          </button>
        </div>
      </footer>
      )}

      <EngineDownloadModal
        open={enginePrompt !== null}
        engineBytes={enginePrompt?.bytes ?? 0}
        onClose={() => setEnginePrompt(null)}
        onInstalled={() => {
          const retry = enginePrompt?.retry
          setEnginePrompt(null)
          retry?.()
        }}
      />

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
          })()
        }}
      />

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