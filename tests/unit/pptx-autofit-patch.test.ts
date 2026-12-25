import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * The patched renderer lets spAutoFit grow from the authored size, but only within a
 * small font-metric tolerance: the authored box is what PowerPoint fitted when it saved
 * the file, so a narrow frame must not widen into its neighbours (evo p27 note box grew
 * 40% -> 97% and covered the table).
 *
 * This checks the installed renderer rather than just the patch file: a frozen clean
 * install must apply the patch before the suite runs.
 */
const renderer = readFileSync(
  resolve(__dirname, '../../node_modules/@extend-ai/react-pptx/dist/index.js'),
  'utf8'
)

describe('react-pptx shape autofit patch', () => {
  it('lets spAutoFit grow from the authored width while keeping that width as its minimum', () => {
    expect(renderer).toContain('const growsToFitWidth = growsToFitText && !(node.columnCount && node.columnCount > 1);')
    expect(renderer).toContain('const minimumWidth = element.style.width;')
    expect(renderer).toContain('element.style.width = "max-content";')
    expect(renderer).toContain('element.style.minWidth = minimumWidth;')
  })

  it('caps only an unrotated top-level slide shape that already fits its source bounds', () => {
    expect(renderer).toContain(
      'const slideCoordinate = coordinate.scaleX === void 0 && coordinate.scaleY === void 0 && coordinate.x === 0 && coordinate.y === 0 && coordinate.width === this.presentation.size.widthEmu && coordinate.height === this.presentation.size.heightEmu;'
    )
    expect(renderer).toContain(
      'const canBoundAutoFitWidth = slideCoordinate && Math.abs(node.transform.rotation ?? 0) < 0.001;'
    )
    expect(renderer).toContain(
      'const fitWidthCeiling = Math.min(remainingWidth, authoredWidth * 1.06);'
    )
    // A group can have a child coordinate numerically identical to the slide's dimensions.
    // The renderer marks those child calls with scaleX/scaleY; they are not root coordinates.
    expect(renderer).toContain('coordinate.scaleX === void 0 && coordinate.scaleY === void 0')
    expect(renderer).toContain('if (canBoundAutoFitWidth) element.style.maxWidth = (fitWidthCeiling / coordinate.width * 100) + "%";')
  })

  it('lets non-column text contribute its natural width', () => {
    expect(renderer).toContain('textBody.style.width = growsToFitWidth ? "max-content" : "100%";')
    expect(renderer).toContain('textBody.style.maxWidth = growsToFitWidth ? "100%" : "";')
    expect(renderer).toContain('if (growsToFitWidth) {')
    expect(renderer).toContain('textContent.style.width = "max-content";')
    expect(renderer).toContain('textContent.style.maxWidth = "100%";')
  })

  it('keeps the single-line factor on stated percentages (150% -> 1.725)', () => {
    // A text box that states 100% must occupy the same single-line box PowerPoint gives it;
    // an answer frame positioned for that box lands on its underline only with the factor.
    // Removing the factor moved question lines up while answer frames stayed lower, which
    // is the answer-offset regression seen on the chromosome courseware.
    expect(renderer).toContain('return String(value.value * POWERPOINT_SINGLE_LINE_HEIGHT * (1 - reduction));')
    expect(renderer).toContain('return value >= 50 ? `${value * POWERPOINT_SINGLE_LINE_HEIGHT * (1 - reduction)}%` : `${value}pt`;')
  })
})
