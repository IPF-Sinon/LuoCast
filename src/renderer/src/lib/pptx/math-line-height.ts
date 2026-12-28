/**
 * Gives a line that carries an inline formula the height PowerPoint gives it.
 *
 * PowerPoint multiplies a line's *content* height by its line-spacing percentage, so a
 * paragraph that puts a stacked fraction (numerator over denominator) on one line is
 * taller there than on its plain lines. Chromium instead lays the whole paragraph out at
 * the stated line-height and lets the fraction overflow it: the extra height is lost,
 * every later line sits too high, and the answer frames - separate shapes at fixed
 * coordinates - end up below their blanks. Measured on the courseware, the answers step
 * by exactly 1.8em per line while the fraction line needs 1.5 x its own ink height.
 *
 * The fix is per line, not per paragraph: the paragraph is not split into line boxes by
 * the DOM, so the math run gets padding that grows only its own line box, and the runs
 * that share that line are shifted down by half of the growth so they stay centred
 * against the formula. A run that starts on the previous line and continues onto the
 * math line is split at the line break before the shift is applied.
 */

import { mathLineTarget } from './math-line-target'
export { POWERPOINT_SINGLE_LINE_HEIGHT, mathLineTarget } from './math-line-target'
export type { MathLineTarget } from './math-line-target'

/** The tallest ink box of the formula runs, in slide pixels. */
function inkHeightOf(span: HTMLElement, scale: number): number {
  const range = document.createRange()
  range.selectNodeContents(span)
  const rect = range.getBoundingClientRect()
  return rect.height / scale
}

/** Runs that sit on the same line share a top; 3px covers sub-pixel rounding. */
function groupByLine(spans: HTMLElement[]): HTMLElement[][] {
  const sorted = spans
    .map((span) => ({ span, top: span.getBoundingClientRect().top }))
    .sort((first, second) => first.top - second.top)
  const groups: HTMLElement[][] = []
  let lastTop = Number.NEGATIVE_INFINITY
  for (const item of sorted) {
    const last = groups[groups.length - 1]
    if (!last || Math.abs(item.top - lastTop) > 3) {
      groups.push([item.span])
      lastTop = item.top
    } else {
      last.push(item.span)
    }
  }
  return groups
}

/**
 * The font size the line is set in, which is the size its spacing percentage applies to.
 * The formula run can be smaller than the text around it; the line box is sized by the
 * text, so the largest run wins.
 */
function lineFontSize(line: HTMLElement): number {
  let size = 0
  for (const span of line.querySelectorAll<HTMLElement>(':scope > span')) {
    const value = Number.parseFloat(getComputedStyle(span).fontSize)
    if (value > size) size = value
  }
  return size
}

/** The line height the text runs on the line actually use. */
function textLineHeight(line: HTMLElement, fontSize: number): number {
  let height = 0
  for (const span of line.querySelectorAll<HTMLElement>(':scope > span')) {
    if (Number.parseFloat(getComputedStyle(span).fontSize) !== fontSize) continue
    const value = Number.parseFloat(getComputedStyle(span).lineHeight)
    if (value > height) height = value
  }
  return height
}

function shiftRun(span: HTMLElement, shift: number): void {
  span.style.position = 'relative'
  span.style.top = `${shift}px`
}

/**
 * Split a run that starts on an earlier line and continues onto the formula's line, then
 * shift only the part that shares the formula's line.
 */
function splitAndShift(span: HTMLElement, lineTop: number, shift: number): void {
  const node = span.firstChild
  if (!node || node.nodeType !== Node.TEXT_NODE) return
  const text = node.nodeValue ?? ''
  let cut = -1
  for (let index = 0; index < text.length; index += 1) {
    const range = document.createRange()
    range.setStart(node, index)
    range.setEnd(node, index + 1)
    if (Math.abs(range.getBoundingClientRect().top - lineTop) < 4) {
      cut = index
      break
    }
  }
  if (cut <= 0) return
  const wrapper = document.createElement('span')
  wrapper.textContent = text.slice(cut)
  shiftRun(wrapper, shift)
  node.nodeValue = text.slice(0, cut)
  span.append(wrapper)
}

export function applyMathLineHeights(root: HTMLElement, slideWidthPx: number): void {
  if (!(slideWidthPx > 0)) return
  const scale = root.getBoundingClientRect().width / slideWidthPx
  if (!(scale > 0.01)) return
  for (const line of Array.from(root.querySelectorAll<HTMLElement>('[data-rpv-text-paragraph]'))) {
    const mathSpans = Array.from(line.querySelectorAll<HTMLElement>('[data-rpv-math]'))
    if (mathSpans.length === 0) continue
    // The pass measures the formula's box; once the padding is applied that box is taller
    // than the ink and a second pass would grow it again. One render, one adjustment.
    if (line.dataset.rpvMathLineHeight === 'applied') continue
    const fontSize = lineFontSize(line)
    const lineHeight = textLineHeight(line, fontSize)
    if (!(fontSize > 0) || !(lineHeight > 0)) continue
    const inlineLineHeight = line.style.lineHeight
    for (const group of groupByLine(mathSpans)) {
      let ink = 0
      for (const span of group) ink = Math.max(ink, inkHeightOf(span, scale))
      const target = mathLineTarget(ink, lineHeight, fontSize, inlineLineHeight)
      if (!target.changed) continue
      const lineTop = group[0].getBoundingClientRect().top
      for (const span of group) {
        span.style.paddingTop = `${target.shift}px`
        span.style.paddingBottom = `${target.shift}px`
      }
      for (const span of Array.from(line.querySelectorAll<HTMLElement>(':scope > span'))) {
        if (span.dataset.rpvMath !== undefined) continue
        const rects = Array.from(span.getClientRects())
        if (rects.length === 0) continue
        const onLine = rects.some((rect) => Math.abs(rect.top - lineTop) < 4)
        if (!onLine) continue
        const onOther = rects.some((rect) => Math.abs(rect.top - lineTop) >= 4)
        if (onOther) splitAndShift(span, lineTop, target.shift)
        else shiftRun(span, target.shift)
      }
    }
    line.dataset.rpvMathLineHeight = 'applied'
  }
}
