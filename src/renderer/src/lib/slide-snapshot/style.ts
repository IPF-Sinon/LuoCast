/**
 * Turning a live slide into one that carries its own appearance.
 *
 * The saved file has to look the same on a machine that has none of this app's
 * stylesheets. Computed style is the only honest source for that: it is what the
 * browser actually painted with, including inherited values, the animation frame the
 * element is at, and the font stack the deck asked for.
 *
 * The allow-list is deliberately explicit. Copying `cssText` of every computed style
 * would pin a few hundred properties per element — several megabytes of SVG for one
 * slide, and dead values such as `content: normal` that override nothing. Every name
 * here was added because something in a slide depends on it.
 */

/** Read the resolved style of an element. Injected so tests do not need a browser. */
export type StyleReader = (element: Element) => CSSStyleDeclaration

export const defaultStyleReader: StyleReader = (element) => window.getComputedStyle(element)

/**
 * The properties a slide is drawn from.
 *
 * Animation and transition names are deliberately absent: a snapshot is one frame, and
 * a replayed animation would move it to a different one. They are also written as
 * `none` on every element, because a stylesheet the reader's machine supplies could
 * otherwise start one.
 */
export const INLINE_PROPERTIES: readonly string[] = [
  // Box and stacking.
  'display', 'position', 'top', 'right', 'bottom', 'left', 'z-index',
  'box-sizing', 'width', 'height', 'min-width', 'min-height', 'max-width', 'max-height',
  'margin-top', 'margin-right', 'margin-bottom', 'margin-left',
  'padding-top', 'padding-right', 'padding-bottom', 'padding-left',
  'float', 'clear', 'overflow', 'overflow-x', 'overflow-y',
  // Borders and corners.
  'border-top-width', 'border-right-width', 'border-bottom-width', 'border-left-width',
  'border-top-style', 'border-right-style', 'border-bottom-style', 'border-left-style',
  'border-top-color', 'border-right-color', 'border-bottom-color', 'border-left-color',
  'border-top-left-radius', 'border-top-right-radius',
  'border-bottom-right-radius', 'border-bottom-left-radius',
  'outline-width', 'outline-style', 'outline-color',
  // Paint.
  'color', 'background-color', 'background-image', 'background-size',
  'background-position', 'background-repeat', 'background-origin', 'background-clip',
  'box-shadow', 'opacity', 'visibility', 'filter', 'mix-blend-mode', 'isolation',
  // Text.
  'font-family', 'font-size', 'font-weight', 'font-style', 'font-variant',
  'font-feature-settings', 'font-stretch', 'line-height', 'letter-spacing', 'word-spacing',
  'text-align', 'text-align-last', 'text-indent', 'text-transform', 'text-shadow',
  'text-decoration-line', 'text-decoration-color', 'text-decoration-style',
  'text-decoration-thickness', 'text-overflow', 'white-space', 'word-break',
  'overflow-wrap', 'word-wrap', 'hyphens', 'vertical-align', 'writing-mode',
  'direction', 'unicode-bidi',
  // Lists and tables.
  'list-style-type', 'list-style-position', 'list-style-image',
  'table-layout', 'border-collapse', 'border-spacing', 'caption-side', 'empty-cells',
  // Flex and grid, which the sheet and the reading column are built from.
  'flex-direction', 'flex-wrap', 'flex-grow', 'flex-shrink', 'flex-basis',
  'justify-content', 'align-items', 'align-self', 'align-content',
  'gap', 'row-gap', 'column-gap', 'order',
  'grid-template-columns', 'grid-template-rows', 'grid-auto-flow', 'grid-column', 'grid-row',
  // Replaced content and geometry.
  'object-fit', 'object-position', 'aspect-ratio',
  'transform', 'transform-origin', 'transform-style', 'perspective', 'backface-visibility',
  'clip-path',
  // Inline SVG shapes, which react-pptx emits for geometry.
  'fill', 'fill-opacity', 'fill-rule', 'stroke', 'stroke-width', 'stroke-opacity',
  'stroke-dasharray', 'stroke-linecap', 'stroke-linejoin', 'paint-order', 'vector-effect'
]

/** Properties that must never be carried over, whatever the source says. */
export const ANIMATION_PROPERTIES: readonly string[] = [
  'animation', 'animation-name', 'animation-duration', 'animation-delay',
  'animation-iteration-count', 'animation-direction', 'animation-fill-mode',
  'animation-play-state', 'animation-timing-function',
  'transition', 'transition-property', 'transition-duration', 'transition-delay',
  'transition-timing-function', 'will-change'
]

/** Build the `style` attribute text for one element. */
export function styleTextFor(style: CSSStyleDeclaration): string {
  const parts: string[] = []
  for (const property of INLINE_PROPERTIES) {
    const value = style.getPropertyValue(property)
    if (!value) continue
    parts.push(property + ':' + value)
  }
  for (const property of ANIMATION_PROPERTIES) {
    parts.push(property + ':none')
  }
  return parts.join(';')
}

/**
 * Copy computed style from every element of `source` onto the same element of `clone`.
 *
 * Walks both trees in parallel by child index, which is exact because the clone was made
 * with cloneNode(true) and nothing has been restructured yet. Returns how many elements
 * were written, so a caller can tell "nothing was styled" from "the allow-list matched
 * nothing".
 */
export function inlineComputedStyles(
  source: Element,
  clone: Element,
  read: StyleReader = defaultStyleReader
): number {
  let written = 0
  const visit = (src: Element, dst: Element): void => {
    dst.setAttribute('style', styleTextFor(read(src)))
    written += 1
    const srcChildren = src.children
    const dstChildren = dst.children
    const count = Math.min(srcChildren.length, dstChildren.length)
    for (let i = 0; i < count; i += 1) {
      const child = dstChildren[i]
      const sourceChild = srcChildren[i]
      if (child && sourceChild) visit(sourceChild, child)
    }
  }
  visit(source, clone)
  return written
}

/** Families a slide actually uses, in first-seen order. */
export function collectFontFamilies(root: Element, read: StyleReader = defaultStyleReader): string[] {
  const seen = new Set<string>()
  const families: string[] = []
  const visit = (element: Element): void => {
    for (const raw of splitFamilies(read(element).getPropertyValue('font-family'))) {
      const key = raw.toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      families.push(raw)
    }
    for (const child of element.children) visit(child)
  }
  visit(root)
  return families
}

/** Split a CSS font-family list into names, dropping generic keywords. */
export function splitFamilies(list: string): string[] {
  const generic = new Set([
    'serif', 'sans-serif', 'monospace', 'cursive', 'fantasy',
    'system-ui', 'ui-serif', 'ui-sans-serif', 'ui-monospace', 'ui-rounded',
    'math', 'emoji', 'fangsong', '-apple-system', 'blinkmacsystemfont'
  ])
  const out: string[] = []
  for (const part of list.split(',')) {
    const name = unquote(part.trim())
    if (!name) continue
    if (generic.has(name.toLowerCase())) continue
    if (/^(inherit|initial|unset|revert)$/i.test(name)) continue
    out.push(name)
  }
  return out
}

function unquote(text: string): string {
  if (text.length >= 2) {
    const first = text[0]
    const last = text[text.length - 1]
    if ((first === '"' || first === "'") && first === last) return text.slice(1, -1)
  }
  return text
}

/**
 * Windows names for the Chinese families decks use, so a `local()` source resolves.
 *
 * A browser will not hand back the bytes of a font it has loaded, so the only way to
 * carry a font into a saved file is to name it. These aliases are the PostScript and
 * family names fonts are registered under on Windows, which is the platform this app
 * ships on. A machine without the font falls through to the next family in the copied
 * stack, exactly as it would on screen.
 */
const LOCAL_ALIASES: Readonly<Record<string, readonly string[]>> = {
  宋体: ['SimSun'],
  黑体: ['SimHei'],
  微软雅黑: ['Microsoft YaHei'],
  楷体: ['KaiTi', 'STKaiti'],
  仿宋: ['FangSong', 'STFangsong'],
  等线: ['DengXian'],
  新宋体: ['NSimSun'],
  方正中等线简体: ['FZ_ZhongDengXian-Z07S'],
  'Times New Roman': ['Times New Roman'],
  Arial: ['Arial'],
  'Segoe UI': ['Segoe UI'],
  'Microsoft YaHei': ['Microsoft YaHei']
}

/** `@font-face` rules that name the local fonts a slide was drawn with. */
export function fontFaceCss(families: readonly string[]): string {
  const rules: string[] = []
  for (const family of families) {
    const sources = [family, ...(LOCAL_ALIASES[family] ?? [])]
    const unique = Array.from(new Set(sources))
    const src = unique.map((name) => `local("${cssString(name)}")`).join(', ')
    rules.push(`@font-face{font-family:"${cssString(family)}";src:${src};}`)
  }
  return rules.join('\n')
}

/** Escape a name for use inside a double-quoted CSS string. */
export function cssString(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/[\r\n]/g, ' ')
}
