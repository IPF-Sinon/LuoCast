import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { setWasmSource, ReactPptxViewer, parsePresentation } from '@extend-ai/react-pptx'
import type { ParsedPresentation } from '@extend-ai/react-pptx'
import '@extend-ai/react-pptx/styles.css'
import '../src/renderer/src/styles/tokens.css'
import '../src/renderer/src/styles/app.css'
import '../src/renderer/src/styles/preview.css'
import '../src/renderer/src/styles/pptx.css'

/**
 * A real render, in a real browser, of the real deck.
 *
 * The app shell is the only thing left out: everything that decides what a slide looks like
 * — the library, its WebAssembly parser, the application stylesheets and the stage markup
 * that PptxSlideView produces — is the shipped code. A synthetic DOM would prove nothing,
 * which is why this loads the deck bytes the user actually opens.
 */

const params = new URLSearchParams(location.search)
const deckName = params.get('deck') ?? 'deck5'
const pageNumber = Number(params.get('page') ?? '1')

/** Micrometers per CSS pixel at 96 dpi, the same constant the app uses. */
const EMU_PER_PX = 914400 / 96

interface Result {
  deck: string
  page: number
  pages: number
  size: { width: number; height: number }
  stage: { width: number; height: number }
  slide: { width: number; height: number; left: number; top: number } | null
  gaps: { top: number; bottom: number; left: number; right: number } | null
  warnings: string[]
  rendered: boolean
}

function Harness(): React.ReactElement {
  const stageRef = useRef<HTMLDivElement | null>(null)
  const [presentation, setPresentation] = useState<ParsedPresentation | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [zoom, setZoom] = useState<number | null>(null)
  const [result, setResult] = useState<Result | null>(null)

  useEffect(() => {
    // document.baseURI, not location.href: the harness is installed with setContent and a
    // <base> element, so the document's own URL is about:blank.
    setWasmSource(new URL('./assets/pptx/pptx_wasm_bg.wasm', document.baseURI).toString())
  }, [])

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const response = await fetch('./' + deckName + '.pptx')
        const bytes = new Uint8Array(await response.arrayBuffer())
        const parsed = await parsePresentation(bytes, { maxInputBytes: bytes.byteLength * 2 + 67108864 })
        if (!cancelled) setPresentation(parsed)
      } catch (reason) {
        if (!cancelled) setError(String(reason))
      }
    })()
    return () => { cancelled = true }
  }, [])

  // Fit the slide to the stage exactly as PptxSlideView does: arithmetic on the box this
  // view was given, measured with clientWidth/clientHeight so an ancestor transform is not
  // mistaken for the stage's own size.
  useEffect(() => {
    const element = stageRef.current
    if (!element || !presentation) return
    const size = presentation.document?.size
    const naturalWidth = (size?.widthEmu ?? 0) / EMU_PER_PX
    const naturalHeight = (size?.heightEmu ?? 0) / EMU_PER_PX
    if (!(naturalWidth > 0) || !(naturalHeight > 0)) return
    const measure = (): void => {
      const width = element.clientWidth
      const height = element.clientHeight
      if (width < 8 || height < 8) return
      const factor = Math.min(width / naturalWidth, height / naturalHeight)
      setZoom(Math.round(factor * 1000) / 10)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [presentation])

  const record = (): void => {
    const stage = stageRef.current
    if (!stage || !presentation) return
    const slide = stage.querySelector<HTMLElement>('[data-rpv-slide-wrapper]') ?? null
    const naturalWidth = (presentation.document.size.widthEmu ?? 0) / EMU_PER_PX
    const naturalHeight = (presentation.document.size.heightEmu ?? 0) / EMU_PER_PX
    const stageBox = stage.getBoundingClientRect()
    const slideBox = slide?.getBoundingClientRect() ?? null
    setResult({
      deck: deckName,
      page: pageNumber,
      pages: presentation.document.slides.length,
      size: { width: Math.round(naturalWidth), height: Math.round(naturalHeight) },
      stage: { width: Math.round(stageBox.width), height: Math.round(stageBox.height) },
      slide: slideBox
        ? {
            width: Math.round(slideBox.width),
            height: Math.round(slideBox.height),
            left: Math.round(slideBox.left - stageBox.left),
            top: Math.round(slideBox.top - stageBox.top)
          }
        : null,
      gaps: slideBox
        ? {
            top: Math.round(slideBox.top - stageBox.top),
            bottom: Math.round(stageBox.bottom - slideBox.bottom),
            left: Math.round(slideBox.left - stageBox.left),
            right: Math.round(stageBox.right - slideBox.right)
          }
        : null,
      warnings: (presentation.document.warnings ?? []).map((w) => w.message).slice(0, 8),
      rendered: Boolean(slideBox)
    })
  }

  return (
    <div className="preview" style={{ height: '100%' }}>
      <div className="preview-body">
        <div className="stage-wrap" style={{ ['--stage-ratio' as string]: String(16 / 9) }}>
          <div className="pptx-stage pptx-rpv-stage" ref={stageRef} data-testid="harness-stage">
            {presentation ? (
              <ReactPptxViewer
                source={presentation}
                mode="slide"
                zoom={zoom === null ? 'fit-page' : zoom}
                slideIndex={pageNumber - 1}
                showThumbnails={false}
                showToolbar={false}
                showSlideLabels={false}
                height="100%"
                onSlideRendered={(index, element) => {
                  if (index !== pageNumber - 1) return
                  // The library replaces the wrapper's children on each render; wait for
                  // the layout it triggers before measuring.
                  element.style.visibility = ''
                  requestAnimationFrame(() => record())
                }}
                style={{ width: '100%', height: '100%', minWidth: 0, minHeight: 0 }}
              />
            ) : (
              <div data-testid="harness-waiting">{error ?? 'loading'}</div>
            )}
          </div>
        </div>
      </div>
      <pre id="harness-result" style={{ display: 'none' }}>{JSON.stringify(result)}</pre>
    </div>
  )
}

createRoot(document.getElementById('root')!).render(<Harness />)
