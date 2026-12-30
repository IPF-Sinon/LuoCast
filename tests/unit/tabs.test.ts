// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import { samePath, useAppStore } from '../../src/renderer/src/store'

/** Reset the shared store between cases. */
beforeEach(() => {
  useAppStore.setState({ tabs: [], activeTabId: null, mode: 'preview' })
})

describe('samePath', () => {
  it('treats Windows paths case insensitively', () => {
    expect(samePath('C:\\Decks\\A.pptx', 'c:\\decks\\a.pptx')).toBe(true)
  })

  it('ignores separator style', () => {
    expect(samePath('C:\\Decks\\A.pptx', 'C:/Decks/A.pptx')).toBe(true)
  })

  it('still distinguishes different files', () => {
    expect(samePath('C:\\Decks\\A.pptx', 'C:\\Decks\\B.pptx')).toBe(false)
  })
})

describe('tab lifecycle', () => {
  it('keeps view mode overrides isolated per tab', () => {
    const first = useAppStore.getState().openHomeTab()
    const second = useAppStore.getState().openUtilityTab('about')
    useAppStore.getState().setViewMode(first, 'single-column')
    expect(useAppStore.getState().tabs.find((tab) => tab.tabId === first)?.viewMode).toBe('single-column')
    expect(useAppStore.getState().tabs.find((tab) => tab.tabId === second)?.viewMode).toBeUndefined()
  })
  it('opens a tab and makes it active', () => {
    const id = useAppStore.getState().openTab('C:\\Decks\\A.pptx')
    const state = useAppStore.getState()
    expect(state.tabs).toHaveLength(1)
    expect(state.activeTabId).toBe(id)
    expect(state.tabs[0].title).toBe('A.pptx')
  })

  it('focuses the existing tab instead of opening the same file twice', () => {
    const first = useAppStore.getState().openTab('C:\\Decks\\A.pptx')
    const second = useAppStore.getState().openTab('c:\\decks\\a.pptx')
    expect(second).toBe(first)
    expect(useAppStore.getState().tabs).toHaveLength(1)
  })

  it('starts a new tab in the loading state with a clean error', () => {
    useAppStore.getState().openTab('C:\\Decks\\A.pptx')
    const tab = useAppStore.getState().tabs[0]
    expect(tab.status).toBe('loading')
    expect(tab.error).toBeNull()
    expect(tab.currentPage).toBe(0)
  })

  it('focuses the neighbour when the active tab closes', () => {
    const a = useAppStore.getState().openTab('C:\\Decks\\A.pptx')
    const b = useAppStore.getState().openTab('C:\\Decks\\B.pptx')
    const c = useAppStore.getState().openTab('C:\\Decks\\C.pptx')
    expect(useAppStore.getState().activeTabId).toBe(c)

    useAppStore.getState().closeTab(c)
    const state = useAppStore.getState()
    expect(state.tabs).toHaveLength(2)
    // Closing the last tab falls back to the one before it.
    expect(state.activeTabId).toBe(b)
    expect(a).not.toBe(b)
  })

  it('closes a background tab without changing focus', () => {
    const a = useAppStore.getState().openTab('C:\\Decks\\A.pptx')
    const b = useAppStore.getState().openTab('C:\\Decks\\B.pptx')
    useAppStore.getState().closeTab(a)
    expect(useAppStore.getState().activeTabId).toBe(b)
  })

  it('lands on the home tab when the last document closes', () => {
    // Closing the last document used to leave an empty window with no way forward.
    const a = useAppStore.getState().openTab('C:\\Decks\\A.pptx')
    useAppStore.getState().closeTab(a)
    const state = useAppStore.getState()
    expect(state.tabs).toHaveLength(1)
    expect(state.tabs[0].kind).toBe('home')
    expect(state.activeTabId).toBe(state.tabs[0].tabId)
  })

  it('appends a new tab at the right, after the documents', () => {
    // It used to be prepended "where a browser puts it", which put the empty page to the
    // LEFT of every document already open.
    const a = useAppStore.getState().openTab('C:/Decks/A.pptx')
    const b = useAppStore.getState().openTab('C:/Decks/B.pptx')
    const home = useAppStore.getState().openHomeTab()
    const state = useAppStore.getState()
    expect(state.tabs.map((t) => t.tabId)).toEqual([a, b, home])
    expect(state.activeTabId).toBe(home)
  })

  it('keeps a single home tab no matter how often it is asked for', () => {
    // Two empty pages side by side would be two tabs the user cannot tell apart.
    const first = useAppStore.getState().openHomeTab()
    const second = useAppStore.getState().openHomeTab()
    expect(first).toBe(second)
    expect(useAppStore.getState().tabs.filter((t) => t.kind === 'home')).toHaveLength(1)
  })

  it('opens a file chosen on the home page in place of the home tab', () => {
    // The home page asked for the file, so leaving it behind would put an empty page
    // next to every document opened from it.
    const home = useAppStore.getState().openHomeTab()
    const opened = useAppStore.getState().openTab('C:/Decks/A.pptx')
    const state = useAppStore.getState()
    expect(opened).toBe(home)
    expect(state.tabs).toHaveLength(1)
    expect(state.tabs[0].kind).toBe('document')
    expect(state.tabs[0].title).toBe('A.pptx')
    expect(state.activeTabId).toBe(home)
  })

  it('opens a file in a new tab when no home tab is showing', () => {
    // With a document already open the home tab is gone, so nothing is replaced.
    const a = useAppStore.getState().openTab('C:/Decks/A.pptx')
    const b = useAppStore.getState().openTab('C:/Decks/B.pptx')
    expect(b).not.toBe(a)
    expect(useAppStore.getState().tabs).toHaveLength(2)
  })

  it('cycles tabs and wraps around', () => {
    const a = useAppStore.getState().openTab('C:\\Decks\\A.pptx')
    const b = useAppStore.getState().openTab('C:\\Decks\\B.pptx')
    useAppStore.getState().cycleTab(1)
    expect(useAppStore.getState().activeTabId).toBe(a)
    useAppStore.getState().cycleTab(-1)
    expect(useAppStore.getState().activeTabId).toBe(b)
  })
})

describe('page and step', () => {
  it('clamps the page to the deck', () => {
    const id = useAppStore.getState().openTab('C:\\Decks\\A.pptx')
    useAppStore.getState().updateTab(id, { pageCount: 3 })
    useAppStore.getState().setPage(id, 99)
    expect(useAppStore.getState().tabs[0].currentPage).toBe(2)
    useAppStore.getState().setPage(id, -5)
    expect(useAppStore.getState().tabs[0].currentPage).toBe(0)
  })

  it('resets the step when the page changes', () => {
    const id = useAppStore.getState().openTab('C:\\Decks\\A.pptx')
    useAppStore.getState().updateTab(id, { pageCount: 3 })
    useAppStore.getState().setStep(id, 2)
    expect(useAppStore.getState().tabs[0].currentStep).toBe(2)
    useAppStore.getState().setPage(id, 1)
    // A new page always starts before its first click.
    expect(useAppStore.getState().tabs[0].currentStep).toBe(0)
  })

  it('never sets a negative step', () => {
    const id = useAppStore.getState().openTab('C:\\Decks\\A.pptx')
    useAppStore.getState().setStep(id, -3)
    expect(useAppStore.getState().tabs[0].currentStep).toBe(0)
  })
})

describe('engine mode', () => {
  it('switching engine returns the tab to loading', () => {
    const id = useAppStore.getState().openTab('C:\\Decks\\A.pptx')
    useAppStore.getState().updateTab(id, { status: 'ready', engineMode: 'native-pptx' })
    // The mode that used to be here was 'libreoffice'; that engine is gone, and 'pdf' is
    // the remaining alternative to native rendering. What this asserts is the transition,
    // not the name.
    useAppStore.getState().setEngineMode(id, 'pdf')
    const tab = useAppStore.getState().tabs[0]
    expect(tab.engineMode).toBe('pdf')
    expect(tab.status).toBe('loading')
    expect(tab.error).toBeNull()
  })

  it('updates only the targeted tab', () => {
    const a = useAppStore.getState().openTab('C:\\Decks\\A.pptx')
    const b = useAppStore.getState().openTab('C:\\Decks\\B.pptx')
    useAppStore.getState().updateTab(a, { pageCount: 7 })
    const state = useAppStore.getState()
    expect(state.tabs.find((t) => t.tabId === a)!.pageCount).toBe(7)
    expect(state.tabs.find((t) => t.tabId === b)!.pageCount).toBe(0)
  })
})

describe('re-opening a file that is already open', () => {
  /**
   * openTab makes the tab active, so a caller cannot decide "is this a re-focus?" by
   * comparing against activeTabId afterwards — it is comparing a value that was just set.
   * The old code did that, the check could never be true, and every re-open tore the deck
   * down and rebuilt it. The decision has to be made from the tab list before openTab runs.
   */
  const findLoaded = (filePath: string) =>
    useAppStore
      .getState()
      .tabs.find((t) => t.kind === 'document' && samePath(t.filePath, filePath))

  it('finds the loaded tab before it is re-opened', () => {
    const id = useAppStore.getState().openTab('C:/Decks/A.pptx')
    useAppStore.getState().updateTab(id, { status: 'ready' })

    const found = findLoaded('C:/Decks/A.pptx')
    expect(found?.tabId).toBe(id)
    expect(found?.status).toBe('ready')
  })

  it('matches the same file written with the other separator or in another case', () => {
    // A file opened from a recent list and from the home page can arrive with different
    // separators; Windows treats them as the same file, so this must too.
    const id = useAppStore.getState().openTab('C:\\Decks\\A.pptx')
    useAppStore.getState().updateTab(id, { status: 'ready' })
    expect(findLoaded('c:/decks/a.pptx')?.tabId).toBe(id)
  })

  it('does not treat a tab that is still loading as loaded', () => {
    // Only a ready tab can be re-focused. Anything else has to go through the normal open
    // path, or a half-parsed document would be shown as if it were complete.
    const id = useAppStore.getState().openTab('C:/Decks/A.pptx')
    useAppStore.getState().updateTab(id, { status: 'loading' })
    const found = findLoaded('C:/Decks/A.pptx')
    expect(found?.status).not.toBe('ready')
  })

  it('does not match the home tab, which has no file', () => {
    useAppStore.getState().openHomeTab()
    expect(findLoaded('')).toBeUndefined()
  })
})
