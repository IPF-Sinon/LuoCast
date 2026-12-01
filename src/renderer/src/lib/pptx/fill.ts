/**
 * Paint, colour and geometry resolution for OOXML shapes.
 *
 * These are the pieces every element type shares: reading a colour that may be a
 * literal, a theme slot or a preset, resolving a fill of any of the four kinds, and
 * turning preset geometry names into something the renderer can draw.
 */

import type { ArrowDirection, ArrowHead, Border, Paint, ShapeGeometry } from './types'
import { applyLum, applyTint, type Theme } from './theme'
import { attr, attrBool, attrNum, child, children, descendants, first, localName } from './xml'

/** EMU per CSS pixel at 96 DPI. */
export const EMU_PER_PX = 914400 / 96

export function emu(value: number): number {
  return value / EMU_PER_PX
}

/** Theme slots a colour element may reference. */
const THEME_SLOTS = new Set([
  'dk1', 'lt1', 'dk2', 'lt2',
  'accent1', 'accent2', 'accent3', 'accent4', 'accent5', 'accent6',
  'hlink', 'folHlink', 'bg1', 'tx1', 'bg2', 'tx2',
  'phClr'
])

/** Preset colour names OOXML allows, mapped to their values. */
const PRESET_COLORS: Record<string, string> = {
  black: '#000000',
  white: '#ffffff',
  red: '#ff0000',
  green: '#008000',
  blue: '#0000ff',
  yellow: '#ffff00',
  cyan: '#00ffff',
  magenta: '#ff00ff',
  gray: '#808080',
  grey: '#808080',
  darkGray: '#a9a9a9',
  lightGray: '#d3d3d3',
  orange: '#ffa500',
  purple: '#800080',
  brown: '#a52a2a',
  pink: '#ffc0cb'
}

/**
 * Apply the colour transforms OOXML allows on any colour element.
 *
 * These are child elements of the colour, not of a particular kind of colour:
 * <a:sysClr lastClr="FFFFFF"><a:lumMod val="75000"/></a:sysClr> means "white, darkened
 * to 75%". Running them only for schemeClr left every other kind at its literal value,
 * so that example rendered as pure white on a white button and the button vanished.
 *
 * Order matters and follows the format: luminance first, then tint or shade.
 */
function applyColorTransforms(node: Element, base: string): string {
  const lumMod = attrNum(first(node, 'lumMod'), 'val', NaN)
  const lumOff = attrNum(first(node, 'lumOff'), 'val', NaN)
  const tint = attrNum(first(node, 'tint'), 'val', NaN)
  const shade = attrNum(first(node, 'shade'), 'val', NaN)

  let out = base
  if (!Number.isNaN(lumMod) || !Number.isNaN(lumOff)) {
    out = applyLum(
      out,
      Number.isNaN(lumMod) ? undefined : lumMod / 100000,
      Number.isNaN(lumOff) ? undefined : lumOff / 100000
    )
  }
  if (!Number.isNaN(tint)) out = applyTint(out, tint / 100000)
  if (!Number.isNaN(shade)) out = applyTint(out, undefined, shade / 100000)
  return out
}

/**
 * The literal colour of a colour element, before any transform.
 *
 * Returns null when the element names a colour that cannot be resolved, which is the
 * signal to stop rather than to fall through to a transform on nothing.
 */
function baseColorOf(node: Element, theme: Theme, placeholder?: string): string | null {
  const name = localName(node)

  if (name === 'srgbClr') return '#' + (attr(node, 'val') ?? '000000').toLowerCase()

  if (name === 'schemeClr') {
    const slot = attr(node, 'val') ?? ''
    if (slot === 'phClr') return placeholder ?? null
    return (
      (theme.colors as unknown as Record<string, string>)[slot] ??
      (THEME_SLOTS.has(slot) ? theme.colors.accent1 : null)
    )
  }

  if (name === 'prstClr') {
    const preset = attr(node, 'val') ?? ''
    return PRESET_COLORS[preset] ?? null
  }

  if (name === 'sysClr') {
    const last = attr(node, 'lastClr')
    if (last) return '#' + last.toLowerCase()
    return attr(node, 'val') === 'window' ? '#ffffff' : '#000000'
  }

  return null
}

/**
 * Resolve a colour element (srgbClr, schemeClr, prstClr, sysClr) to a hex string.
 * `placeholder` is the colour a phClr reference resolves to.
 *
 * Every kind of colour goes through the same transform step. A colour element carries
 * its own lumMod / lumOff / tint / shade children whatever its type, and a renderer that
 * honoured them for one type only would draw the others at the wrong shade.
 */
export function resolveColor(
  node: Element | null,
  theme: Theme,
  placeholder?: string
): string | null {
  if (!node) return null
  const base = baseColorOf(node, theme, placeholder)
  if (base === null) return null
  return applyColorTransforms(node, base)
}

/** Find the colour child of a container and resolve it. */
function colorIn(container: Element | null, theme: Theme, placeholder?: string): string | null {
  if (!container) return null
  const list = container.childNodes
  for (let i = 0; i < list.length; i++) {
    const el = list[i] as Element
    if (el.nodeType !== 1) continue
    const name = localName(el)
    if (name === 'srgbClr' || name === 'schemeClr' || name === 'prstClr' || name === 'sysClr') {
      return resolveColor(el, theme, placeholder)
    }
  }
  return null
}

/** Read the alpha of a colour element, as a 0..1 multiplier. */
function alphaIn(container: Element | null): number | undefined {
  if (!container) return undefined
  const alpha = first(container, 'alpha')
  if (!alpha) return undefined
  const value = attrNum(alpha, 'val', 100000)
  return value / 100000
}

/**
 * Read the colours a shape's <p:style> names.
 *
 * A shape's appearance is often stated entirely by reference: <a:lnRef idx="1">
 * <a:schemeClr val="accent1"/> says "the accent1 theme colour". The reference carries
 * the actual colour element as its child, so the colour is recoverable without any
 * theme-index table. idx="0" means "no fill / no line" and is skipped.
 */
export function resolveStyleColors(
  style: Element | null,
  theme: Theme
): { stroke?: string; fill?: string } {
  if (!style) return {}
  const out: { stroke?: string; fill?: string } = {}

  const lnRef = child(style, 'lnRef')
  if (lnRef && (attr(lnRef, 'idx') ?? '0') !== '0') {
    out.stroke = colorIn(lnRef, theme) ?? undefined
  }

  const fillRef = child(style, 'fillRef')
  if (fillRef && (attr(fillRef, 'idx') ?? '0') !== '0') {
    out.fill = colorIn(fillRef, theme) ?? undefined
  }

  return out
}

/**
 * Resolve a fill container (spPr, bgPr, tcPr) into a Paint.
 * Returns undefined when the element declares no fill at all, which means inherit.
 */
export function resolveFill(
  container: Element | null,
  theme: Theme,
  placeholder?: string,
  imageResolver?: (relId: string) => string | null,
  /**
   * Colour from <p:style><a:fillRef>, used when the container declares no fill.
   *
   * A plain text box must not take it: fillRef on a txBox would paint a rectangle
   * behind text that PowerPoint draws with no background at all.
   */
  styleFill?: string
): Paint | undefined {
  if (!container) return styleFill ? { kind: 'solid', color: styleFill } : undefined

  const noFill = child(container, 'noFill')
  if (noFill) return { kind: 'none' }

  const solid = child(container, 'solidFill')
  if (solid) {
    const color = colorIn(solid, theme, placeholder)
    if (!color) return undefined
    const alpha = alphaIn(first(solid, 'srgbClr') ?? first(solid, 'schemeClr') ?? null)
    return { kind: 'solid', color, alpha }
  }

  const grad = child(container, 'gradFill')
  if (grad) {
    const stops: Array<{ offset: number; color: string; alpha?: number }> = []
    for (const gs of descendants(grad, 'gs')) {
      const pos = attrNum(gs, 'pos', 0) / 100000
      const color = colorIn(gs, theme, placeholder)
      if (!color) continue
      const alpha = alphaIn(gs)
      stops.push({ offset: pos, color, alpha })
    }
    const linear = first(grad, 'lin')
    const angle = linear ? attrNum(linear, 'ang', 0) / 60000 : 90
    if (stops.length === 0) return { kind: 'none' }
    if (stops.length === 1) return { kind: 'solid', color: stops[0].color, alpha: stops[0].alpha }
    return { kind: 'gradient', stops, angle }
  }

  const blip = child(container, 'blipFill')
  if (blip) {
    const blipEl = first(blip, 'blip')
    const embed = attr(blipEl, 'embed') ?? attr(blipEl, 'link')
    if (!embed) return { kind: 'none' }
    const src = imageResolver ? imageResolver(embed) : null
    if (!src) return { kind: 'none' }
    const tile = first(blip, 'tile')
    return { kind: 'image', imageRef: src, imageMode: tile ? 'tile' : 'stretch' }
  }

  const grpFill = child(container, 'grpFill')
  if (grpFill) return undefined

  // Nothing declared here: the shape's style reference is the answer, when there is one.
  return styleFill ? { kind: 'solid', color: styleFill } : undefined
}

/** Read an arrowhead end element (a:headEnd / a:tailEnd). */
function arrowOf(ln: Element, name: 'headEnd' | 'tailEnd'): ArrowHead | undefined {
  const end = child(ln, name)
  if (!end) return undefined
  const type = attr(end, 'type') ?? 'none'
  if (type === 'none') return undefined
  return type as ArrowHead
}

/** The four edge elements a table cell states its borders with. */
export interface CellBorderEdges {
  left?: Border
  right?: Border
  top?: Border
  bottom?: Border
}

/**
 * Read a table cell's four borders.
 *
 * A cell states them as separate elements — a:lnL, a:lnR, a:lnT, a:lnB — not as the single
 * a:ln a shape uses. Reading only a:ln therefore found no borders at all and every table
 * came out with none, which is why the page 35 table lost its grid.
 *
 * A side that is absent, or that states a:noFill, simply has no border; that is different
 * from a cell with no tcPr at all, which the caller handles.
 */
export function resolveCellBorders(tcPr: Element | null, theme: Theme): CellBorderEdges | undefined {
  if (!tcPr) return undefined
  const edges: CellBorderEdges = {}
  const sides: Array<[keyof CellBorderEdges, string]> = [
    ['left', 'lnL'],
    ['right', 'lnR'],
    ['top', 'lnT'],
    ['bottom', 'lnB']
  ]
  let found = false
  for (const [side, tag] of sides) {
    const ln = child(tcPr, tag)
    if (!ln) continue
    const border = borderFromLine(ln, theme)
    if (border) {
      edges[side] = border
      found = true
    }
  }
  return found ? edges : undefined
}

/**
 * Resolve a border (ln) element.
 *
 * `styleStroke` is the colour from <p:style><a:lnRef>. A connector or an autoshape
 * usually carries no a:ln of its own — the colour lives only in the style reference —
 * so without this every themed line on the slide vanished. The explicit a:ln still
 * wins when it states a colour, and an explicit a:noFill still means no line.
 */
export function resolveBorder(
  container: Element | null,
  theme: Theme,
  placeholder?: string,
  styleStroke?: string
): Border | undefined {
  const ln = container ? child(container, 'ln') : null

  // No a:ln at all, but the shape's style names a line colour: that is a hairline
  // connector, which is exactly how a:lnRef idx="1" is meant to read.
  if (!ln) {
    if (!styleStroke) return undefined
    return { width: 1, paint: { kind: 'solid', color: styleStroke }, dash: 'solid' }
  }

  // An explicit noFill means no line, and the style reference must not override it.
  // Checking it here rather than inside borderFromLine is what keeps that distinction:
  // borderFromLine returning undefined is ambiguous between "noFill" and "states no
  // colour", and only the first should suppress the style fallback.
  if (child(ln, 'noFill')) return undefined

  const border = borderFromLine(ln, theme, placeholder)
  if (border) return border

  // a:ln is present but states no colour of its own: fall back to the style reference.
  if (!styleStroke) return undefined
  const widthEmu = attrNum(ln, 'w', 0)
  return {
    width: widthEmu > 0 ? Math.max(0.5, emu(widthEmu)) : 1,
    paint: { kind: 'solid', color: styleStroke },
    dash: 'solid'
  }
}

/**
 * One line element (a:ln or a table cell's a:lnL/a:lnR/a:lnT/a:lnB) as a Border.
 *
 * Returns undefined when the line states noFill, which means "no border on this edge"
 * rather than "use a default".
 */
function borderFromLine(ln: Element, theme: Theme, placeholder?: string): Border | undefined {
  if (child(ln, 'noFill')) return undefined

  const widthEmu = attrNum(ln, 'w', 0)
  const width = widthEmu > 0 ? Math.max(0.5, emu(widthEmu)) : 1

  const fill = resolveFill(ln, theme, placeholder)
  if (!fill || fill.kind === 'none') return undefined

  const dashEl = child(ln, 'prstDash')
  const dashVal = attr(dashEl, 'val') ?? 'solid'
  const dash =
    dashVal === 'dash' || dashVal === 'sysDash'
      ? 'dash'
      : dashVal === 'dot' || dashVal === 'sysDot'
        ? 'dot'
        : dashVal === 'dashDot' || dashVal === 'sysDashDot'
          ? 'dashDot'
          : 'solid'

  return { width, paint: fill, dash, head: arrowOf(ln, 'headEnd'), tail: arrowOf(ln, 'tailEnd') }
}

/** Resolve a rect from an xfrm element, in px. */
export function resolveTransform(
  xfrm: Element | null
): { x: number; y: number; width: number; height: number; rotation?: number; flipH?: boolean; flipV?: boolean } | null {
  if (!xfrm) return null
  const off = child(xfrm, 'off')
  const ext = child(xfrm, 'ext')
  if (!off || !ext) return null
  const rotation = attrNum(xfrm, 'rot', 0) / 60000
  return {
    x: emu(attrNum(off, 'x', 0)),
    y: emu(attrNum(off, 'y', 0)),
    width: emu(attrNum(ext, 'cx', 0)),
    height: emu(attrNum(ext, 'cy', 0)),
    rotation: rotation !== 0 ? rotation : undefined,
    flipH: attrBool(xfrm, 'flipH'),
    flipV: attrBool(xfrm, 'flipV')
  }
}

/**
 * The block-arrow presets this renderer knows, and which way each one points.
 *
 * The curved, bent and circular families are not modelled precisely; they are listed
 * so they at least point the right way instead of all aiming right.
 */
const ARROW_PRESETS: Record<string, ArrowDirection> = {
  rightarrow: 'right',
  leftarrow: 'left',
  uparrow: 'up',
  downarrow: 'down',
  leftrightarrow: 'leftRight',
  updownarrow: 'upDown',
  quadarrow: 'quad',
  leftrightuparrow: 'leftRightUp',
  leftuparrow: 'leftRightUp',
  stripedrightarrow: 'right',
  notchedrightarrow: 'right',
  curvedrightarrow: 'right',
  curvedleftarrow: 'left',
  curveduparrow: 'up',
  curveddownarrow: 'down',
  bentarrow: 'right',
  bentuparrow: 'up',
  uturnarrow: 'up'
}

/**
 * Map a preset geometry name to something drawable.
 *
 * Only the shapes that actually appear in teaching decks are modelled precisely;
 * everything else degrades to a rectangle rather than disappearing, so content is
 * never silently lost.
 */
/**
 * The elbow connector presets.
 *
 * They differ in how many turns they make; with a box that has no thickness in one axis —
 * how an elbow is normally authored — the turns collapse onto each other, so one
 * polyline serves all of them. A four-turn connector on a box with real height in both
 * axes is approximated by the same elbow, which is closer than the rectangle it used to
 * get.
 */
const BENT_CONNECTORS = new Set(['bentconnector2', 'bentconnector3', 'bentconnector4', 'bentconnector5'])

export function resolveGeometry(preset: string | null, rect: { width: number; height: number }): ShapeGeometry {
  const name = (preset ?? 'rect').toLowerCase()

  if (name === 'line' || name === 'straightconnector1') {
    return { kind: 'line', from: { x: 0, y: 0 }, to: { x: rect.width, y: rect.height } }
  }
  // A bent connector turns on its way across. It used to fall through to 'unknown' and
  // then to a rectangle, which drew an opaque slab where an elbow line belongs — the red
  // crosses on pages 4, 24 and 54.
  //
  // The axis it turns about follows the direction of travel: a box wider than it is tall
  // is a connector running left to right that steps up or down halfway, and a taller box
  // is one running top to bottom that steps sideways. That is decided here, from the
  // authored box, and not at render time.
  if (BENT_CONNECTORS.has(name)) {
    return { kind: 'bentConnector', vertical: rect.height > rect.width }
  }
  // A multiply sign is the outline of two crossed bars, not a filled block. Without this
  // it also fell through to a rectangle and hid the artwork beneath it on page 28.
  if (name === 'mathmultiply') return { kind: 'multiply' }
  if (name === 'ellipse' || name === 'circle' || name === 'oval') return { kind: 'ellipse' }
  if (name === 'triangle' || name === 'rtTriangle') return { kind: 'triangle' }
  if (name === 'diamond') return { kind: 'diamond' }
  if (name === 'roundRect' || name === 'round1Rect' || name === 'round2SameRect') {
    return { kind: 'roundRect', radius: Math.min(rect.width, rect.height) * 0.12 }
  }
  if (name === 'chevron' || name === 'homePlate') return { kind: 'chevron' }
  if (name === 'star5' || name === 'star4' || name === 'star6') return { kind: 'star' }

  // Every arrow preset used to fall through to one right-pointing outline, so a
  // leftRightArrow — the yellow double-headed arrows on pages 21 and 22 — rendered
  // with a single head. Exact names are matched before the catch-all, because
  // 'leftRightArrow' also contains 'arrow'.
  const arrow = ARROW_PRESETS[name]
  if (arrow) return { kind: 'arrow', direction: arrow }
  if (name.includes('arrow')) return { kind: 'arrow', direction: 'right' }
  if (name === 'rect' || name === 'rectangle' || name === 'textbox') return { kind: 'rect' }
  if (name === 'parallelogram' || name === 'trapezoid' || name === 'hexagon' || name === 'pentagon') {
    return { kind: 'polygon', points: polygonFor(name, rect) }
  }
  return { kind: 'unknown' }
}

function polygonFor(name: string, rect: { width: number; height: number }): Array<{ x: number; y: number }> {
  const w = rect.width
  const h = rect.height
  if (name === 'parallelogram') {
    const skew = w * 0.2
    return [
      { x: skew, y: 0 },
      { x: w, y: 0 },
      { x: w - skew, y: h },
      { x: 0, y: h }
    ]
  }
  if (name === 'trapezoid') {
    const inset = w * 0.2
    return [
      { x: inset, y: 0 },
      { x: w - inset, y: 0 },
      { x: w, y: h },
      { x: 0, y: h }
    ]
  }
  if (name === 'hexagon') {
    const inset = w * 0.25
    return [
      { x: inset, y: 0 },
      { x: w - inset, y: 0 },
      { x: w, y: h / 2 },
      { x: w - inset, y: h },
      { x: inset, y: h },
      { x: 0, y: h / 2 }
    ]
  }
  // pentagon
  return [
    { x: w / 2, y: 0 },
    { x: w, y: h * 0.38 },
    { x: w * 0.82, y: h },
    { x: w * 0.18, y: h },
    { x: 0, y: h * 0.38 }
  ]
}

/** Read an element's unique id, used by the animation engine. */
export function elementId(sp: Element): string {
  const nv = first(sp, 'cNvPr')
  return attr(nv, 'id') ?? ''
}

export function elementName(sp: Element): string | undefined {
  const nv = first(sp, 'cNvPr')
  const name = attr(nv, 'name')
  return name ?? undefined
}

/** The elements shapeChildren accepts as drawable shapes. */
const SHAPE_TAGS = new Set(['sp', 'pic', 'graphicFrame', 'grpSp', 'cxnSp'])

/**
 * Collect child elements of a container in document order.
 *
 * mc:AlternateContent is unwrapped rather than skipped. PowerPoint wraps a shape that
 * carries an Office formula (<a14:m><m:oMath>) in AlternateContent: the real shape
 * goes in mc:Choice and a degraded copy in mc:Fallback. Ignoring the wrapper dropped
 * the shape entirely, which is why whole questions vanished from pages 30, 45 and 46.
 *
 * Choice is preferred because it holds the richer version, and Fallback is used only
 * when no Choice exists. Both may nest further AlternateContent, so this recurses.
 */
export function shapeChildren(spTree: Element | null): Element[] {
  if (!spTree) return []
  const out: Element[] = []
  const list = spTree.childNodes
  for (let i = 0; i < list.length; i++) {
    const el = list[i] as Element
    if (el.nodeType !== 1) continue
    const name = localName(el)
    if (SHAPE_TAGS.has(name)) {
      out.push(el)
    } else if (name === 'AlternateContent') {
      for (const branch of alternateContentBranch(el)) out.push(...shapeChildren(branch))
    }
  }
  return out
}

/**
 * The branch of an mc:AlternateContent to read.
 *
 * Returns the first mc:Choice, or mc:Fallback when there is no Choice. The returned
 * elements are the branch containers, so the caller reads their children rather than
 * the branch element itself.
 */
export function alternateContentBranch(alt: Element): Element[] {
  const choices: Element[] = []
  const fallbacks: Element[] = []
  const list = alt.childNodes
  for (let i = 0; i < list.length; i++) {
    const el = list[i] as Element
    if (el.nodeType !== 1) continue
    const name = localName(el)
    if (name === 'Choice') choices.push(el)
    else if (name === 'Fallback') fallbacks.push(el)
  }
  if (choices.length > 0) return [choices[0]]
  if (fallbacks.length > 0) return [fallbacks[0]]
  return []
}

export { children, child, attr, attrNum, attrBool, first, descendants, localName }