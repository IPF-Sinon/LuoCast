import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * The patched renderer must make spAutoFit grow in both dimensions, as PowerPoint does.
 *
 * This checks the installed renderer rather than just the patch file: a frozen clean
 * install must apply the patch before the suite runs. Width is bounded only for direct,
 * unrotated slide children; groups are not clipping containers, rotated shapes have a wider
 * visual extent than their unrotated box, and multicolumn text has a separate layout rule.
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
      'const canBoundAutoFitWidth = slideCoordinate && Math.abs(node.transform.rotation ?? 0) < 0.001 && remainingWidth >= authoredWidth;'
    )
    // A group can have a child coordinate numerically identical to the slide's dimensions.
    // The renderer marks those child calls with scaleX/scaleY; they are not root coordinates.
    expect(renderer).toContain('coordinate.scaleX === void 0 && coordinate.scaleY === void 0')
    expect(renderer).toContain('if (canBoundAutoFitWidth) element.style.maxWidth = (remainingWidth / coordinate.width * 100) + "%";')
  })

  it('lets non-column text contribute its natural width', () => {
    expect(renderer).toContain('textBody.style.width = growsToFitWidth ? "max-content" : "100%";')
    expect(renderer).toContain('textBody.style.maxWidth = growsToFitWidth ? "100%" : "";')
    expect(renderer).toContain('if (growsToFitWidth) {')
    expect(renderer).toContain('textContent.style.width = "max-content";')
    expect(renderer).toContain('textContent.style.maxWidth = "100%";')
  })

  it('takes a stated percentage line height at face value (150% -> 1.5, not 1.725)', () => {
    // The renderer used to multiply the percentage again by its default single-line factor,
    // making every percentage-spaced paragraph 15% taller than the deck said.
    expect(renderer).toContain('return String(value.value * (1 - reduction));')
    expect(renderer).not.toContain('value.value * POWERPOINT_SINGLE_LINE_HEIGHT * (1 - reduction)')
  })
})
