/**
 * Making a slide self-contained.
 *
 * A saved snapshot has to open on a machine with no access to this app's servers. Every
 * picture therefore has to become a data URL before the slide is serialised: the pptx
 * parts served from http://pptx.localhost, the deck background from deck.localhost, the
 * user's own home assets, and anything the slide's inline style points at.
 *
 * Only http(s), protocol-relative and blob addresses are fetched. A file: URL is refused
 * rather than attempted — a webview cannot read one, and a failed read here would surface
 * as a slide with a hole in it.
 */

/** Minimal fetch shape, so tests can answer without a network. */
export type FetchLike = (
  input: string,
  init?: { signal?: AbortSignal }
) => Promise<{ ok: boolean; status: number; blob: () => Promise<Blob> }>

/** Reads a blob into a data URL. FileReader is what a webview has. */
export type ReadAsDataUrl = (blob: Blob) => Promise<string>

/**
 * Ceiling for one asset.
 *
 * A 40 MP photograph would not survive the final PNG budget either; failing one image
 * with a warning is better than failing the whole snapshot after minutes of work.
 */
export const MAX_ASSET_BYTES = 8 * 1024 * 1024

/** Ceiling for everything inlined into one slide. */
export const MAX_TOTAL_ASSET_BYTES = 24 * 1024 * 1024

export const defaultFetch: FetchLike = (input, init) => fetch(input, init)

export const fileReaderDataUrl: ReadAsDataUrl = (blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(reader.error ?? new Error('读取资源失败'))
    reader.onload = () => {
      const result = reader.result
      if (typeof result === 'string') resolve(result)
      else reject(new Error('读取资源失败'))
    }
    reader.readAsDataURL(blob)
  })

/** Whether an address can and should be turned into a data URL. */
export function isInlinableUrl(url: string): boolean {
  const trimmed = url.trim()
  if (!trimmed || trimmed.startsWith('data:') || trimmed.startsWith('#')) return false
  if (trimmed.startsWith('//')) return true
  return /^(https?:|blob:)/i.test(trimmed)
}

/** Resolve a possibly relative address against the document, without throwing. */
export function resolveAssetUrl(url: string, base?: string): string {
  try {
    return new URL(url, base ?? (typeof location !== 'undefined' ? location.href : undefined)).toString()
  } catch {
    return url
  }
}

export interface AssetOptions {
  fetchImpl?: FetchLike
  readAsDataUrl?: ReadAsDataUrl
  signal?: AbortSignal
  totalBytes?: { value: number }
}

/** Fetch one address and return it as a data URL, or throw with a readable reason. */
export async function fetchAsDataUrl(url: string, options: AssetOptions = {}): Promise<string> {
  const fetchImpl = options.fetchImpl ?? defaultFetch
  const read = options.readAsDataUrl ?? fileReaderDataUrl
  const response = await fetchImpl(url, options.signal ? { signal: options.signal } : undefined)
  if (!response.ok) throw new Error('HTTP ' + response.status)
  const blob = await response.blob()
  if (blob.size > MAX_ASSET_BYTES) throw new Error('资源超过 ' + MAX_ASSET_BYTES + ' 字节')
  const used = options.totalBytes?.value ?? 0
  if (used + blob.size > MAX_TOTAL_ASSET_BYTES) throw new Error('内联资源总量超过上限')
  if (options.totalBytes) options.totalBytes.value = used + blob.size
  return read(blob)
}

/** The url(...) addresses inside a CSS value, in order, without repeats. */
export function cssUrlList(css: string): string[] {
  const found: string[] = []
  const pattern = /url\(\s*(['"]?)([^'")]*)\1\s*\)/g
  let match: RegExpExecArray | null
  while ((match = pattern.exec(css)) !== null) {
    const url = (match[2] ?? '').trim()
    if (url && !found.includes(url)) found.push(url)
  }
  return found
}

/** Replace every url(...) a resolver can answer. Unanswered ones are left alone. */
export function replaceCssUrls(css: string, resolved: ReadonlyMap<string, string>): string {
  const pattern = /url\(\s*(['"]?)([^'")]*)\1\s*\)/g
  return css.replace(pattern, (whole, _quote: string, raw: string) => {
    const url = raw.trim()
    const data = resolved.get(url)
    return data ? 'url("' + data + '")' : whole
  })
}

/** Resolve the addresses in a CSS value, then rewrite it. */
export async function inlineCssUrls(
  css: string,
  resolver: (url: string) => Promise<string | null>
): Promise<string> {
  const urls = cssUrlList(css)
  if (urls.length === 0) return css
  const resolved = new Map<string, string>()
  for (const url of urls) {
    const data = await resolver(url)
    if (data) resolved.set(url, data)
  }
  return replaceCssUrls(css, resolved)
}

export interface InlineContext {
  /** Return a data URL, or null when the address is not something to inline. */
  resolve: (url: string) => Promise<string | null>
}

/**
 * Inline every picture the clone still points at.
 *
 * Runs on the clone only: the live slide keeps its http:// sources, so a failed fetch
 * never leaves the page on screen broken. Failures come back as warnings and the address
 * is left as it was, because a missing picture is a worse outcome than no snapshot.
 */
export async function inlineElementAssets(
  root: Element,
  context: InlineContext
): Promise<string[]> {
  const warnings: string[] = []
  const note = (message: string): void => {
    if (warnings.length < 20) warnings.push(message)
  }

  /**
   * Read a picture the browser already decoded, without asking the network for it again.
   *
   * The image on screen has been loaded, so its pixels are in hand; fetching its address
   * a second time is what produced the "图片没能内联" warning on a slide whose picture was
   * visibly there. A revoking blob: address, an expired protocol response or a relative
   * path that only makes sense to the custom protocol all fail the refetch — and none of
   * them matter if the bitmap is right there.
   */
  const fromDecodedPixels = (element: Element): string | null => {
    if (element.tagName.toLowerCase() !== 'img') return null
    const img = element as HTMLImageElement
    if (!img.complete || img.naturalWidth < 1 || img.naturalHeight < 1) return null
    try {
      const canvas = document.createElement('canvas')
      canvas.width = img.naturalWidth
      canvas.height = img.naturalHeight
      const context2d = canvas.getContext('2d')
      if (!context2d) return null
      context2d.drawImage(img, 0, 0)
      return canvas.toDataURL('image/png')
    } catch {
      // A canvas tainted by a cross-origin picture throws on toDataURL; the fetch path
      // below is then the only way, and it is allowed to fail with a note.
      return null
    }
  }

  const swap = async (attribute: string, element: Element): Promise<void> => {
    const value = element.getAttribute(attribute)
    if (!value || !isInlinableUrl(value)) return
    const decoded = fromDecodedPixels(element)
    if (decoded) {
      element.setAttribute(attribute, decoded)
      element.removeAttribute('crossorigin')
      element.removeAttribute('loading')
      element.removeAttribute('srcset')
      return
    }
    try {
      const data = await context.resolve(resolveAssetUrl(value))
      if (!data) return
      element.setAttribute(attribute, data)
      element.removeAttribute('crossorigin')
      element.removeAttribute('loading')
      if (element.tagName.toLowerCase() === 'img') element.removeAttribute('srcset')
    } catch (error) {
      note('图片没能内联：' + value + '（' + describe(error) + '）')
    }
  }

  for (const image of Array.from(root.querySelectorAll('img'))) {
    await swap('src', image)
  }

  // Inline SVG <image> points at its source through href, and older markup through
  // xlink:href. Both are in the tree because react-pptx emits icon geometry as SVG.
  for (const image of Array.from(root.querySelectorAll('image'))) {
    await swap('href', image)
    await swap('xlink:href', image)
  }

  // The root itself can be the element with a background: querySelectorAll does not
  // include its own node, and the slide frame is exactly where a deck's background lives.
  const styled = [root, ...Array.from(root.querySelectorAll('[style]'))]
  for (const element of styled) {
    const style = element.getAttribute('style') ?? ''
    if (!style.includes('url(')) continue
    try {
      const replaced = await inlineCssUrls(style, async (url) => {
        if (!isInlinableUrl(url)) return null
        try {
          return await context.resolve(resolveAssetUrl(url))
        } catch (error) {
          note('背景图没能内联：' + url + '（' + describe(error) + '）')
          return null
        }
      })
      if (replaced !== style) element.setAttribute('style', replaced)
    } catch (error) {
      note('背景样式没能内联（' + describe(error) + '）')
    }
  }

  return warnings
}

function describe(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error)
}
