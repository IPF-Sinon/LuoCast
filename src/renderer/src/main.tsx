import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { setWasmSource } from '@extend-ai/react-pptx'
import { setWasmSource as setDocxWasmSource } from '@extend-ai/react-docx'
import App from './App'
import { ErrorBoundary } from './components/ErrorBoundary'
import './styles/tokens.css'
import './styles/app.css'

/**
 * Point the deck parser at the WebAssembly build shipped inside the bundle.
 *
 * Set before anything renders: the parser resolves its source lazily on the first deck,
 * but a source registered late is a race, and the failure mode — a deck that opens on a
 * fast machine and hangs on a slow one — is not worth the tidiness.
 *
 * Resolved against window.location rather than written as an absolute path, because the
 * shell serves the page from an arbitrary path under tauri://localhost and an absolute
 * path would escape the bundle. This is the same way lib/pdf.ts finds its worker.
 *
 * The file is copied into the public dir by scripts/copy-pptx-assets.mjs, so it is a real
 * asset beside the bundle: a classroom machine has no network, and the parser must never
 * reach for a CDN.
 */
setWasmSource(new URL('./assets/pptx/pptx_wasm_bg.wasm', window.location.href).toString())

// The Word engine ships its own parser and resolves it lazily in the same way. Pointed at
// the copy beside the bundle for the same reason: no network, no CDN, no bare relative
// path that would land on a route the shell does not serve.
setDocxWasmSource(new URL('./assets/docx/docx_wasm_bg.wasm', window.location.href).toString())

const container = document.getElementById('root')
if (!container) throw new Error('root container missing')

createRoot(container).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>
)
