import type {
  AnimationEffect,
  ArrowDirection,
  Border,
  Hyperlink,
  HyperlinkAction,
  Paint,
  PictureElement,
  ShapeElement,
  SlideElement,
  TableCell,
  TableElement,
  TextBody,
  TextParagraph,
  TextRun
} from '../lib/pptx/types'

interface PptxElementProps {
  element: SlideElement
  visible: boolean
  animation?: AnimationEffect
  /** Translation from a motion path, in slide pixels. */
  offset?: { x: number; y: number }
  hiddenParagraphs?: Array<{ start: number; end: number }>
  showAll: boolean
  /** True when this shape starts a trigger track. */
  isTrigger?: boolean
  onTrigger?: (id: string) => void
  /**
   * Navigate to a slide by index, for a shape carrying a hyperlink.
   *
   * Absent in surfaces that cannot navigate — a thumbnail, the preview pane — so a link
   * there is inert rather than moving a deck nobody is presenting.
   */
  onNavigateSlide?: (index: number) => void
  /** Follow a hyperlink's built-in action. */
  onNavigateAction?: (action: HyperlinkAction) => void
  /** Open an external address. */
  onOpenUrl?: (url: string) => void
  /**
   * True while an ink tool is active.
   *
   * A link must not fire in that mode: the presenter is drawing, and a stroke that starts
   * on a button would otherwise jump the page instead of laying down ink.
   */
  inkActive?: boolean
  /**
   * Whether an ancestor's flip leaves this element mirrored.
   *
   * Passed down rather than read from the element, because a flip belongs to the whole
   * subtree: a shape nested two groups deep inherits both flips, and two of them cancel.
   */
  inheritedFlipH?: boolean
  inheritedFlipV?: boolean
}

/**
 * A colour with an alpha applied, as CSS rgba().
 *
 * The alpha has to be folded into the colour rather than set as a separate opacity,
 * because opacity applies to the element and everything inside it — a shape's text
 * would fade with its fill. rgba() affects only the fill.
 */
function withAlpha(color: string, alpha: number | undefined): string {
  // Fully opaque needs no rgba: leaving the hex alone keeps the common case unchanged
  // and the value short. Only a real transparency is worth converting.
  if (alpha === undefined || alpha >= 1) return color
  const hex = /^#([0-9a-f]{6})$/i.exec(color)
  if (!hex) return color
  const value = parseInt(hex[1], 16)
  const r = (value >> 16) & 255
  const g = (value >> 8) & 255
  const b = value & 255
  return 'rgba(' + r + ', ' + g + ', ' + b + ', ' + alpha + ')'
}

/**
 * CSS value for a paint, including gradients.
 *
 * Alpha is honoured. A deck uses a 25% fill as a tint over what is behind it, and
 * drawing it opaque buried the colour underneath — on page 4 a green-grey became a
 * near-black blue. The check is `!== undefined` rather than truthy because 0 is a
 * meaningful alpha: it means fully transparent, not "no alpha".
 */
export function paintToCss(paint: Paint | undefined): string {
  if (!paint) return 'transparent'
  if (paint.kind === 'none') return 'transparent'
  if (paint.kind === 'solid') return withAlpha(paint.color ?? 'transparent', paint.alpha)
  if (paint.kind === 'gradient' && paint.stops && paint.stops.length >= 2) {
    const angle = paint.angle ?? 90
    const stops = paint.stops
      .map((s) => `${withAlpha(s.color, s.alpha)} ${Math.round(s.offset * 100)}%`)
      .join(', ')
    return `linear-gradient(${angle}deg, ${stops})`
  }
  if (paint.kind === 'image' && paint.imageRef) {
    return `url("${paint.imageRef}") center/${paint.imageMode === 'tile' ? 'auto' : 'cover'}`
  }
  return 'transparent'
}

/** CSS animation name and transform origin for an effect. */
function animationStyle(effect: AnimationEffect | undefined): React.CSSProperties {
  if (!effect) return {}
  const duration = effect.duration > 0 ? effect.duration : 400
  const delay = effect.delay > 0 ? effect.delay : 0

  // Motion is driven by requestAnimationFrame rather than CSS, so it has no entry.
  if (effect.preset === 'path') return {}

  // An exit effect must animate towards hidden. Using the entrance keyframes here is
  // what made a cover block fade back in and stay opaque over the answer.
  const prefix = effect.kind === 'exit' ? 'pptx-exit-' : 'pptx-'

  const presets: Record<AnimationEffect['preset'], string> = {
    appear: effect.kind === 'exit' ? 'pptx-exit-fade' : 'pptx-appear',
    fade: prefix + 'fade',
    fly: prefix + 'fly-' + (effect.direction ?? 'left'),
    wipe: prefix + 'wipe-' + (effect.direction ?? 'left'),
    zoom: prefix + 'zoom',
    spin: prefix + 'spin',
    pulse: 'pptx-pulse',
    path: 'none'
  }

  return {
    animationName: presets[effect.preset],
    animationDuration: duration + 'ms',
    animationDelay: delay + 'ms',
    // forwards is what holds the final state: without it the element snaps back to
    // its pre-animation opacity the moment the animation ends.
    animationFillMode: 'forwards',
    animationTimingFunction: 'ease-out'
  }
}

function baseStyle(
  element: SlideElement,
  visible: boolean,
  offset?: { x: number; y: number }
): React.CSSProperties {
  const style: React.CSSProperties = {
    position: 'absolute',
    left: element.rect.x,
    top: element.rect.y,
    width: element.rect.width,
    height: element.rect.height,
    // Hidden elements keep their box so layout never shifts as steps advance.
    visibility: visible ? 'visible' : 'hidden'
  }
  // A motion path translates the shape away from its authored position.
  if (offset && (offset.x !== 0 || offset.y !== 0)) {
    style.left = element.rect.x + offset.x
    style.top = element.rect.y + offset.y
  }
  if (element.rotation) {
    style.transform = `rotate(${element.rotation}deg)`
    style.transformOrigin = 'center center'
  }
  // Groups are flipped by this same rule, not by a per-child pass.
  //
  // A group's children were positioned inside the group's own box when the deck was
  // parsed, so mirroring that box mirrors all of them together and preserves the spacing
  // between them. Flipping each child instead would mirror the gaps as well and pull the
  // arrangement apart — and on a group whose children are already absolute in slide
  // coordinates it would do nothing at all.
  //
  // The scale is applied about the group's centre, which is where the format puts the
  // origin for a mirrored frame.
  if (element.flipH || element.flipV) {
    const parts: string[] = []
    if (element.rotation) parts.push(`rotate(${element.rotation}deg)`)
    parts.push(`scaleX(${element.flipH ? -1 : 1})`, `scaleY(${element.flipV ? -1 : 1})`)
    style.transform = parts.join(' ')
    style.transformOrigin = 'center center'
  }
  return style
}

/**
 * The transform that cancels an enclosing mirror, or undefined when there is none.
 *
 * Reflecting about the text box's own centre restores left-to-right glyph order inside a
 * horizontally flipped parent. Line boxes, wrapping and alignment are computed by the
 * layout engine before this transform applies, so they are unaffected: only the painted
 * glyphs are reflected back.
 */
function textUnmirror(flipH?: boolean, flipV?: boolean): string | undefined {
  if (!flipH && !flipV) return undefined
  const parts: string[] = []
  if (flipH) parts.push('scaleX(-1)')
  if (flipV) parts.push('scaleY(-1)')
  return parts.join(' ')
}

/** Render a text body, hiding paragraphs a step has not revealed yet. */
function TextBlock({
  body,
  hidden,
  flipH,
  flipV
}: {
  body: TextBody
  hidden?: Array<{ start: number; end: number }>
  /** True when the accumulated flip leaves the box mirrored horizontally. */
  flipH?: boolean
  /** True when the accumulated flip leaves the box mirrored vertically. */
  flipV?: boolean
}): React.JSX.Element {
  const isHidden = (index: number): boolean => {
    if (!hidden) return false
    return hidden.some((range) => index >= range.start && index <= range.end)
  }

  return (
    <div
      className="pptx-text"
      data-vertical={body.vertical ? 'true' : undefined}
      style={{
        // Undo the mirror an enclosing flip put on this text.
        //
        // PowerPoint's flipH/flipV mirror a shape's geometry, not its glyphs: a flipped
        // group shows its text the right way round. Rendering the flip as a CSS scale on
        // the group therefore mirrored every character inside it, which is why a question
        // mark on page 22 came out as "؟".
        //
        // Reflecting the text box about its own centre cancels the mirror for the glyphs
        // while leaving the box exactly where the flip moved it. The origin has to be the
        // centre: any other origin would translate the text as well as unmirror it.
        transform: textUnmirror(flipH, flipV),
        transformOrigin: flipH || flipV ? 'center center' : undefined,
        padding: `${body.inset.top}px ${body.inset.right}px ${body.inset.bottom}px ${body.inset.left}px`,
        // The anchor runs along the flow axis, so a vertical body anchors across the box
        // rather than down it. The flex direction below already follows writing-mode, so
        // the same justifyContent value keeps meaning "start / centre / end of the flow".
        justifyContent: body.anchor === 'middle' ? 'center' : body.anchor === 'bottom' ? 'flex-end' : 'flex-start',
        whiteSpace: body.wrap ? 'pre-wrap' : 'pre',
        // Vertical Chinese and Japanese text: columns run right to left, glyphs upright.
        writingMode: body.vertical ? 'vertical-rl' : undefined,
        // In a vertical body the inline axis is vertical, so a line that would overflow
        // has to be allowed to grow downwards; without this the columns are clipped at
        // the frame's width and the last characters vanish.
        ...(body.vertical ? { height: '100%', maxWidth: '100%' } : {})
      }}
    >
      {body.paragraphs.map((paragraph, index) => (
        <Paragraph
          key={index}
          paragraph={paragraph}
          hidden={isHidden(index)}
          first={index === 0}
          last={index === body.paragraphs.length - 1}
        />
      ))}
    </div>
  )
}

/**
 * Font size and vertical alignment for a run, honouring the sign of its baseline.
 *
 * The sign is the whole point. `run.baseline ? 'super' : undefined` treated every
 * non-zero value as a superscript, so the 4 in NH₄Cl came out as NH⁴Cl. A positive
 * baseline raises the run, a negative one lowers it, and zero or absent means
 * ordinary text.
 *
 * A script is also drawn smaller — PowerPoint uses about 72% — and the shift is a
 * fraction of the parent size, so a run with no explicit size inherits one rather
 * than producing NaN.
 */
function scriptStyle(run: TextRun): React.CSSProperties {
  const baseline = run.baseline
  if (!baseline || baseline === 0) return { fontSize: run.size }

  const isSuper = baseline > 0
  const size = Number.isFinite(run.size) && run.size > 0 ? run.size : undefined
  return {
    // Fall back to the inherited size rather than multiplying undefined, and round:
    // 20 * 0.72 is 14.399999999999999 in binary floating point, which is noise in a
    // style attribute rather than a size anyone can see.
    fontSize: size === undefined ? undefined : Math.round(size * SCRIPT_SCALE * 100) / 100,
    verticalAlign: isSuper ? 'super' : 'sub'
  }
}

/** How much smaller a sub- or superscript is drawn than the text around it. */
const SCRIPT_SCALE = 0.72

function Paragraph({
  paragraph,
  hidden,
  first,
  last
}: {
  paragraph: TextParagraph
  hidden: boolean
  /** The first paragraph of its text body. */
  first: boolean
  /** The last paragraph of its text body. */
  last: boolean
}): React.JSX.Element {
  const style: React.CSSProperties = {
    textAlign: paragraph.align,
    lineHeight: paragraph.lineHeight,
    // PowerPoint does not add space before the first paragraph or after the last: the text
    // box is sized to the text, not to the text plus its outer margins. Applying both made a
    // four-question block about 1.5 lines taller than the box it was drawn for, which pushed
    // the later questions down and left the fixed-position answer marks floating above the
    // brackets they belong in.
    marginTop: first ? undefined : paragraph.spaceBefore,
    marginBottom: last ? undefined : paragraph.spaceAfter,
    marginLeft: paragraph.level * 18,
    display: hidden ? 'none' : undefined
  }

  return (
    <p className="pptx-para" style={style}>
      {paragraph.bullet ? (
        <span className="pptx-bullet" style={{ marginLeft: -paragraph.bullet.indent }}>
          {paragraph.bullet.char}
        </span>
      ) : null}
      {paragraph.runs.map((run, index) => (
        <span
          key={index}
          style={{
            fontWeight: run.bold ? 700 : undefined,
            fontStyle: run.italic ? 'italic' : undefined,
            textDecoration:
              [run.underline ? 'underline' : '', run.strike ? 'line-through' : '']
                .filter(Boolean)
                .join(' ') || undefined,
            ...scriptStyle(run),
            fontFamily: run.fontFamily,
            color: run.color,
            letterSpacing: run.letterSpacing,
            background: run.highlight
            // white-space is inherited from the paragraph, which sets it from
            // a:bodyPr@wrap. Setting pre-wrap here overrode wrap="none" for every run.
          }}
        >
          {run.text}
        </span>
      ))}
    </p>
  )
}

/**
 * The outline of a block arrow, as a percentage polygon.
 *
 * A double-headed arrow is its own outline: the shaft runs the full width with a head
 * at each end. Drawing it with the single-headed path and relying on flipH gave one
 * head and a shaft that stopped short, which is why the yellow arrows on pages 21 and
 * 22 looked wrong.
 *
 * The vertical forms are the horizontal outline with the axes exchanged.
 */
function arrowClip(direction: ArrowDirection): string {
  // Head depth and shaft half-width, as a fraction of the long / short axis.
  const head = 0.4
  const shaft = 0.25
  const lo = 50 - shaft * 100
  const hi = 50 + shaft * 100
  const near = (1 - head) * 100
  const far = head * 100

  const right = `0% ${lo}%, ${near}% ${lo}%, ${near}% 0%, 100% 50%, ${near}% 100%, ${near}% ${hi}%, 0% ${hi}%`
  const left = `100% ${lo}%, ${far}% ${lo}%, ${far}% 0%, 0% 50%, ${far}% 100%, ${far}% ${hi}%, 100% ${hi}%`
  const leftRight = `0% 50%, ${far}% 0%, ${far}% ${lo}%, ${near}% ${lo}%, ${near}% 0%, 100% 50%, ${near}% 100%, ${near}% ${hi}%, ${far}% ${hi}%, ${far}% 100%`
  const down = `${lo}% 0%, ${lo}% ${near}%, 0% ${near}%, 50% 100%, 100% ${near}%, ${hi}% ${near}%, ${hi}% 0%`
  const up = `${lo}% 100%, ${lo}% ${far}%, 0% ${far}%, 50% 0%, 100% ${far}%, ${hi}% ${far}%, ${hi}% 100%`
  const upDown = `50% 0%, 100% ${far}%, ${hi}% ${far}%, ${hi}% ${near}%, 100% ${near}%, 50% 100%, 0% ${near}%, ${lo}% ${near}%, ${lo}% ${far}%, 0% ${far}%`

  switch (direction) {
    case 'left':
      return `polygon(${left})`
    case 'up':
      return `polygon(${up})`
    case 'down':
      return `polygon(${down})`
    case 'leftRight':
      return `polygon(${leftRight})`
    case 'upDown':
      return `polygon(${upDown})`
    // The multi-headed forms keep the horizontal shaft: a full four-way outline is not
    // worth the extra points for how rarely it appears in a teaching deck.
    case 'quad':
    case 'leftRightUp':
      return `polygon(${leftRight})`
    default:
      return `polygon(${right})`
  }
}

function shapeClip(shape: ShapeElement): React.CSSProperties {
  switch (shape.geometry.kind) {
    case 'ellipse':
      return { borderRadius: '50%' }
    case 'roundRect':
      return { borderRadius: shape.geometry.radius }
    case 'triangle':
      return { clipPath: 'polygon(50% 0%, 100% 100%, 0% 100%)' }
    case 'diamond':
      return { clipPath: 'polygon(50% 0%, 100% 50%, 50% 100%, 0% 50%)' }
    case 'chevron':
      return { clipPath: 'polygon(0% 0%, 75% 0%, 100% 50%, 75% 100%, 0% 100%, 25% 50%)' }
    case 'arrow':
      return { clipPath: arrowClip(shape.geometry.direction) }
    case 'star':
      return {
        clipPath:
          'polygon(50% 0%, 61% 35%, 98% 35%, 68% 57%, 79% 91%, 50% 70%, 21% 91%, 32% 57%, 2% 35%, 39% 35%)'
      }
    case 'polygon':
      return {
        clipPath:
          'polygon(' +
          shape.geometry.points.map((p) => `${(p.x / shape.rect.width) * 100}% ${(p.y / shape.rect.height) * 100}%`).join(', ') +
          ')'
      }
    case 'multiply':
      return { clipPath: MULTIPLY_CLIP }
    default:
      return {}
  }
}

/**
 * A multiply sign, as an outline.
 *
 * Twelve points: four at the corners of the box (where the stroke arms end) and eight
 * where the arms cross. Two bars drawn corner to corner and rotated 45 degrees is what
 * the shape actually is; this single polygon is the same silhouette without needing two
 * elements and a rotation, and it keeps the four corners of the box empty so whatever is
 * behind the sign still shows through.
 *
 * It is a clip path rather than a stroke because the shape carries a fill — a multiply
 * sign in a deck is usually a solid red or grey glyph, not a thin line.
 */
export const MULTIPLY_CLIP =
  'polygon(20% 0%, 50% 30%, 80% 0%, 100% 20%, 70% 50%, 100% 80%, 80% 100%, 50% 70%, 20% 100%, 0% 80%, 30% 50%, 0% 20%)'

/**
 * The corner path of a bent connector, in a 0..100 box.
 *
 * Drawn left-to-right (or top-to-bottom) with the turn halfway along, which is what
 * bentConnector3 does when its box has no thickness in the other axis — the usual way an
 * elbow is authored.
 *
 * flipH and flipV are deliberately not applied here. They are already applied once, as a
 * CSS scale on the element box in baseStyle; folding them in as well would mirror the
 * path a second time and leave the elbow pointing the original way.
 */
export function bentConnectorPath(vertical: boolean): string {
  return vertical ? 'M 0 0 L 0 50 L 100 50 L 100 100' : 'M 0 0 L 50 0 L 50 100 L 100 100'
}

/**
 * One arrowhead definition.
 *
 * The marker uses markerUnits="strokeWidth" so the head scales with the line the way
 * PowerPoint draws it, and markerWidth/Height are in that same unit.
 */
function ArrowMarker({
  id,
  type,
  color
}: {
  id: string
  type: NonNullable<Border['tail']>
  color: string
}): React.JSX.Element {
  const shape =
    type === 'oval' ? (
      <circle cx={5} cy={5} r={4} fill={color} />
    ) : type === 'diamond' ? (
      <path d="M5 0 L10 5 L5 10 L0 5 Z" fill={color} />
    ) : type === 'stealth' ? (
      <path d="M0 0 L10 5 L0 10 L3 5 Z" fill={color} />
    ) : type === 'arrow' ? (
      <path d="M0 0 L10 5 L0 10 L2.5 5 Z" fill={color} />
    ) : (
      <path d="M0 0 L10 5 L0 10 Z" fill={color} />
    )
  return (
    <marker
      id={id}
      viewBox="0 0 10 10"
      refX={type === 'oval' ? 9 : 10}
      refY={5}
      markerWidth={3}
      markerHeight={3}
      markerUnits="strokeWidth"
      orient="auto-start-reverse"
    >
      {shape}
    </marker>
  )
}

function renderShape(
  shape: ShapeElement,
  hiddenParagraphs?: Array<{ start: number; end: number }>,
  flipH?: boolean,
  flipV?: boolean
): React.JSX.Element {
  const fill = paintToCss(shape.fill)
  const border = shape.border
  // A bent connector is drawn like a line — same stroke, same arrowheads — but along a
  // path with a corner instead of corner to corner. Both go through the SVG branch below
  // because both are strokes, not filled outlines; only the geometry of the stroke differs.
  const isBent = shape.geometry.kind === 'bentConnector'
  const isLine = shape.geometry.kind === 'line' || isBent

  if (isLine) {
    const stroke = border ? paintToCss(border.paint) : '#000'
    const width = border?.width ?? 1
    // A straight connector can be authored with zero width or height, which makes a
    // percentage-based viewBox collapse and the line disappear. Give the SVG a real
    // box of at least one pixel and let the overflow show the arrowheads.
    const markerId = 'pptx-arrow-' + (shape.id || 'line')
    return (
      <svg
        width="100%"
        height="100%"
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
        style={{ overflow: 'visible', minWidth: 1, minHeight: 1 }}
      >
        <defs>
          {border?.tail ? <ArrowMarker id={markerId + '-tail'} type={border.tail} color={stroke} /> : null}
          {border?.head ? <ArrowMarker id={markerId + '-head'} type={border.head} color={stroke} /> : null}
        </defs>
        {isBent ? (
          <path
            // A polyline with one corner. Same rule as the line below: flipH/flipV are
            // applied once, as a CSS scale on the element box in baseStyle, so the path
            // is always authored in the unmirrored direction.
            d={bentConnectorPath(shape.geometry.kind === 'bentConnector' && shape.geometry.vertical)}
            fill="none"
            stroke={stroke}
            strokeWidth={width}
            vectorEffect="non-scaling-stroke"
            strokeLinejoin="round"
            strokeDasharray={
              border?.dash === 'dash' ? '6 4' : border?.dash === 'dot' ? '2 3' : border?.dash === 'dashDot' ? '6 3 2 3' : undefined
            }
            markerStart={border?.head ? `url(#${markerId}-head)` : undefined}
            markerEnd={border?.tail ? `url(#${markerId}-tail)` : undefined}
          />
        ) : (
          <line
            // Always drawn corner to corner. flipH/flipV are applied once, as a CSS
            // scale on the element box in baseStyle; swapping the endpoints here as
            // well would flip the line twice and leave it pointing the original way.
            x1={0}
            y1={0}
            x2={100}
            y2={100}
            stroke={stroke}
            strokeWidth={width}
            vectorEffect="non-scaling-stroke"
            strokeDasharray={
              border?.dash === 'dash' ? '6 4' : border?.dash === 'dot' ? '2 3' : border?.dash === 'dashDot' ? '6 3 2 3' : undefined
            }
            markerStart={border?.head ? `url(#${markerId}-head)` : undefined}
            markerEnd={border?.tail ? `url(#${markerId}-tail)` : undefined}
          />
        )}
      </svg>
    )
  }

  return (
    <div
      style={{
        position: 'absolute',
        inset: 0,
        background: fill,
        border: border ? `${border.width}px solid ${paintToCss(border.paint)}` : undefined,
        borderStyle: border?.dash === 'dash' ? 'dashed' : border?.dash === 'dot' ? 'dotted' : undefined,
        boxShadow: shape.shadow ? '0 2px 8px rgba(0,0,0,0.18)' : undefined,
        ...shapeClip(shape)
      }}
    >
      {shape.text ? (
        <TextBlock body={shape.text} hidden={hiddenParagraphs} flipH={flipH} flipV={flipV} />
      ) : null}
    </div>
  )
}

/**
 * Hide an image the webview cannot decode.
 *
 * Chromium draws its own broken-image icon for a source it fails to load, which on a
 * slide reads as a defect rather than as a missing asset. A TIFF is transcoded before it
 * reaches here, but a deck can also carry EMF/WMF or a corrupt part, and those still fail.
 *
 * The element is hidden rather than replaced with a placeholder: the slide already has
 * the shape behind it, and an empty box is closer to the original than an icon.
 */
function hideBrokenImage(event: React.SyntheticEvent<HTMLImageElement>): void {
  const img = event.currentTarget
  // A zero-size box keeps the layout the same while removing the icon.
  img.style.display = 'none'
  // Marked so a test can tell a hidden image from one that never rendered.
  img.setAttribute('data-broken', 'true')
}

function renderPicture(pic: PictureElement): React.JSX.Element {
  const crop = pic.crop
  const hasCrop = !!crop && (crop.left !== 0 || crop.top !== 0 || crop.right !== 0 || crop.bottom !== 0)

  if (!hasCrop) {
    // No a:srcRect means the picture is stretched to fill its box, which is what
    // <a:stretch><a:fillRect/></a:stretch> asks for. 'cover' instead cropped the
    // image to preserve its aspect ratio, cutting the top and bottom off a diagram
    // that the author had already sized to fit.
    return (
      <img
        src={pic.src}
        alt=""
        style={{ width: '100%', height: '100%', objectFit: 'fill', display: 'block' }}
        draggable={false}
        onError={hideBrokenImage}
      />
    )
  }

  // With a crop, scale the image up by the reciprocal of the kept fraction and pull it
  // back by the trimmed edge.
  //
  // The offset must be left/top, not margin. A percentage margin — including margin-top —
  // resolves against the containing block's WIDTH (CSS 2.1 §8.3), so a vertical offset
  // written as a percentage of the image height was being applied as a percentage of its
  // width. On page 26 that put all seven heavily cropped figures out of place vertically.
  // A percentage top resolves against the containing block's height, which is what a
  // vertical crop offset means.
  const keepX = Math.max(0.01, 1 - crop.left - crop.right)
  const keepY = Math.max(0.01, 1 - crop.top - crop.bottom)
  const wScale = 1 / keepX
  const hScale = 1 / keepY

  return (
    <div style={{ position: 'relative', width: '100%', height: '100%', overflow: 'hidden' }}>
      <img
        src={pic.src}
        alt=""
        style={{
          position: 'absolute',
          display: 'block',
          objectFit: 'fill',
          left: -crop.left * wScale * 100 + '%',
          top: -crop.top * hScale * 100 + '%',
          width: wScale * 100 + '%',
          height: hScale * 100 + '%'
        }}
        draggable={false}
        onError={hideBrokenImage}
      />
    </div>
  )
}

/**
 * The CSS borders for one table cell.
 *
 * A cell states its four edges separately (a:lnL, a:lnR, a:lnT, a:lnB), and each may
 * differ — a header row often has a rule beneath it and nothing else. A single border
 * shorthand cannot express that, which is why the whole grid disappeared once the parser
 * stopped looking for an a:ln that a cell never has.
 *
 * An edge the cell does not state falls back to a hairline, so a table whose borders the
 * deck leaves to the table style still reads as a grid rather than as floating text.
 */
function cellBorderStyle(cell: TableCell): React.CSSProperties {
  const fallback = '1px solid rgba(0,0,0,0.15)'
  const edges = cell.borders
  if (!edges) {
    // Nothing stated at all: keep the whole grid visible with the neutral hairline.
    return { border: fallback }
  }
  const css = (border: Border | undefined): string => {
    if (!border) return fallback
    const style = border.dash === 'dash' ? 'dashed' : border.dash === 'dot' ? 'dotted' : 'solid'
    return border.width + 'px ' + style + ' ' + paintToCss(border.paint)
  }
  return {
    borderLeft: css(edges.left),
    borderRight: css(edges.right),
    borderTop: css(edges.top),
    borderBottom: css(edges.bottom)
  }
}

function renderTable(table: TableElement): React.JSX.Element {
  const totalWidth = table.columnWidths.reduce((a, b) => a + b, 0) || table.rect.width
  const totalHeight = table.rowHeights.reduce((a, b) => a + b, 0) || table.rect.height

  return (
    <table
      className="pptx-table"
      style={{
        width: '100%',
        height: '100%',
        tableLayout: 'fixed',
        borderCollapse: 'collapse'
      }}
    >
      <colgroup>
        {table.columnWidths.map((w, i) => (
          <col key={i} style={{ width: `${(w / totalWidth) * 100}%` }} />
        ))}
      </colgroup>
      <tbody>
        {table.rows.map((row, rowIndex) => (
          <tr key={rowIndex} style={{ height: `${(table.rowHeights[rowIndex] / totalHeight) * 100}%` }}>
            {row.map((cell, cellIndex) => {
              if (cell.merged) return null
              return (
                <td
                  key={cellIndex}
                  colSpan={cell.gridSpan > 1 ? cell.gridSpan : undefined}
                  rowSpan={cell.rowSpan > 1 ? cell.rowSpan : undefined}
                  style={{
                    background: paintToCss(cell.fill),
                    ...cellBorderStyle(cell),
                    verticalAlign: 'middle',
                    // The cell's padding lives on its text body, from a:tcPr's marL/marR/
                    // marT/marB. Padding here as well would double it.
                    padding: 0
                  }}
                >
                  {cell.text ? <TextBlock body={cell.text} /> : null}
                </td>
              )
            })}
          </tr>
        ))}
      </tbody>
    </table>
  )
}

/**
 * What a click on this element should do, or null when it should do nothing.
 *
 * Returns a closure rather than a description so the caller can simply run it: the three
 * kinds of link go to different places (a slide, a built-in action, an external address),
 * and resolving that here keeps the click handler free of the branching.
 *
 * Null is returned when the deck has a link this surface cannot follow — a thumbnail has
 * nowhere to navigate to. A link that cannot act must not look clickable.
 */
function clickTargetOf(
  hyperlink: Hyperlink | undefined,
  props: PptxElementProps
): (() => void) | null {
  if (!hyperlink) return null
  const { slideIndex, action, url } = hyperlink
  if (slideIndex !== undefined && props.onNavigateSlide) {
    const go = props.onNavigateSlide
    return () => go(slideIndex)
  }
  if (action && props.onNavigateAction) {
    const go = props.onNavigateAction
    return () => go(action)
  }
  if (url && props.onOpenUrl) {
    const open = props.onOpenUrl
    return () => open(url)
  }
  return null
}
/**
 * Render one slide element.
 *
 * Groups render their children in the group's own coordinate space, which the
 * parser has already normalised into slide pixels.
 */
export function PptxElement(props: PptxElementProps): React.JSX.Element | null {
  const { element, visible, animation, hiddenParagraphs, offset, isTrigger, onTrigger } = props
  const style = { ...baseStyle(element, visible, offset), ...animationStyle(animation) }

  // Flips accumulate down the tree by XOR: a group that is flipped inside another flipped
  // group is not mirrored at all, because two reflections cancel. This is the state the
  // text needs, not the geometry — the geometry is already handled by the CSS scale on
  // each element's own box.
  const flipH = (props.inheritedFlipH ?? false) !== (element.flipH ?? false)
  const flipV = (props.inheritedFlipV ?? false) !== (element.flipV ?? false)

  /**
   * The click a hyperlink asks for, or null when this element does not act on one.
   *
   * Drawing wins over navigating. A stroke that begins on a button is a stroke: the
   * presenter has an ink tool selected, and a page that jumped because the pen landed on a
   * link would interrupt exactly what they were doing. This is checked before anything
   * else, so in ink mode the element is not clickable at all — no handler, no cursor, no
   * stopPropagation — and the pointer event passes through to the canvas as if the link
   * were not there.
   */
  const navigate = props.inkActive ? null : clickTargetOf(element.hyperlink, props)

  if (element.type === 'group') {
    return (
      <div style={style}>
        {element.children.map((child, index) => (
          <PptxElement
            key={child.id || index}
            element={child}
            visible={visible}
            hiddenParagraphs={hiddenParagraphs}
            showAll={props.showAll}
            isTrigger={isTrigger}
            onTrigger={onTrigger}
            onNavigateSlide={props.onNavigateSlide}
            onNavigateAction={props.onNavigateAction}
            onOpenUrl={props.onOpenUrl}
            inkActive={props.inkActive}
            inheritedFlipH={flipH}
            inheritedFlipV={flipV}
          />
        ))}
      </div>
    )
  }

  // A trigger button must look clickable and must not let the click reach the
  // stage, where it would advance the slide instead of running its own track.
  if (isTrigger && onTrigger) {
    style.cursor = 'pointer'
  } else if (navigate) {
    // Only where a click would actually do something. A pointer cursor over an inert shape
    // is a promise the deck does not keep.
    style.cursor = 'pointer'
  }

  /**
   * The click handler for this element, or undefined when it has nothing to do.
   *
   * stopPropagation is not optional. The stage behind the slide advances on click, so a
   * link that let its event through would both navigate and turn the page — landing the
   * presenter one page past wherever the link pointed.
   *
   * A trigger keeps its own behaviour: it runs its track and must not also follow a link,
   * because a shape that is both would do two things on one click.
   */
  let onClick: ((event: React.MouseEvent) => void) | undefined
  if (isTrigger && onTrigger) {
    onClick = (event) => {
      event.stopPropagation()
      onTrigger(element.id)
    }
  } else if (navigate) {
    onClick = (event) => {
      event.stopPropagation()
      navigate()
    }
  }

  return (
    <div
      style={style}
      data-shape-id={element.id}
      data-trigger={isTrigger ? 'true' : undefined}
      data-hyperlink={navigate ? 'true' : undefined}
      onClick={onClick}
    >
      {element.type === 'shape' ? renderShape(element, hiddenParagraphs, flipH, flipV) : null}
      {element.type === 'picture' ? renderPicture(element) : null}
      {element.type === 'table' ? renderTable(element) : null}
    </div>
  )
}