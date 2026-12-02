/**
 * Data model for the native PPTX renderer.
 *
 * Everything is expressed in slide-local pixels. OOXML stores geometry in EMU
 * (914400 per inch); the parser converts once so the renderer never has to think
 * about units.
 */

export interface Point {
  x: number
  y: number
}

export interface Size {
  width: number
  height: number
}

export interface Rect extends Point, Size {}

/** A colour plus the alpha it was authored with. */
export interface Paint {
  kind: 'solid' | 'gradient' | 'image' | 'none'
  color?: string
  alpha?: number
  /** Gradient stops, already ordered. */
  stops?: Array<{ offset: number; color: string; alpha?: number }>
  /** Gradient angle in degrees, 0 = left to right. */
  angle?: number
  /** Image reference for a blip fill. */
  imageRef?: string
  /** How an image fill is scaled into the shape. */
  imageMode?: 'stretch' | 'tile'
}

/** Arrowhead presets OOXML allows on a line end. */
export type ArrowHead = 'triangle' | 'arrow' | 'stealth' | 'diamond' | 'oval'

export interface Border {
  width: number
  paint: Paint
  dash?: 'solid' | 'dash' | 'dot' | 'dashDot'
  /** a:headEnd, drawn at the start of a connector. */
  head?: ArrowHead
  /** a:tailEnd, drawn at the end of a connector. */
  tail?: ArrowHead
}

export interface TextRun {
  text: string
  bold?: boolean
  italic?: boolean
  underline?: boolean
  strike?: boolean
  /** Font size in px. */
  size: number
  fontFamily?: string
  color?: string
  /**
   * Baseline shift in px, positive raises the run and negative lowers it.
   *
   * The sign carries the meaning: a superscript is positive, a subscript negative.
   * Treating any non-zero value as a superscript turned the 4 in NH₄Cl into NH⁴Cl.
   */
  baseline?: number
  /** Character spacing in px. */
  letterSpacing?: number
  highlight?: string
}

export interface TextParagraph {
  runs: TextRun[]
  align: 'left' | 'center' | 'right' | 'justify'
  /**
   * Line height as CSS accepts it.
   *
   * A number is a multiple of the font size, a string carries its unit. The
   * distinction matters: <a:spcPts val="3000"/> is an absolute 30px, and handing
   * React the bare number 30 means thirty times the font size, not thirty pixels.
   */
  lineHeight?: number | string
  /** Space before and after the paragraph, in px. */
  spaceBefore?: number
  spaceAfter?: number
  /** Indent level, 0 based. */
  level: number
  /** Bullet glyph, when the paragraph is a list item. */
  bullet?: { char: string; indent: number }
  /** Numbering, rendered as a literal prefix by the parser. */
  numberPrefix?: string
}

export interface TextBody {
  paragraphs: TextParagraph[]
  /** Inner padding of the text frame, in px. */
  inset: { left: number; right: number; top: number; bottom: number }
  /** Vertical anchoring of the whole block. */
  anchor: 'top' | 'middle' | 'bottom'
  /** True when the text should wrap inside the frame. */
  wrap: boolean
  /** Rotation of the text body itself, degrees. */
  rotation?: number
  /**
   * True when the text runs vertically.
   *
   * Chinese and Japanese decks set this for a vertical column of text, and a deck whose
   * page 2 is a vertical poem renders as one long horizontal line without it. The flag is
   * a direction, not a rotation: the frame keeps its own box and the glyphs are laid out
   * top to bottom inside it.
   */
  vertical?: boolean
}

/** Which way a block arrow points, and how many heads it has. */
export type ArrowDirection =
  | 'right'
  | 'left'
  | 'up'
  | 'down'
  | 'leftRight'
  | 'upDown'
  | 'quad'
  | 'leftRightUp'

export type ShapeGeometry =
  | { kind: 'rect'; radius?: number }
  | { kind: 'ellipse' }
  | { kind: 'triangle' }
  | { kind: 'diamond' }
  | { kind: 'line'; from: Point; to: Point }
  /**
   * A block arrow. The direction decides the outline: a single-headed arrow and a
   * double-headed one are different shapes, not one shape rotated.
   */
  | { kind: 'arrow'; direction: ArrowDirection }
  | { kind: 'roundRect'; radius: number }
  | { kind: 'chevron' }
  | { kind: 'star' }
  | { kind: 'polygon'; points: Point[] }
  /**
   * A multiply sign: two crossed strokes, drawn as an outline so a filled shape shows a
   * cross rather than a solid block. PowerPoint's mathMultiply is exactly this, and
   * falling back to a rectangle put an opaque slab over the artwork underneath.
   */
  | { kind: 'multiply' }
  /**
   * A connector that bends once on its way across.
   *
   * Kept apart from 'line' because the two draw differently: a line is a single stroke
   * corner to corner, a bent connector is a polyline with a corner in it. Rendering the
   * latter as the former drew a diagonal across the box, which is not the same shape.
   */
  | { kind: 'bentConnector'; vertical: boolean }
  /** Anything we do not model precisely falls back to a rectangle. */
  | { kind: 'unknown' }

export interface ShapeBase {
  /** Shape id from the XML, used by the animation engine to target elements. */
  id: string
  name?: string
  rect: Rect
  /** Rotation in degrees around the centre. */
  rotation?: number
  flipH?: boolean
  flipV?: boolean
  /**
   * What happens when this element is clicked.
   *
   * A deck can put buttons on a slide — a "back" arrow in the corner, numbered tabs along
   * the bottom — and they are ordinary shapes carrying an a:hlinkClick. Without this the
   * shapes render and simply do nothing, which reads as a broken program rather than as an
   * unparsed feature.
   *
   * Only one of the three is set: a link either goes to a slide, opens a URL, or runs a
   * built-in action.
   */
  hyperlink?: Hyperlink
}

/** Where a click on an element goes. */
export interface Hyperlink {
  /** Target slide, zero based, in presentation order rather than file-name order. */
  slideIndex?: number
  /** External address, for a link that leaves the deck. */
  url?: string
  /** A navigation action with no explicit target. */
  action?: HyperlinkAction
}

/**
 * The built-in navigation actions.
 *
 * These carry no target slide: the destination depends on where the presenter is standing,
 * so it is resolved at click time rather than when the deck is parsed.
 */
export type HyperlinkAction = 'next' | 'prev' | 'first' | 'last'

export interface ShapeElement extends ShapeBase {
  type: 'shape'
  geometry: ShapeGeometry
  fill: Paint
  border?: Border
  text?: TextBody
  /** Shadow preset, rendered as a CSS box-shadow when present. */
  shadow?: boolean
}

export interface PictureElement extends ShapeBase {
  type: 'picture'
  /** URL produced by the host's pptxUrl(), e.g. http://pptx.localhost/<deckId>/ppt/media/... */
  src: string
  /** Source cropping as fractions of the image, 0..1. */
  crop?: { left: number; top: number; right: number; bottom: number }
  border?: Border
}

/** The four edges of a table cell, each stated separately in OOXML. */
export interface CellBorders {
  left?: Border
  right?: Border
  top?: Border
  bottom?: Border
}

export interface TableCell {
  text?: TextBody
  fill?: Paint
  border?: Border
  /**
   * The cell's own edges, from a:lnL / a:lnR / a:lnT / a:lnB.
   *
   * A cell states its borders as four separate elements, not as the single a:ln a shape
   * uses. Reading only a:ln found none of them, which is why the page 35 table lost its
   * grid entirely.
   */
  borders?: CellBorders
  gridSpan: number
  rowSpan: number
  /** True when this cell is covered by a merge from an earlier cell. */
  merged: boolean
}

export interface TableElement extends ShapeBase {
  type: 'table'
  columnWidths: number[]
  rowHeights: number[]
  rows: TableCell[][]
}

export interface GroupElement extends ShapeBase {
  type: 'group'
  children: SlideElement[]
}

export type SlideElement = ShapeElement | PictureElement | TableElement | GroupElement

/** One click-advanced step of a slide's animation timeline. */
export interface AnimationStep {
  /** 1 based, matching the order the presenter advances through. */
  index: number
  effects: AnimationEffect[]
}

/**
 * A motion path, in slide pixels.
 *
 * OOXML writes paths as normalised fractions of the slide box with a compact
 * command language. They are converted to pixels at parse time so the renderer
 * never has to know about the normalisation.
 */
export interface MotionPath {
  /** SVG path commands in slide pixels, relative to the shape's own origin. */
  d: string
  /** Total length in px, filled in by the renderer once it can measure. */
  length?: number
  /** True when the path should run back to its start after finishing. */
  autoReverse?: boolean
  /** How many times the path repeats. 1 means once. */
  repeatCount?: number
  /** Acceleration and deceleration as fractions of the duration. */
  accel?: number
  decel?: number
}

export interface AnimationEffect {
  /** Shape id the effect applies to. */
  targetId: string
  /** Paragraph range inside the target, when the effect is text-level. */
  paragraphRange?: { start: number; end: number }
  kind: 'enter' | 'exit' | 'emphasis' | 'motion'
  /** Visual preset, mapped to a CSS animation. Motion uses the path instead. */
  preset: 'appear' | 'fade' | 'fly' | 'wipe' | 'zoom' | 'spin' | 'pulse' | 'path'
  /** Direction for fly and wipe. */
  direction?: 'left' | 'right' | 'up' | 'down'
  /** Delay in ms from the start of its step. */
  delay: number
  /** Duration in ms. */
  duration: number
  /** Set for kind === 'motion'. */
  motion?: MotionPath
}

/** A click-triggered animation track, keyed by the shape that starts it. */
export interface TriggerTrack {
  /** Shape id of the button the audience clicks. */
  triggerId: string
  /** Steps revealed by successive clicks on that button. */
  steps: AnimationStep[]
  /** True when the track restarts after its last step instead of holding. */
  restart?: boolean
}

/** A slide transition, applied when entering the slide. */
export interface SlideTransition {
  type: 'fade' | 'push' | 'wipe' | 'cover' | 'pull' | 'zoom' | 'split' | 'cut'
  /** Direction for the directional types. */
  direction?: 'left' | 'right' | 'up' | 'down'
  /** Duration in ms. */
  duration: number
}

export interface SlideModel {
  index: number
  size: Size
  background?: Paint
  elements: SlideElement[]
  steps: AnimationStep[]
  /** Click-triggered tracks, keyed by the button shape id. */
  triggers: Record<string, TriggerTrack>
  /** Transition to play when this slide is entered. */
  transition?: SlideTransition
  /** True when charts, SmartArt, equations or OLE were met on this slide. */
  hasComplexObjects: boolean
  /** Layout and master names, kept for diagnostics. */
  layoutName?: string
}

export interface NativeDeck {
  deckId: string
  /** Slide size in px. */
  size: Size
  slideCount: number
  /** Internal paths of each slide part, in presentation order. */
  slidePaths: string[]
  /** True when at least one slide has complex objects. */
  hasComplexObjects: boolean
}

/** Which elements are visible, and how they animate, for a given step. */
export interface StepState {
  visible: Set<string>
  /** Element id to the animation it should play when it appears. */
  entering: Map<string, AnimationEffect>
  /** Element id to the animation it should play when it leaves. */
  leaving: Map<string, AnimationEffect>
  /** Element id to the path motion to run. */
  moving: Map<string, AnimationEffect>
  /** Paragraph ranges that are still hidden on a partially revealed text box. */
  hiddenParagraphs: Map<string, Array<{ start: number; end: number }>>
}