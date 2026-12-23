import type { TabItem } from './tabs'

const SESSION_KEY = 'luocast.session.tabs.v1'

export interface SavedDocumentTab {
  filePath: string
  currentPage: number
  viewMode?: 'slide' | 'single-column'
  decorations?: TabItem['decorations']
}

export interface SavedSession {
  tabs: SavedDocumentTab[]
  activeFilePath: string | null
}

function storage(): Storage | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null
  } catch {
    return null
  }
}

/** Keep the open documents across a real close/relaunch. Ink is stored separately by the
 * host; this is only the lightweight tab list. A hidden-to-tray window never needs this,
 * but a closed process that is reopened should not lose the teacher's place. */
export function saveSessionTabs(tabs: TabItem[], activeTabId: string | null): void {
  const store = storage()
  if (!store) return
  const documents = tabs
    .filter((tab) => tab.kind === 'document' && tab.filePath)
    .map((tab) => ({
      filePath: tab.filePath,
      currentPage: tab.currentPage,
      ...(tab.viewMode ? { viewMode: tab.viewMode } : {}),
      ...(tab.decorations ? { decorations: tab.decorations } : {})
    }))
  try {
    if (documents.length === 0) {
      store.removeItem(SESSION_KEY)
      return
    }
    const active = tabs.find((tab) => tab.tabId === activeTabId && tab.kind === 'document')
    const session: SavedSession = {
      tabs: documents,
      activeFilePath: active?.filePath ?? null
    }
    store.setItem(SESSION_KEY, JSON.stringify(session))
  } catch {
    // A full or disabled localStorage must not take down opening documents.
  }
}

export function loadSessionTabs(): SavedSession | null {
  const store = storage()
  if (!store) return null
  try {
    const raw = store.getItem(SESSION_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as SavedSession
    if (!parsed || !Array.isArray(parsed.tabs)) return null
    const tabs = parsed.tabs.filter(
      (tab) =>
        tab && typeof tab.filePath === 'string' && tab.filePath.trim().length > 0
    )
    return tabs.length > 0
      ? { tabs, activeFilePath: typeof parsed.activeFilePath === 'string' ? parsed.activeFilePath : null }
      : null
  } catch {
    return null
  }
}

export function clearSessionTabs(): void {
  try {
    storage()?.removeItem(SESSION_KEY)
  } catch {
    // ignore
  }
}
