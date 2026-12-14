import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { setWasmSource } from '@extend-ai/react-pptx'
import { setWasmSource as setDocxWasmSource } from '@extend-ai/react-docx'
import App from '../src/renderer/src/App'
import { ErrorBoundary } from '../src/renderer/src/components/ErrorBoundary'
import '../src/renderer/src/styles/tokens.css'
import '../src/renderer/src/styles/app.css'
import { loadDeckIndex } from './app-host'

/**
 * The real application in a plain browser.
 *
 * Only the shell is replaced (see app-host). Everything that decides what a page looks like
 * and how it behaves — the deck loader, the table repair, the overlays, the reading column,
 * the show — is the shipped code, so what this page shows is what a user sees.
 */
setWasmSource(new URL('./assets/pptx/pptx_wasm_bg.wasm', window.location.href).toString())
setDocxWasmSource(new URL('./assets/docx/docx_wasm_bg.wasm', window.location.href).toString())

// The only test seam: the page can be asked to open a deck by name. It calls the same
// store action the drop handler calls, so the whole open path runs.
declare global {
  interface Window {
    __openDeck?: (id: string) => Promise<void>
    __store?: () => { tabs: unknown[]; activeTabId: string | null }
    __enterPlayback?: (deckId: string, page: number) => Promise<void>
  }
}

void loadDeckIndex().then(async () => {
  const { useAppStore } = await import('../src/renderer/src/store')
  window.__store = () => {
    const state = useAppStore.getState()
    return { tabs: state.tabs, activeTabId: state.activeTabId }
  }
  // The store itself, for a sweep that changes the page through the app's own action.
  ;(window as unknown as { __appStore?: unknown }).__appStore = useAppStore
  // Let a check enter a show the way the app's own control does: through the platform seam,
  // which then tells the app over the play-state event.
  const host = await import('./app-host')
  window.__enterPlayback = host.enterPlaybackForCheck
  window.__openDeck = async (id: string) => {
    const { fileOf } = await import('./app-host')
    const file = fileOf(id)
    if (!file) throw new Error('unknown deck ' + id)
    // The same action the drop handler calls; the page's own effect then loads the bytes.
    useAppStore.getState().openTab(file)
  }
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <ErrorBoundary>
        <App />
      </ErrorBoundary>
    </StrictMode>
  )
})
