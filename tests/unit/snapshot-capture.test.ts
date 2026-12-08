// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import {
  INLINE_PROPERTIES,
  collectFontFamilies,
  fontFaceCss,
  inlineComputedStyles,
  splitFamilies,
  styleTextFor
} from '../../src/renderer/src/lib/slide-snapshot/style'
import {
  buildSnapshotSvg,
  escapeXml,
  prepareSnapshotClone
} from '../../src/renderer/src/lib/slide-snapshot/dom'
import {
  cssUrlList,
  fetchAsDataUrl,
  inlineCssUrls,
  inlineElementAssets,
  isInlinableUrl,
  replaceCssUrls
} from '../../src/renderer/src/lib/slide-snapshot/assets'
import { compositeInk, replayInk } from '../../src/renderer/src/lib/slide-snapshot/ink'
import { captureSlideSnapshot } from '../../src/renderer/src/lib/slide-snapshot/index'
import {
  base64OfPngDataUrl,
  fitSnapshotScale,
  pngByteLength,
  SNAPSHOT_MAX_BYTES,
  SNAPSHOT_MAX_PIXELS
} from '../../src/renderer/src/lib/slide-snapshot/raster'
import type { InkSurface } from '../../src/renderer/src/lib/slide-snapshot/ink'
import type { InkStroke } from '@shared/types'

/**
 * Taking one frame of a slide out of the DOM.
 *
 * Three things here are load bearing and were the reason the module exists at all:
 *
 *   - computed style is copied, because the saved file has none of this app's CSS;
 *   - canvases become pictures, because pixels do not survive cloning;
 *   - the ink overlay is removed from the clone by identity and replayed separately,
 *     because otherwise the ink would be both gone and double-drawn.
 *
 * The rasteriser itself needs a real canvas and is exercised by the app, not here: jsdom
 * has no 2D context, which is also why every pixel-touching collaborator is injectable.
 */

function styleOf(map: Record<string, string>): CSSStyleDeclaration {
  return {
    getPropertyValue: (property: string) => map[property] ?? ''
  } as unknown as CSSStyleDeclaration
}

function readerFor(byTag: Record<string, Record<string, string>>): (element: Element) => CSSStyleDeclaration {
  return (element) => {
    const key = element.getAttribute('data-style') ?? element.tagName.toLowerCase()
    return styleOf(byTag[key] ?? {})
  }
}

describe('computed style becomes an inline style', () => {
  it('writes the properties a slide is drawn from', () => {
    const text = styleTextFor(
      styleOf({
        color: 'rgb(15, 23, 42)',
        'font-family': '"宋体", SimSun',
        'font-size': '32px',
        'background-image': 'url("http://pptx.localhost/d/ppt/media/image1.png")',
        transform: 'translate(12px, -4px)'
      })
    )
    expect(text).toContain('color:rgb(15, 23, 42)')
    expect(text).toContain('font-family:"宋体", SimSun')
    expect(text).toContain('font-size:32px')
    expect(text).toContain('background-image:url("http://pptx.localhost/d/ppt/media/image1.png")')
    expect(text).toContain('transform:translate(12px, -4px)')
    // Nothing to animate: a snapshot is one frame, and a stylesheet on the reader's
    // machine must not be able to start something.
    expect(text).toContain('animation:none')
    expect(text).toContain('transition:none')
  })

  it('never carries an animation or transition value over', () => {
    const text = styleTextFor(
      styleOf({ animation: 'fade 1s infinite', 'animation-name': 'fade', transition: 'all 2s' })
    )
    expect(text).not.toContain('fade')
    expect(text).not.toContain('all 2s')
  })

  it('covers the property list without duplicates', () => {
    const unique = new Set(INLINE_PROPERTIES)
    expect(unique.size).toBe(INLINE_PROPERTIES.length)
    for (const required of ['display', 'font-family', 'background-image', 'transform', 'fill']) {
      expect(unique.has(required)).toBe(true)
    }
  })

  it('walks the whole tree, not just the first level', () => {
    const root = document.createElement('div')
    root.innerHTML = '<div><span data-style="a">文字</span><em data-style="b">x</em></div>'
    const clone = root.cloneNode(true) as HTMLElement
    const written = inlineComputedStyles(root, clone, readerFor({
      div: { color: 'rgb(0, 0, 0)' },
      a: { 'font-weight': '700' },
      b: { 'font-style': 'italic' }
    }))
    expect(written).toBe(4)
    expect(clone.getAttribute('style')).toContain('color:rgb(0, 0, 0)')
    const span = clone.querySelector('span')
    expect(span?.getAttribute('style')).toContain('font-weight:700')
    expect(clone.querySelector('em')?.getAttribute('style')).toContain('font-style:italic')
  })
})

describe('the fonts a slide used', () => {
  it('collects the families in first-seen order and drops generic keywords', () => {
    const root = document.createElement('div')
    root.innerHTML = '<p data-style="a">x</p><span data-style="b">y</span>'
    const families = collectFontFamilies(root, readerFor({
      div: { 'font-family': '"宋体", SimSun, sans-serif' },
      a: { 'font-family': '"宋体", SimSun, sans-serif' },
      b: { 'font-family': '"黑体", Microsoft YaHei, serif' }
    }))
    expect(families).toEqual(['宋体', 'SimSun', '黑体', 'Microsoft YaHei'])
  })

  it('splits a list without being fooled by quotes or keywords', () => {
    expect(splitFamilies('"Times New Roman", \'仿宋\', sans-serif')).toEqual([
      'Times New Roman',
      '仿宋'
    ])
    expect(splitFamilies('inherit')).toEqual([])
    expect(splitFamilies('')).toEqual([])
  })

  it('names each family and its Windows alias so a local font resolves', () => {
    const css = fontFaceCss(['宋体', 'Times New Roman'])
    expect(css).toContain('@font-face{font-family:"宋体";src:local("宋体"), local("SimSun");}')
    expect(css).toContain('@font-face{font-family:"Times New Roman";src:local("Times New Roman");}')
  })
})

describe('cloning the slide frame', () => {
  function frame(): HTMLElement {
    const root = document.createElement('div')
    root.innerHTML = [
      '<div class="shape"><img src="http://pptx.localhost/d/ppt/media/image1.png" srcset="a 2x"></div>',
      '<canvas class="ink-layer" width="4" height="4"></canvas>',
      '<div class="eraser-cursor"></div>',
      '<div class="palm-cursor"></div>',
      '<script>window.bad = 1</script>',
      '<video poster="http://pptx.localhost/d/ppt/media/poster.png"></video>',
      '<canvas id="pdf-page" width="10" height="10"></canvas>',
      '<div data-snapshot-exclude>内部控件</div>'
    ].join('')
    return root
  }

  it('drops the ink overlay, scripts and interface, and keeps the slide', () => {
    const root = frame()
    const prepared = prepareSnapshotClone(root, {
      readStyle: readerFor({}),
      canvasDataUrl: () => 'data:image/png;base64,AAA'
    })
    expect(prepared.clone.querySelector('canvas.ink-layer')).toBeNull()
    expect(prepared.clone.querySelector('.eraser-cursor')).toBeNull()
    expect(prepared.clone.querySelector('.palm-cursor')).toBeNull()
    expect(prepared.clone.querySelector('script')).toBeNull()
    expect(prepared.clone.querySelector('[data-snapshot-exclude]')).toBeNull()
    expect(prepared.removed).toBeGreaterThanOrEqual(5)
    // The live tree is untouched: a failed capture must not damage what is on screen.
    expect(root.querySelector('canvas.ink-layer')).not.toBeNull()
    expect(root.querySelector('script')).not.toBeNull()
  })

  it('turns the PDF page canvas into a picture and keeps its size', () => {
    const root = frame()
    const prepared = prepareSnapshotClone(root, {
      readStyle: readerFor({}),
      canvasDataUrl: () => 'data:image/png;base64,AAA'
    })
    expect(prepared.canvases).toBe(1)
    const picture = prepared.clone.querySelector<HTMLImageElement>('#pdf-page')
    expect(picture?.tagName).toBe('IMG')
    expect(picture?.getAttribute('src')).toBe('data:image/png;base64,AAA')
  })

  it('keeps a video as its poster picture rather than a hole', () => {
    const root = frame()
    const prepared = prepareSnapshotClone(root, {
      readStyle: readerFor({}),
      canvasDataUrl: () => 'data:image/png;base64,AAA'
    })
    expect(prepared.clone.querySelector('video')).toBeNull()
    const poster = Array.from(prepared.clone.querySelectorAll('img')).some(
      (image) => image.getAttribute('src') === 'http://pptx.localhost/d/ppt/media/poster.png'
    )
    expect(poster).toBe(true)
  })

  it('strips an ink canvas even when the caller does not name it', () => {
    const root = frame()
    const ink = root.querySelector('canvas.ink-layer') as HTMLCanvasElement
    const prepared = prepareSnapshotClone(root, {
      inkLayer: ink,
      readStyle: readerFor({}),
      canvasDataUrl: () => 'data:image/png;base64,AAA'
    })
    expect(prepared.clone.querySelector('canvas')).toBeNull()
  })
})

describe('the SVG the rasteriser consumes', () => {
  it('wraps the clone in a foreignObject with its own size and background', () => {
    const clone = document.createElement('div')
    clone.innerHTML = '<span>洛映 & 课堂</span>'
    const svg = buildSnapshotSvg(clone, { cssWidth: 960, cssHeight: 540, fontCss: '@font-face{}' })
    expect(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"')).toBe(true)
    expect(svg).toContain('width="960" height="540"')
    expect(svg).toContain('viewBox="0 0 960 540"')
    expect(svg).toContain('<foreignObject x="0" y="0" width="100%" height="100%">')
    expect(svg).toContain('xmlns="http://www.w3.org/1999/xhtml"')
    expect(svg).toContain('@font-face{}')
    // Well-formed XML, because an SVG data URL is parsed as XML and one bare ampersand
    // would lose the whole picture.
    expect(svg).toContain('洛映 &amp; 课堂')
  })

  it('produces XML a parser accepts, which is what an image data URL needs', () => {
    const clone = document.createElement('div')
    clone.innerHTML = '<p style="color:red">a &amp; b</p><img src="data:image/png;base64,AAA">'
    const svg = buildSnapshotSvg(clone, { cssWidth: 960, cssHeight: 540 })
    const parsed = new DOMParser().parseFromString(svg, 'image/svg+xml')
    expect(parsed.querySelector('parsererror')).toBeNull()
    expect(parsed.documentElement.tagName).toBe('svg')
    expect(parsed.getElementsByTagName('foreignObject')).toHaveLength(1)
    // The picture travels as a data URL, so the rasterised canvas stays untainted and
    // toDataURL can actually produce the PNG.
    expect(parsed.getElementsByTagName('img')).toHaveLength(1)
  })

  it('escapes text and attributes for XML', () => {
    expect(escapeXml('<a href="x">&\'</a>')).toBe(
      '&lt;a href=&quot;x&quot;&gt;&amp;&apos;&lt;/a&gt;'
    )
    // A control character cannot be represented in XML 1.0 at all.
    expect(escapeXml('a\u0000b\u0007c\td')).toBe('abc\td')
  })
})

describe('inlining every picture', () => {
  const resolver = async (url: string): Promise<string | null> =>
    url.endsWith('.png') ? 'data:image/png;base64,RESOLVED' : null

  it('knows what can be fetched and what cannot', () => {
    expect(isInlinableUrl('http://pptx.localhost/d/ppt/media/image1.png')).toBe(true)
    expect(isInlinableUrl('https://example.com/a.png')).toBe(true)
    expect(isInlinableUrl('//cdn.example.com/a.png')).toBe(true)
    expect(isInlinableUrl('blob:http://localhost/abc')).toBe(true)
    // Already inline, a fragment, or a local file the webview cannot read.
    expect(isInlinableUrl('data:image/png;base64,AAA')).toBe(false)
    expect(isInlinableUrl('#gradient')).toBe(false)
    expect(isInlinableUrl('file:///C:/decks/a.png')).toBe(false)
    expect(isInlinableUrl('javascript:alert(1)')).toBe(false)
  })

  it('turns an image source into a data URL and drops the alternatives', async () => {
    const root = document.createElement('div')
    root.innerHTML =
      '<img src="http://pptx.localhost/d/ppt/media/image1.png" srcset="a 2x" crossorigin="anonymous">'
    const warnings = await inlineElementAssets(root, { resolve: resolver })
    const image = root.querySelector('img') as HTMLImageElement
    expect(image.getAttribute('src')).toBe('data:image/png;base64,RESOLVED')
    expect(image.hasAttribute('srcset')).toBe(false)
    expect(image.hasAttribute('crossorigin')).toBe(false)
    expect(warnings).toEqual([])
  })

  it('inlines a background image written into the style attribute', async () => {
    const root = document.createElement('div')
    root.setAttribute('style', 'background-image:url("http://pptx.localhost/d/ppt/media/bg.png")')
    root.innerHTML = '<span>x</span>'
    await inlineElementAssets(root, { resolve: resolver })
    expect(root.getAttribute('style')).toContain('url("data:image/png;base64,RESOLVED")')
  })

  it('leaves a picture that cannot be fetched alone, and says why', async () => {
    const root = document.createElement('div')
    root.innerHTML = '<img src="http://pptx.localhost/d/ppt/media/missing.png">'
    const warnings = await inlineElementAssets(root, {
      resolve: async () => {
        throw new Error('HTTP 404')
      }
    })
    expect((root.querySelector('img') as HTMLImageElement).getAttribute('src')).toBe(
      'http://pptx.localhost/d/ppt/media/missing.png'
    )
    expect(warnings[0]).toContain('HTTP 404')
  })

  it('reads and rewrites url() values in a CSS string', async () => {
    const css = 'background-image:url("a.png"), url(\'b.png\'), linear-gradient(#fff, #000)'
    expect(cssUrlList(css)).toEqual(['a.png', 'b.png'])
    const rewritten = replaceCssUrls(css, new Map([['a.png', 'data:image/png;base64,A']]))
    expect(rewritten).toContain('url("data:image/png;base64,A")')
    expect(rewritten).toContain("url('b.png')")
    const all = await inlineCssUrls(css, async (url) => 'data:x/' + url)
    expect(all).toContain('data:x/a.png')
    expect(all).toContain('data:x/b.png')
  })

  it('refuses an asset over its own byte budget', async () => {
    const blob = { size: 9 * 1024 * 1024 } as Blob
    const fetchImpl = async () => ({ ok: true, status: 200, blob: async () => blob })
    await expect(
      fetchAsDataUrl('http://pptx.localhost/huge.png', {
        fetchImpl,
        readAsDataUrl: async () => 'data:x'
      })
    ).rejects.toThrow(/字节/)
  })

  it('reports an HTTP failure instead of inlining an error page', async () => {
    const fetchImpl = async () => ({ ok: false, status: 500, blob: async () => ({ size: 0 }) as Blob })
    await expect(
      fetchAsDataUrl('http://pptx.localhost/a.png', { fetchImpl, readAsDataUrl: async () => '' })
    ).rejects.toThrow('HTTP 500')
  })

  it('stops at the total budget rather than filling memory', async () => {
    const blob = { size: 6 * 1024 * 1024 } as Blob
    const fetchImpl = async () => ({ ok: true, status: 200, blob: async () => blob })
    const totalBytes = { value: 0 }
    const options = {
      fetchImpl,
      readAsDataUrl: async () => 'data:x',
      totalBytes
    }
    await fetchAsDataUrl('http://pptx.localhost/1.png', options)
    await fetchAsDataUrl('http://pptx.localhost/2.png', options)
    await fetchAsDataUrl('http://pptx.localhost/3.png', options)
    await fetchAsDataUrl('http://pptx.localhost/4.png', options)
    await expect(fetchAsDataUrl('http://pptx.localhost/5.png', options)).rejects.toThrow(/总量/)
  })
})

describe('replaying the ink', () => {
  interface Recording {
    surface: InkSurface
    ops: string[]
  }

  function recording(width = 100, height = 50): Recording {
    const ops: string[] = []
    const stack: string[] = []
    let composite = 'source-over'
    const context = {
      lineCap: 'butt',
      lineJoin: 'miter',
      strokeStyle: '',
      fillStyle: '',
      lineWidth: 0,
      get globalCompositeOperation(): string {
        return composite
      },
      set globalCompositeOperation(value: string) {
        composite = value
      },
      save: () => stack.push(composite),
      restore: () => {
        composite = stack.pop() ?? 'source-over'
      },
      beginPath: () => undefined,
      moveTo: () => undefined,
      lineTo: () => undefined,
      arc: () => undefined,
      fill: () => ops.push('fill:' + composite),
      stroke: () => ops.push('stroke:' + composite),
      clearRect: () => ops.push('clear')
    }
    const surface: InkSurface = {
      width,
      height,
      getContext: () => context as unknown as CanvasRenderingContext2D
    }
    return { surface, ops }
  }

  function stroke(over: Partial<InkStroke> = {}): InkStroke {
    return { tool: 'pen', color: '#e11d48', width: 3, points: [0.1, 0.2, 0.4, 0.5, 0.6, 0.7], ...over }
  }

  it('paints onto a transparent canvas of its own', () => {
    const { surface, ops } = recording()
    const ink = replayInk([stroke()], 100, 50, 1, () => surface)
    expect(ink).toBe(surface)
    expect(ops[0]).toBe('clear')
    expect(ops).toContain('stroke:source-over')
  })

  it('lets the eraser erase ink only, never the slide underneath', () => {
    const { surface, ops } = recording()
    replayInk([stroke(), stroke({ tool: 'eraser', color: '#000000' })], 100, 50, 1, () => surface)
    // destination-out on the ink canvas removes ink pixels; the slide is composited
    // afterwards, so an eraser stroke cannot punch a hole through the picture.
    expect(ops).toContain('stroke:destination-out')
    expect(ops.filter((op) => op === 'stroke:source-over')).toHaveLength(1)
  })

  it('draws a single point as a dot instead of nothing', () => {
    const { surface, ops } = recording()
    replayInk([stroke({ points: [0.5, 0.5] })], 100, 50, 2, () => surface)
    expect(ops.some((op) => op.startsWith('fill:'))).toBe(true)
  })

  it('does no work when there is no ink, and reports a host that cannot draw', () => {
    expect(replayInk([], 100, 50, 1, () => recording().surface)).toBeNull()
    const blind: InkSurface = { width: 10, height: 10, getContext: () => null }
    expect(replayInk([stroke()], 100, 50, 1, () => blind)).toBeNull()
  })

  it('composites the ink over the finished slide', () => {
    const drawn: unknown[] = []
    const target = {
      width: 100,
      height: 50,
      getContext: () => ({ drawImage: (...args: unknown[]) => drawn.push(args) }) as unknown as CanvasRenderingContext2D
    }
    const ink = recording().surface
    expect(compositeInk(target, ink)).toBe(true)
    expect(drawn[0]).toEqual([ink, 0, 0])
    expect(compositeInk({ width: 1, height: 1, getContext: () => null }, ink)).toBe(false)
  })
})

describe('the picture budget', () => {
  it('renders at 2x when the slide is small enough', () => {
    expect(fitSnapshotScale(960, 540)).toBe(2)
  })

  it('fits a long edge inside the limit', () => {
    const scale = fitSnapshotScale(8000, 4500)
    expect(Math.round(8000 * scale)).toBeLessThanOrEqual(4096)
    expect(scale).toBeLessThan(0.6)
  })

  it('fits the pixel budget too, which is the tighter one for a square slide', () => {
    const scale = fitSnapshotScale(4000, 4000)
    expect(4000 * scale * 4000 * scale).toBeLessThanOrEqual(SNAPSHOT_MAX_PIXELS)
  })

  it('refuses a slide that has not been measured', () => {
    expect(() => fitSnapshotScale(0, 0)).toThrow()
  })

  it('counts the bytes a base64 payload stands for', () => {
    expect(pngByteLength('YWJj')).toBe(3)
    expect(pngByteLength('YWI=')).toBe(2)
    expect(pngByteLength('YQ==')).toBe(1)
    expect(pngByteLength('')).toBe(0)
    expect(SNAPSHOT_MAX_BYTES).toBe(32 * 1024 * 1024)
  })

  it('takes the base64 part of a canvas URL and nothing else', () => {
    expect(base64OfPngDataUrl('data:image/png;base64,AAAA')).toBe('AAAA')
    expect(() => base64OfPngDataUrl('data:image/jpeg;base64,AAAA')).toThrow()
  })
})

describe('capturing one slide end to end', () => {
  interface FakeContext {
    lineCap: string
    lineJoin: string
    strokeStyle: string
    fillStyle: string
    lineWidth: number
    globalCompositeOperation: string
    save: () => void
    restore: () => void
    beginPath: () => void
    moveTo: (x: number, y: number) => void
    lineTo: (x: number, y: number) => void
    arc: (...args: unknown[]) => void
    fill: () => void
    stroke: () => void
    clearRect: (x: number, y: number, w: number, h: number) => void
    drawImage: (...args: unknown[]) => void
  }

  function fakeCanvas(width: number, height: number): {
    canvas: HTMLCanvasElement
    drawn: unknown[][]
    clears: number
  } {
    const drawn: unknown[][] = []
    let clears = 0
    const context: FakeContext = {
      // The ink replay uses the shared stroke kernel, so the fake has to answer the
      // whole path API, not just the two calls the rasteriser makes.
      lineCap: 'butt',
      lineJoin: 'miter',
      strokeStyle: '',
      fillStyle: '',
      lineWidth: 0,
      globalCompositeOperation: 'source-over',
      save: () => undefined,
      restore: () => undefined,
      beginPath: () => undefined,
      moveTo: () => undefined,
      lineTo: () => undefined,
      arc: () => undefined,
      fill: () => undefined,
      stroke: () => undefined,
      clearRect: () => {
        clears += 1
      },
      drawImage: (...args: unknown[]) => drawn.push(args)
    }
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    canvas.getContext = (() => context as unknown as CanvasRenderingContext2D) as never
    return { canvas, drawn, clears }
  }

  function slide(): HTMLElement {
    const root = document.createElement('div')
    root.innerHTML = '<p style="color:red">标题</p><canvas class="ink-layer"></canvas>'
    const rect = { x: 0, y: 0, width: 960, height: 540, top: 0, left: 0, right: 960, bottom: 540 }
    root.getBoundingClientRect = () => rect as DOMRect
    return root
  }

  function state(): {
    tab: string
    deck: string
    page: number
    pageCount: number
    step: number
    triggerProgress: Record<string, number>
    transform: Record<string, { x: number; y: number }>
    strokes: InkStroke[]
  } {
    return {
      tab: '洛映',
      deck: '第2课时 DNA 的结构.pptx',
      page: 34,
      pageCount: 52,
      step: 1,
      triggerProgress: {},
      transform: {},
      strokes: [{ tool: 'pen', color: '#e11d48', width: 3, points: [0.1, 0.1, 0.2, 0.2] }]
    }
  }

  it('runs clone, inline, rasterise and ink in one pass', async () => {
    const root = slide()
    const raster = fakeCanvas(0, 0)
    const ink = fakeCanvas(0, 0)
    const snapshot = await captureSlideSnapshot({
      root,
      state: state(),
      targets: {
        createCanvas: (width, height) => {
          raster.canvas.width = width
          raster.canvas.height = height
          return raster.canvas
        },
        loadImage: async () => ({}) as HTMLImageElement,
        readCanvas: () => 'data:image/png;base64,QUJD'
      },
      createInkSurface: (width, height) => {
        ink.canvas.width = width
        ink.canvas.height = height
        return ink.canvas
      }
    })
    expect(snapshot.pngBase64).toBe('QUJD')
    expect(snapshot.byteLength).toBe(3)
    expect(snapshot.width).toBe(1920)
    expect(snapshot.height).toBe(1080)
    expect(snapshot.state.page).toBe(34)
    // The slide is drawn once, then the replayed ink is drawn over it.
    expect(raster.drawn).toHaveLength(2)
    expect(ink.drawn.length).toBe(0)
    expect(snapshot.warnings).toEqual([])
  })

  it('cancels when the page turned between reading the state and cloning it', async () => {
    const root = slide()
    const live = state()
    const originalRect = root.getBoundingClientRect.bind(root)
    root.getBoundingClientRect = () => {
      // The presenter clicked next while the snapshot was starting.
      live.page = 35
      return originalRect()
    }
    await expect(
      captureSlideSnapshot({
        root,
        state: live,
        targets: {
          createCanvas: () => fakeCanvas(0, 0).canvas,
          loadImage: async () => ({}) as HTMLImageElement,
          readCanvas: () => 'data:image/png;base64,QUJD'
        }
      })
    ).rejects.toThrow(/页码/)
  })

  it('says so when the slide has not been laid out yet', async () => {
    const root = document.createElement('div')
    root.getBoundingClientRect = () => ({ width: 0, height: 0 }) as DOMRect
    await expect(captureSlideSnapshot({ root, state: state() })).rejects.toThrow(/绘制完成/)
  })

  it('stops when the user cancels the share', async () => {
    const controller = new AbortController()
    controller.abort()
    await expect(
      captureSlideSnapshot({ root: slide(), state: state(), signal: controller.signal })
    ).rejects.toThrow(/取消/)
  })
})
