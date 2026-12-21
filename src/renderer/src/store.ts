import { create } from 'zustand'
import type { EngineMode, TabItem } from './lib/tabs'
import { DEFAULT_DECORATION_VISIBILITY, emptyTab, type DecorationVisibility } from './lib/tabs'

/** Windows paths are case insensitive, so de-duplication must be too. */
export function samePath(a: string, b: string): boolean {
  return a.replace(/\\/g, '/').toLowerCase() === b.replace(/\\/g, '/').toLowerCase()
}

/**
 * Where the paging buttons live when the user has never chosen.
 *
 * Side, not bottom: the bar already carries the pointer, pen, eraser, undo, clear and the
 * whiteboard, and two more buttons in it push the rest off centre for a control the
 * presenter only ever reaches for at the edge of the screen. A deck projected full screen
 * has two free margins and one busy bottom edge.
 *
 * This is the fallback for a settings file that predates the field or lost it. A user who
 * has explicitly picked "底栏" keeps it: only a missing value falls back here.
 */
export const DEFAULT_NAV_POSITION: 'bottom' | 'side' = 'side'

interface AppState {
  tabs: TabItem[]
  activeTabId: string | null
  /** Global mode, driven by the main process fullscreen state. */
  mode: 'preview' | 'playback'

  setMode: (mode: 'preview' | 'playback') => void

  /** Add a tab, or focus the existing one for the same path. */
  openTab: (filePath: string) => string
  /**
   * Show the home tab, creating it if it is not open.
   *
   * There is only ever one: a second empty page beside the first would be a tab the user
   * cannot tell apart from the one they already have.
   */
  openHomeTab: () => string
  openUtilityTab: (kind: 'settings' | 'about') => string
  setViewMode: (tabId: string, mode: 'slide' | 'single-column') => void
  closeTab: (tabId: string) => void
  setActiveTab: (tabId: string) => void
  updateTab: (tabId: string, patch: Partial<TabItem>) => void
  /** Move to another page, resetting the animation step. */
  setPage: (tabId: string, page: number) => void
  setStep: (tabId: string, step: number) => void
  setDecorationVisibility: (tabId: string, visibility: Partial<DecorationVisibility>) => void
  setEngineMode: (tabId: string, mode: EngineMode) => void
  cycleTab: (delta: number) => void
  activeTab: () => TabItem | null
}

let tabSeq = 0

export const useAppStore = create<AppState>((set, get) => ({
  tabs: [],
  activeTabId: null,
  mode: 'preview',

  setMode: (mode) => set({ mode }),

  openTab: (filePath) => {
    const existing = get().tabs.find((tab) => samePath(tab.filePath, filePath))
    if (existing) {
      set({ activeTabId: existing.tabId })
      return existing.tabId
    }

    // A file opened from the home page replaces it rather than opening beside it: the
    // home page was the thing that asked for the file, so leaving it behind would put an
    // empty page next to every document the user opens from it.
    const home = get().tabs.find((tab) => tab.kind === 'home')
    if (home) {
      const tab = emptyTab({ tabId: home.tabId, filePath })
      set((state) => ({
        tabs: state.tabs.map((existing) => (existing.tabId === home.tabId ? tab : existing)),
        activeTabId: home.tabId
      }))
      return home.tabId
    }

    const tabId = 'tab-' + ++tabSeq
    const tab = emptyTab({ tabId, filePath })
    set((state) => ({ tabs: [...state.tabs, tab], activeTabId: tabId }))
    return tabId
  },

  openHomeTab: () => {
    const existing = get().tabs.find((tab) => tab.kind === 'home')
    if (existing) {
      set({ activeTabId: existing.tabId })
      return existing.tabId
    }
    const tabId = 'tab-' + ++tabSeq
    const tab = emptyTab({ tabId, filePath: '', kind: 'home', title: '新标签页', status: 'ready' })
    // A new tab is appended at the right, like every other tab is.
    //
    // It used to be prepended "where a browser puts it", which put the new page to the LEFT
    // of every document already open — the reported behaviour. Documents keep their order
    // either way, so there is nothing to preserve by putting it first.
    set((state) => ({ tabs: [...state.tabs, tab], activeTabId: tabId }))
    return tabId
  },

  openUtilityTab: (kind) => {
    const existing = get().tabs.find((tab) => tab.kind === kind)
    if (existing) {
      set({ activeTabId: existing.tabId })
      return existing.tabId
    }
    const tabId = 'tab-' + ++tabSeq
    const title = kind === 'settings' ? '设置' : '关于洛映'
    const tab = emptyTab({ tabId, filePath: '', kind, title, status: 'ready' })
    set((state) => ({ tabs: [...state.tabs, tab], activeTabId: tabId }))
    return tabId
  },

  setViewMode: (tabId, mode) =>
    set((state) => ({
      tabs: state.tabs.map((tab) =>
        tab.tabId === tabId ? { ...tab, viewMode: mode } : tab
      )
    })),

  closeTab: (tabId) => {
    set((state) => {
      const index = state.tabs.findIndex((tab) => tab.tabId === tabId)
      if (index < 0) return state
      const tabs = state.tabs.filter((tab) => tab.tabId !== tabId)
      let activeTabId = state.activeTabId
      if (activeTabId === tabId) {
        // Focus the neighbour so closing never leaves an empty shell.
        const next = tabs[index] ?? tabs[index - 1] ?? null
        activeTabId = next ? next.tabId : null
      }
      // Closing the last document should land on the home page rather than on nothing:
      // an empty window with no way forward is a dead end.
      if (tabs.length === 0) {
        const tabId2 = 'tab-' + ++tabSeq
        const home = emptyTab({
          tabId: tabId2,
          filePath: '',
          kind: 'home',
          title: '新标签页',
          status: 'ready'
        })
        return { tabs: [home], activeTabId: tabId2 }
      }
      return { tabs, activeTabId }
    })
  },

  setActiveTab: (tabId) => set({ activeTabId: tabId }),

  updateTab: (tabId, patch) =>
    set((state) => ({
      tabs: state.tabs.map((tab) => (tab.tabId === tabId ? { ...tab, ...patch } : tab))
    })),

  setPage: (tabId, page) =>
    set((state) => ({
      tabs: state.tabs.map((tab) =>
        tab.tabId === tabId
          ? { ...tab, currentPage: Math.max(0, Math.min(page, Math.max(0, tab.pageCount - 1))), currentStep: 0 }
          : tab
      )
    })),

  setStep: (tabId, step) =>
    set((state) => ({
      tabs: state.tabs.map((tab) =>
        tab.tabId === tabId ? { ...tab, currentStep: Math.max(0, step) } : tab
      )
    })),

  setDecorationVisibility: (tabId, visibility) =>
    set((state) => ({
      tabs: state.tabs.map((tab) =>
        tab.tabId === tabId
          ? { ...tab, decorations: { ...(tab.decorations ?? DEFAULT_DECORATION_VISIBILITY), ...visibility } }
          : tab
      )
    })),

  setEngineMode: (tabId, mode) =>
    set((state) => ({
      tabs: state.tabs.map((tab) =>
        tab.tabId === tabId ? { ...tab, engineMode: mode, status: 'loading', error: null } : tab
      )
    })),

  cycleTab: (delta) => {
    const { tabs, activeTabId } = get()
    if (tabs.length < 2) return
    const index = tabs.findIndex((tab) => tab.tabId === activeTabId)
    const next = (index + delta + tabs.length) % tabs.length
    set({ activeTabId: tabs[next].tabId })
  },

  activeTab: () => {
    const { tabs, activeTabId } = get()
    return tabs.find((tab) => tab.tabId === activeTabId) ?? null
  }
}))

/** Read the active tab without subscribing to the whole store. */
export function activeTabOf(): TabItem | null {
  return useAppStore.getState().activeTab()
}
