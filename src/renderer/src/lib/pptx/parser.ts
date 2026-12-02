/**
 * Slide parser for the native PPTX renderer.
 *
 * Parsing is per-slide and lazy: opening a deck reads only the theme and the first
 * slide, and the rest are parsed when the presenter reaches them or a thumbnail
 * scrolls into view. A page costs one part fetch plus a handful of relationship
 * lookups, which keeps a hundred-slide deck responsive.
 */

import type {
  Hyperlink,
  HyperlinkAction,
  Paint,
  PictureElement,
  ShapeElement,
  SlideElement,
  SlideModel,
  TableCell,
  TableElement,
  TextBody
} from './types'
import { parseTheme, type Theme } from './theme'
import {
  attr,
  attrNum,
  child,
  children,
  descendants,
  first,
  localName,
  parseXml
} from './xml'
import {
  elementId,
  elementName,
  emu,
  resolveBorder,
  resolveCellBorders,
  resolveFill,
  resolveGeometry,
  resolveStyleColors,
  resolveTransform,
  shapeChildren
} from './fill'
import { parseTextBody, type TextBodyOptions } from './text'
import { masterStyleFor, parseTxStyles, type LevelStyles, type MasterTextStyles } from './text-style'
import { parseAnimations, parseTriggers } from './animations'
import { parseTransition } from './transition'
import {
  collectPlaceholders,
  inheritPlaceholder,
  inheritPlaceholderStyles,
  inheritPlaceholderText,
  placeholderKeyOf,
  type PlaceholderShape
} from './placeholder'
import { parseRelationships, relsPartFor, resolvePartTarget } from './rels'

/**
 * One level of the slide's inheritance chain, as far as its decoration goes.
 *
 * A master and a layout each own a spTree whose non-placeholder shapes are drawn behind
 * the slide's own content. Each level resolves its pictures against its own rels — a
 * layout's image is in the layout's part, not the slide's — so the rels travel with it.
 */
interface DecorationSource {
  spTree: Element | null
  ctx: SlideLoadContext
  partPath: string
  rels: RelMap
  level: 'master' | 'layout'
}

export interface SlideLoadContext {
  deckId: string
  theme: Theme
  /**
   * The deck's master text styles, when the caller has loaded them.
   *
   * A deck's slides all inherit from the same master, so the caller resolves it
   * once and every slide reuses it rather than re-reading the master part per page.
   */
  masterTextStyles?: MasterTextStyles
  /**
   * The deck's p:defaultTextStyle, from presentation.xml.
   *
   * The last rung before the built-in fallback: a shape that inherits nothing from a
   * layout or master still takes its size and fonts from here. A deck that writes its
   * body text as 28pt Times New Roman + 宋体 once, globally, is relying on this and
   * nothing else — which is why free-floating shapes came out at the wrong size and in
   * the wrong face.
   */
  defaultTextStyle?: LevelStyles
  /** Fetch an internal part as text. */
  readText(partPath: string): Promise<string | null>
  /**
   * URL for an internal part such as an image.
   *
   * Injected rather than built here: the URL shape belongs to the shell that serves
   * the archive, and hard-coding one meant every image pointed at a scheme the host
   * does not serve, so pictures silently failed to load.
   */
  pptxUrl(deckId: string, partPath: string): string
  /** Slide canvas size in px. */
  slideSize: { width: number; height: number }
}

/** Relationship map for one part, keyed by rId. */
type RelMap = Map<string, { type: string; target: string }>

/**
 * Presentation order: slide part path -> zero-based position.
 *
 * A deck numbers its parts however it likes, and sldIdLst is the only thing that says
 * what order they are shown in. A button that jumps to slide3.xml must land on the third
 * slide *shown*, which is not necessarily the third file: a deck that has been reordered
 * keeps its original part names, so file-name order and presentation order disagree.
 *
 * Resolved once per deck and cached, because every slide with a button needs it and
 * re-reading presentation.xml per slide would be the same fetch for the same answer.
 */
type SlideOrder = Map<string, number>

const slideOrderCache = new WeakMap<SlideLoadContext, Promise<SlideOrder>>()

function loadSlideOrder(ctx: SlideLoadContext): Promise<SlideOrder> {
  const cached = slideOrderCache.get(ctx)
  if (cached) return cached
  const pending = readSlideOrder(ctx)
  slideOrderCache.set(ctx, pending)
  return pending
}

async function readSlideOrder(ctx: SlideLoadContext): Promise<SlideOrder> {
  const out: SlideOrder = new Map()
  const xml = await ctx.readText('ppt/presentation.xml')
  if (!xml) return out
  const doc = parseXml(xml)
  if (!doc) return out
  const rels = await loadRels(ctx, 'ppt/presentation.xml')
  const list = first(doc.documentElement, 'sldIdLst')
  if (!list) return out
  let position = 0
  for (const sldId of children(list, 'sldId')) {
    // Only r:id names a relationship. The bare id is the slide's own number, and
    // resolving it would point at an unrelated part.
    const relId = attr(sldId, 'r:id')
    if (!relId) continue
    const rel = rels.get(relId)
    if (!rel) continue
    out.set(resolvePartTarget('ppt/presentation.xml', rel.target), position)
    position += 1
  }
  return out
}

/** The built-in navigation actions, keyed by the jump they name. */
const ACTION_BY_NAME: Record<string, HyperlinkAction> = {
  nextslide: 'next',
  previousslide: 'prev',
  firstslide: 'first',
  lastslide: 'last'
}

/**
 * The jump a hlinkClick action names.
 *
 * The action is written as a URI, not a bare word:
 *   ppaction://hlinkshowjump?jump=nextslide
 * so the value to look up is the query parameter, not the whole string. Reading it as a
 * bare name matched nothing and every button stayed inert — which looked exactly like the
 * links not being parsed at all.
 *
 * Returns null for the many actions this renderer does not model (end show, play media,
 * run a program). Those are dropped rather than turned into a hyperlink that does nothing,
 * because a control that looks clickable and is not is worse than one that plainly is not.
 */
function actionOf(raw: string): HyperlinkAction | null {
  const match = /[?&]jump=([^&]+)/i.exec(raw)
  const name = (match ? match[1] : raw).toLowerCase()
  return ACTION_BY_NAME[name] ?? null
}

/**
 * Read the a:hlinkClick on an element, if it has one.
 *
 * The click lives on the element's cNvPr, alongside its id and name — which is why it is
 * read per element rather than per shape tree. Three things can be behind it: a jump to
 * another slide, an external address, or a built-in action such as "next".
 *
 * The rels passed in must belong to the part the element was read from. A master's
 * "back" button names a relationship in the master's own part, and looking that rId up
 * in the slide's rels finds nothing — a silent failure that looks like the button simply
 * not working.
 */
async function parseHyperlink(
  el: Element,
  ctx: SlideLoadContext,
  partPath: string,
  rels: RelMap
): Promise<Hyperlink | undefined> {
  const nv = first(el, 'cNvPr')
  const click = nv ? child(nv, 'hlinkClick') : null
  if (!click) return undefined

  const action = attr(click, 'action')
  const relId = attr(click, 'r:id')

  // A built-in action first: these carry no target of their own, and some decks set both
  // an action and an id, where the action is what the presenter means.
  if (action) {
    const builtIn = actionOf(action)
    if (builtIn) return { action: builtIn }
  }

  if (!relId) {
    // An action we do not model, with nothing to resolve. Returning an empty hyperlink
    // would make the element look clickable and do nothing.
    return undefined
  }

  const rel = rels.get(relId)
  if (!rel) return undefined
  const target = resolvePartTarget(partPath, rel.target)

  if (rel.type.endsWith('/slide')) {
    const order = await loadSlideOrder(ctx)
    const index = order.get(target)
    // A jump to a slide the deck does not list is dropped rather than guessed at.
    if (index === undefined) return undefined
    return { slideIndex: index }
  }

  if (rel.type.endsWith('/hyperlink')) return { url: rel.target }

  return undefined
}

async function loadRels(ctx: SlideLoadContext, partPath: string): Promise<RelMap> {
  const relsPath = relsPartFor(partPath)
  const xml = await ctx.readText(relsPath)
  if (!xml) return new Map()
  return parseRelationships(xml)
}

function imageUrl(ctx: SlideLoadContext, partPath: string, relId: string, rels: RelMap): string | null {
  const rel = rels.get(relId)
  if (!rel) return null
  const target = resolvePartTarget(partPath, rel.target)
  return ctx.pptxUrl(ctx.deckId, target)
}

/** Read the blipFill of a background or shape into a Paint. */
function blipFill(
  container: Element | null,
  ctx: SlideLoadContext,
  partPath: string,
  rels: RelMap
): Paint | undefined {
  return resolveFill(container, ctx.theme, undefined, (relId) =>
    imageUrl(ctx, partPath, relId, rels)
  )
}

function parsePicture(
  pic: Element,
  ctx: SlideLoadContext,
  partPath: string,
  rels: RelMap
): PictureElement | null {
  const spPr = first(pic, 'spPr')
  const transform = resolveTransform(first(spPr, 'xfrm'))
  if (!transform) return null

  const blipFillEl = first(pic, 'blipFill')
  const blip = first(blipFillEl, 'blip')
  const embed = attr(blip, 'embed') ?? attr(blip, 'link')
  const src = embed ? imageUrl(ctx, partPath, embed, rels) : null
  if (!src) return null

  const srcRect = first(blipFillEl, 'srcRect')
  const crop = srcRect
    ? {
        left: attrNum(srcRect, 'l', 0) / 100000,
        top: attrNum(srcRect, 't', 0) / 100000,
        right: attrNum(srcRect, 'r', 0) / 100000,
        bottom: attrNum(srcRect, 'b', 0) / 100000
      }
    : undefined

  return {
    type: 'picture',
    id: elementId(pic),
    name: elementName(pic),
    rect: { x: transform.x, y: transform.y, width: transform.width, height: transform.height },
    rotation: transform.rotation,
    flipH: transform.flipH,
    flipV: transform.flipV,
    src,
    crop,
    border: resolveBorder(spPr, ctx.theme)
  }
}

function parseShape(sp: Element, ctx: SlideLoadContext, textOptions: TextBodyOptions = {}): ShapeElement | null {
  const spPr = first(sp, 'spPr')
  // A placeholder is allowed to state no box at all: a cover slide usually says only
  // "this is the title" and lets the layout supply the geometry. Returning null here
  // dropped those shapes before the inheritance pass could ever reach them, which is why
  // pages 8 and 11 came out missing their title.
  //
  // The zero box is a marker, not a value: the slide loader fills it from the layout or
  // master for any shape whose rect is still empty. A shape with neither an xfrm nor a
  // placeholder is genuinely empty and is still dropped.
  const declared = resolveTransform(first(spPr, 'xfrm'))
  if (!declared && placeholderKeyOf(sp) === null) return null
  const transform = declared ?? { x: 0, y: 0, width: 0, height: 0 }

  const prstGeom = first(spPr, 'prstGeom')
  const custGeom = first(spPr, 'custGeom')
  const preset = attr(prstGeom, 'prst')
  const geometry = custGeom
    ? resolveGeometry('rect', transform)
    : resolveGeometry(preset, transform)

  // The shape's style reference names theme colours that spPr may not repeat. A
  // connector usually states nothing but its geometry, so without this every themed
  // line on the slide came out invisible.
  const styleColors = resolveStyleColors(child(sp, 'style'), ctx.theme)
  const isTextBox = attr(first(sp, 'nvSpPr') ? first(first(sp, 'nvSpPr'), 'cNvSpPr') : null, 'txBox') === '1'

  const fill =
    resolveFill(spPr, ctx.theme, undefined, undefined, isTextBox ? undefined : styleColors.fill) ??
    { kind: 'none' }
  const border = resolveBorder(spPr, ctx.theme, undefined, styleColors.stroke)
  const txBody = first(sp, 'txBody')
  const text = parseTextBody(txBody, ctx.theme, textOptions)

  return {
    type: 'shape',
    id: elementId(sp),
    name: elementName(sp),
    rect: { x: transform.x, y: transform.y, width: transform.width, height: transform.height },
    rotation: transform.rotation,
    flipH: transform.flipH,
    flipV: transform.flipV,
    geometry,
    fill,
    border,
    text: text ?? undefined,
    shadow: first(spPr, 'effectLst') !== null
  }
}

/**
 * A table cell's padding, from a:tcPr.
 *
 * The defaults are half a text box's: PowerPoint pads a cell by 0.05in left and right and
 * 0.025in top and bottom, where a shape uses 0.1in and 0.05in. Using the text-box default
 * for a cell is what squeezed a two-character header into three lines and pushed the table
 * out of its frame.
 */
function cellInset(tcPr: Element | null): { left: number; right: number; top: number; bottom: number } {
  const DEFAULT_SIDE = 45720
  const DEFAULT_END = 22860
  return {
    left: emu(attrNum(tcPr, 'marL', DEFAULT_SIDE)),
    right: emu(attrNum(tcPr, 'marR', DEFAULT_SIDE)),
    top: emu(attrNum(tcPr, 'marT', DEFAULT_END)),
    bottom: emu(attrNum(tcPr, 'marB', DEFAULT_END))
  }
}

function parseTable(
  frame: Element,
  ctx: SlideLoadContext,
  partPath: string,
  rels: RelMap,
  textOptions: TextBodyOptions = {}
): TableElement | null {
  const xfrm = first(frame, 'xfrm')
  const transform = resolveTransform(xfrm)
  if (!transform) return null

  const tbl = first(frame, 'tbl')
  if (!tbl) return null

  const gridCols = children(child(tbl, 'tblGrid') ?? tbl, 'gridCol')
  const columnWidths = gridCols.map((col) => emu(attrNum(col, 'w', 0)))

  const rows: TableCell[][] = []
  const rowHeights: number[] = []

  for (const tr of children(tbl, 'tr')) {
    rowHeights.push(emu(attrNum(tr, 'h', 0)))
    const row: TableCell[] = []
    for (const tc of children(tr, 'tc')) {
      const tcPr = child(tc, 'tcPr')
      const gridSpan = attrNum(tcPr, 'gridSpan', 1)
      const rowSpan = attrNum(tcPr, 'rowSpan', 1)
      const hMerge = attr(tcPr, 'hMerge') === '1'
      const vMerge = attr(tcPr, 'vMerge') === '1'

      let text: TextBody | null = null
      const txBody = child(tc, 'txBody')
      if (txBody) {
        text = parseTextBody(txBody, ctx.theme, {
          ...textOptions,
          inset: cellInset(tcPr)
        })
      }

      row.push({
        text: text ?? undefined,
        fill: blipFill(tcPr, ctx, partPath, rels),
        borders: resolveCellBorders(tcPr, ctx.theme),
        gridSpan,
        rowSpan,
        merged: hMerge || vMerge
      })
    }
    rows.push(row)
  }

  if (rows.length === 0) return null

  return {
    type: 'table',
    id: elementId(frame),
    name: elementName(frame),
    rect: { x: transform.x, y: transform.y, width: transform.width, height: transform.height },
    rotation: transform.rotation,
    columnWidths,
    rowHeights,
    rows
  }
}

/**
 * Whether an element, or anything inside it, has a box worth drawing.
 *
 * A group reports its own rect, but its children are what is seen; a group whose
 * children all collapsed to zero is not visible even though the group itself is.
 */
function hasDrawableContent(el: SlideElement): boolean {
  if (el.rect.width > 0 && el.rect.height > 0) return true
  if (el.type === 'group') return el.children.some(hasDrawableContent)
  return false
}

/** Detect content the native renderer cannot draw faithfully. */
function hasComplexContent(el: Element): boolean {
  const name = localName(el)
  if (name === 'chart' || name === 'dgm' || name === 'oMath' || name === 'oleObj') return true
  const relIds = first(el, 'relIds')
  if (relIds) return true
  // Vector metafiles are not decodable in the renderer.
  const blip = first(el, 'blip')
  const embed = attr(blip, 'embed')
  if (embed && (attr(blip, 'type') ?? '').toLowerCase().includes('emf')) return true
  return false
}

async function parseGroup(
  grp: Element,
  ctx: SlideLoadContext,
  partPath: string,
  rels: RelMap,
  textOptions: TextBodyOptions = {}
): Promise<SlideElement | null> {
  const grpSpPr = first(grp, 'grpSpPr')
  const transform = resolveTransform(first(grpSpPr, 'xfrm'))
  if (!transform) return null

  // Child shapes live in their own coordinate space; scale them into the group box.
  const chOff = first(first(grpSpPr, 'xfrm'), 'chOff')
  const chExt = first(first(grpSpPr, 'xfrm'), 'chExt')
  const childX = emu(attrNum(chOff, 'x', 0))
  const childY = emu(attrNum(chOff, 'y', 0))
  const childW = emu(attrNum(chExt, 'cx', transform.width))
  const childH = emu(attrNum(chExt, 'cy', transform.height))
  const scaleX = childW > 0 ? transform.width / childW : 1
  const scaleY = childH > 0 ? transform.height / childH : 1

  // A group's children keep the options their group was given: a text box inside a
  // group inherits from the same placeholder the group belongs to.
  const kids = await parseElementList(grp, ctx, partPath, rels, () => textOptions)

  // Offset and scale in one step, then recurse. A nested group's children are
  // already expressed in that group's local space, so they need the scale applied
  // again but not the parent's chOff subtraction.
  const childrenOut = kids.map((el) =>
    scaleElementTree(translateElement(el, childX, childY), scaleX, scaleY)
  )

  return {
    type: 'group',
    id: elementId(grp),
    name: elementName(grp),
    rect: { x: transform.x, y: transform.y, width: transform.width, height: transform.height },
    rotation: transform.rotation,
    // A group can be mirrored, and eleven of them in this deck are. The flip belongs to
    // the group's own box, not to each child: the children were positioned inside the
    // group's coordinate space above, so mirroring that space mirrors all of them at once
    // and keeps their relative layout. Flipping each child individually would also mirror
    // the gap between them, which is not what the format means.
    flipH: transform.flipH,
    flipV: transform.flipV,
    children: childrenOut
  }
}

/**
 * Move one element into its parent group's local space.
 *
 * Only this element's own rect is moved. A nested group's children are already
 * relative to that group's box — parseGroup scaled them into it — so subtracting the
 * parent's chOff from them as well shifts them a second time. With a non-zero chOff
 * and a large scale that second shift is multiplied too: on page 22 the diagram moved
 * by chOff * 635 and left the canvas entirely, and on page 21 the right-hand figure
 * and the two blue lines of "跨越法" collapsed onto (0, 0).
 */
function translateElement(el: SlideElement, dx: number, dy: number): SlideElement {
  return { ...el, rect: { ...el.rect, x: el.rect.x - dx, y: el.rect.y - dy } }
}

/**
 * Scale an element tree by (sx, sy), descending into nested groups.
 *
 * Scaling only the top-level children left every descendant of a nested group at its
 * authored size. On page 22 of a real deck a group of fifteen levels scaled by 635x,
 * and the shapes inside it stayed at 0.002px — present in the model, invisible on the
 * screen. Because a nested group's own rect is already in its parent's space, the same
 * factor applies all the way down and no offset is subtracted again here.
 */
export function scaleElementTree(el: SlideElement, sx: number, sy: number): SlideElement {
  const scaled: SlideElement = {
    ...el,
    rect: {
      x: el.rect.x * sx,
      y: el.rect.y * sy,
      width: el.rect.width * sx,
      height: el.rect.height * sy
    }
  }
  if (scaled.type === 'group') {
    scaled.children = scaled.children.map((child) => scaleElementTree(child, sx, sy))
  }
  return scaled
}

async function parseElement(
  el: Element,
  ctx: SlideLoadContext,
  partPath: string,
  rels: RelMap,
  textOptions: TextBodyOptions = {}
): Promise<SlideElement | null> {
  const name = localName(el)
  let parsed: SlideElement | null = null
  if (name === 'sp' || name === 'cxnSp') parsed = parseShape(el, ctx, textOptions)
  else if (name === 'pic') parsed = parsePicture(el, ctx, partPath, rels)
  else if (name === 'graphicFrame') parsed = parseTable(el, ctx, partPath, rels, textOptions)
  else if (name === 'grpSp') parsed = await parseGroup(el, ctx, partPath, rels, textOptions)
  if (!parsed) return null

  // Attached here rather than inside each parser, for two reasons: a click can sit on any
  // of the four element kinds, and resolving a slide jump is asynchronous while the shape
  // parsers are not. This is also the one place that holds both the element and the rels
  // of the part it came from, which is what a hyperlink needs to be resolved correctly.
  const hyperlink = await parseHyperlink(el, ctx, partPath, rels)
  if (hyperlink) parsed.hyperlink = hyperlink

  return parsed
}

async function parseElementList(
  container: Element,
  ctx: SlideLoadContext,
  partPath: string,
  rels: RelMap,
  textOptionsFor?: (el: Element) => TextBodyOptions
): Promise<SlideElement[]> {
  const out: SlideElement[] = []
  for (const el of shapeChildren(container)) {
    const parsed = await parseElement(el, ctx, partPath, rels, textOptionsFor?.(el))
    if (parsed) out.push(parsed)
  }
  return out
}

/**
 * The non-placeholder shapes of a master and a layout, in drawing order.
 *
 * A placeholder is skipped because it is not decoration: it is a hole that the slide or a
 * more specific layout fills, and it was already collected separately as part of the
 * placeholder chain. Drawing it here as well would put an empty box behind the real one,
 * and on a title slide it would put a second, stale copy of the title text underneath.
 *
 * "Contains no p:ph" is checked on the shape's own nvSpPr, and on the picture's nvPicPr,
 * because a picture placeholder also carries a p:ph and must be skipped for the same
 * reason. A group is decoration if it is not itself a placeholder; its children are
 * filtered by the same rule as they are walked.
 */
async function parseDecoration(
  sources: DecorationSource[],
  textOptionsFor: (el: Element) => TextBodyOptions
): Promise<SlideElement[]> {
  const out: SlideElement[] = []
  for (const source of sources) {
    if (!source.spTree) continue
    for (const el of shapeChildren(source.spTree)) {
      if (isPlaceholderElement(el)) continue
      const parsed = await parseElement(el, source.ctx, source.partPath, source.rels, textOptionsFor(el))
      if (parsed) out.push(parsed)
    }
  }
  return out
}

/**
 * Whether a shape element declares itself a placeholder.
 *
 * The p:ph sits under a different container depending on the element: nvSpPr for a shape,
 * nvPicPr for a picture, nvGraphicFramePr for a table or chart, nvGrpSpPr for a group.
 * Looking only at nvSpPr missed the picture placeholders, whose images then appeared twice.
 */
function isPlaceholderElement(el: Element): boolean {
  const name = localName(el)
  const containers =
    name === 'pic'
      ? ['nvPicPr']
      : name === 'graphicFrame'
        ? ['nvGraphicFramePr']
        : name === 'grpSp'
          ? ['nvGrpSpPr']
          : ['nvSpPr', 'nvPicPr', 'nvGraphicFramePr', 'nvGrpSpPr']
  for (const containerName of containers) {
    const container = first(el, containerName)
    const nvPr = container ? child(container, 'nvPr') : null
    if (nvPr && child(nvPr, 'ph')) return true
  }
  return false
}

/** Find the placeholder key of the shape with the given id, if it is one. */
function findPlaceholderKey(spTree: Element | null, id: string) {
  if (!spTree) return null
  for (const sp of descendants(spTree, 'sp')) {
    const nv = first(sp, 'cNvPr')
    if (attr(nv, 'id') !== id) continue
    return placeholderKeyOf(sp)
  }
  return null
}

/**
 * Parse one slide part into a renderable model.
 *
 * Layout and master inheritance is applied for the background only; placeholder
 * geometry is taken from the slide itself, which is what every deck produced by
 * PowerPoint, Keynote or LibreOffice writes.
 */
export async function parseSlide(
  ctx: SlideLoadContext,
  slidePath: string,
  slideIndex: number
): Promise<SlideModel | null> {
  const xml = await ctx.readText(slidePath)
  if (!xml) return null
  const doc = parseXml(xml)
  if (!doc) return null

  const rels = await loadRels(ctx, slidePath)
  const root = doc.documentElement

  const cSld = first(root, 'cSld')
  const spTree = cSld ? first(cSld, 'spTree') : null

  // Background: slide first, then layout, then master.
  let background: Paint | undefined
  const bgEl = cSld ? first(cSld, 'bg') : null
  if (bgEl) {
    const bgPr = first(bgEl, 'bgPr')
    background = bgPr ? blipFill(bgPr, ctx, slidePath, rels) : undefined
  }

  // Walk slide -> layout -> master once, collecting both the inherited background
  // and the placeholder definitions each level provides.
  let layoutName: string | undefined
  const placeholderChain: PlaceholderShape[][] = []
  // The master's p:txStyles, read from the same walk that collects the placeholders.
  let masterTextStyles: MasterTextStyles | undefined = ctx.masterTextStyles

  /**
   * The decoration each level contributes, in the order it is drawn.
   *
   * A master and a layout both carry shapes that are not placeholders: the silver band
   * across the top of a title slide, the round "back" button in the corner, the footer
   * rule. None of it was rendered before, because only placeholders were collected and
   * everything else was discarded with them. Master first, then layout, so the more
   * specific artwork sits above the more general.
   */
  const decorationSources: DecorationSource[] = []

  const layoutRel = Array.from(rels.values()).find((rel) => rel.type.endsWith('/slideLayout'))
  if (layoutRel) {
    const layoutPath = resolvePartTarget(slidePath, layoutRel.target)
    const layoutXml = await ctx.readText(layoutPath)
    if (layoutXml) {
      const layoutDoc = parseXml(layoutXml)
      if (layoutDoc) {
        const layoutRoot = layoutDoc.documentElement
        const layoutCld = first(layoutRoot, 'cSld')
        const layoutSpTree = layoutCld ? first(layoutCld, 'spTree') : null
        layoutName = attr(layoutCld, 'name') ?? undefined
        placeholderChain.push(collectPlaceholders(layoutSpTree, ctx.theme))

        const layoutRels = await loadRels(ctx, layoutPath)

        if (!background) {
          const layoutBg = layoutCld ? first(layoutCld, 'bg') : null
          const layoutBgPr = layoutBg ? first(layoutBg, 'bgPr') : null
          if (layoutBgPr) {
            background = blipFill(layoutBgPr, ctx, layoutPath, layoutRels)
          }
        }

        // The master sits one level further up, and is pushed first so that its artwork
        // ends up behind the layout's.
        const masterRel = Array.from(layoutRels.values()).find((rel) => rel.type.endsWith('/slideMaster'))
        if (masterRel) {
          const masterPath = resolvePartTarget(layoutPath, masterRel.target)
          const masterXml = await ctx.readText(masterPath)
          if (masterXml) {
            const masterDoc = parseXml(masterXml)
            if (masterDoc) {
              const masterRoot = masterDoc.documentElement
              const masterCld = first(masterRoot, 'cSld')
              const masterSpTree = masterCld ? first(masterCld, 'spTree') : null
              placeholderChain.push(collectPlaceholders(masterSpTree, ctx.theme))
              // The master's text styles are the deck-wide defaults: a run that
              // states no size inherits the one named here.
              masterTextStyles = masterTextStyles ?? parseTxStyles(masterRoot)
              if (!background) {
                const masterBg = masterCld ? first(masterCld, 'bg') : null
                const masterBgPr = masterBg ? first(masterBg, 'bgPr') : null
                if (masterBgPr) {
                  const masterRels = await loadRels(ctx, masterPath)
                  background = blipFill(masterBgPr, ctx, masterPath, masterRels)
                }
              }
              decorationSources.push({
                spTree: masterSpTree,
                ctx,
                partPath: masterPath,
                rels: await loadRels(ctx, masterPath),
                level: 'master'
              })
            }
          }
        }

        decorationSources.push({ spTree: layoutSpTree, ctx, partPath: layoutPath, rels: layoutRels, level: 'layout' })
      }
    }
  }

  /**
   * The style chain for one shape on this slide.
   *
   * Most specific first: the shape's own a:lstStyle (added by parseTextBody), the
   * layout placeholder's a:lstStyle, then the master's style set chosen by the
   * shape's placeholder role. A shape that is not a placeholder draws from
   * otherStyle, which is where a free-floating text box gets its size.
   */
  const textOptionsFor = (el: Element): TextBodyOptions => {
    const key = placeholderKeyOf(el)
    const inheritedStyles: LevelStyles[] = inheritPlaceholderStyles(key, placeholderChain)
    const master = masterStyleFor(masterTextStyles, key ? key.type : null)
    if (master) inheritedStyles.push(master)

    // The deck default applies to free-floating shapes only.
    //
    // A placeholder is not free-floating: its formatting comes from its layout and the
    // master's style set for its role, and inserting the deck default into that chain
    // would give a title or a body placeholder a value the deck never intended it to
    // have. A plain text box has no such chain, so the deck default is the next best
    // answer before the built-in fallback.
    if (!key && ctx.defaultTextStyle) inheritedStyles.push(ctx.defaultTextStyle)

    return { inheritedStyles }
  }

  const slideElements = spTree
    ? await parseElementList(spTree, ctx, slidePath, rels, textOptionsFor)
    : []

  /**
   * The decoration from the master and the layout, drawn behind the slide's own content.
   *
   * A slide can switch this off. showMasterSp="0" on the slide root means "do not draw the
   * master's shapes on me", which decks use for a full-bleed photo page that must not have
   * the header band over it. Honouring it matters in both directions: ignoring it puts
   * chrome on a page designed to have none, and treating a missing attribute as "off"
   * would drop the decoration from every page in the deck.
   */
  const showMasterShapes = attr(root, 'showMasterSp') !== '0'
  const decoration: SlideElement[] = showMasterShapes
    ? await parseDecoration(decorationSources, textOptionsFor)
    : []

  // Decoration first, so it is painted underneath. The slide's own shapes then cover
  // whatever they overlap, which is the order PowerPoint draws them in.
  const elements = [...decoration, ...slideElements]

  // Fill in geometry for placeholders that did not declare their own box. A cover
  // slide usually only says "this is the title", so without this the title lands at
  // 0,0 with no size and the slide looks blank.
  for (const element of elements) {
    if (element.type !== 'shape') continue
    if (element.rect.width > 0 && element.rect.height > 0) continue
    const key = findPlaceholderKey(spTree, element.id)
    if (!key) continue
    const inherited = inheritPlaceholder(key, placeholderChain)
    if (!inherited) continue
    element.rect = inherited.rect
    if (inherited.rotation !== undefined) element.rotation = inherited.rotation
    if (!element.text) {
      const text = inheritPlaceholderText(key, placeholderChain)
      if (text) element.text = text
    }
  }

  let complex =
    (spTree ? descendants(spTree, 'graphicFrame').some(hasComplexContent) : false) ||
    (spTree ? descendants(spTree, 'oleObj').length > 0 : false)

  // A slide whose XML has shapes but which renders nothing means the content is
  // something the native engine cannot draw (SmartArt, OLE, EMF). Flag it so the UI
  // can offer compatible mode instead of silently showing a blank page.
  // Count what is actually drawable at any depth. A slide whose content is a group has
  // one top-level element; judging by top-level rects alone called such a slide blank
  // and offered compatible mode over perfectly renderable content.
  const visibleElements = elements.filter(hasDrawableContent)
  const rawShapeCount = spTree ? descendants(spTree, 'sp').length : 0
  if (!complex && rawShapeCount > 0 && visibleElements.length === 0) {
    complex = true
  }

  // A picture the webview cannot decode draws as an empty box, which is worse than
  // saying so: the slide looks fine until the missing diagram is noticed mid-lesson.
  // These formats appear in real teaching decks, usually as pasted diagrams.
  if (!complex) {
    complex = elements.some(
      (el) =>
        el.type === 'picture' && /\.(tiff?|emf|wmf)(\?|$)/i.test(el.src)
    )
  }

  const timing = first(root, 'timing')
  // Motion path coordinates are normalised to the slide box, so the parser needs
  // its size to produce pixel paths.
  const steps = parseAnimations(timing, ctx.slideSize)
  const triggers = parseTriggers(timing, ctx.slideSize)
  const transition = parseTransition(root)

  return {
    index: slideIndex,
    size: ctx.slideSize,
    background: background ?? { kind: 'solid', color: '#ffffff' },
    elements,
    steps,
    triggers,
    transition,
    hasComplexObjects: complex,
    layoutName
  }
}

/** Load the theme part for a deck, falling back to PowerPoint defaults. */
export async function loadTheme(ctx: {
  readText(partPath: string): Promise<string | null>
  themePaths: string[]
}): Promise<Theme> {
  for (const path of ctx.themePaths) {
    const xml = await ctx.readText(path)
    if (xml) return parseTheme(xml)
  }
  return parseTheme('')
}

export { emu, first, child, children, attr, localName }