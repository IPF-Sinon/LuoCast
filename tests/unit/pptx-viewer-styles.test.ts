import { describe, expect, it } from 'vitest'
import { readCode, readSource } from '../helpers/source'

/**
 * The viewer's own layout stylesheet has to be imported.
 *
 * It is the root cause of "the slide is not centred": the package ships its styles at
 * ./styles.css and injects nothing at runtime, so every .rpv-* class rendered with no base
 * layout. The workspace had no height to take a percentage of, the viewport had no box, and
 * the slide sat at the top of the stage. Measured in Chromium before the import: the
 * workspace was exactly as tall as the slide (360px) inside an 852px stage.
 */
describe('the PPTX viewer stylesheet', () => {
  const view = readSource('src/renderer/src/components/PptxSlideView.tsx')
  const css = readCode('src/renderer/src/styles/pptx.css')

  it('is imported by the component that mounts the viewer', () => {
    expect(view).toContain("import '@extend-ai/react-pptx/styles.css'")
  })

  it('is imported before the application overrides', () => {
    // A later import would win over the rules that undo the library's demo chrome.
    const at = view.indexOf("@extend-ai/react-pptx/styles.css")
    const own = view.indexOf("'../styles/pptx.css'")
    expect(at).toBeGreaterThan(-1)
    if (own > -1) expect(at).toBeLessThan(own)
  })

  it('the library chrome is undone so the stage keeps the app background', () => {
    expect(css).toContain('.pptx-rpv-stage .rpv-root')
    expect(css).toContain('.pptx-rpv-stage .rpv-stage')
    expect(css).toContain('.pptx-rpv-stage .rpv-viewport')
  })

  it('the stage passes the viewer its own height', () => {
    // The library writes its --rpv-height inline on the root; an inherited value loses.
    expect(view).toContain('height="100%"')
  })
})
