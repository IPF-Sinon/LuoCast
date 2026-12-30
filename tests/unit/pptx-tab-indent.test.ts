// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { applyHangingTabIndents } from '../../src/renderer/src/lib/pptx/tab-indent'

/**
 * Hanging-indent tabs: the implicit stop at the left margin.
 *
 * 第6课时 page 13 put option A's continuation lines on the explicit 463px stop and
 * across the restriction-enzyme diagram. PowerPoint lands a leading tab on the hanging
 * indent (50.4px) first; these tests pin that layout rule.
 */
function mount(textIndent: string, inner: string): { root: HTMLElement; line: HTMLElement } {
  const root = document.createElement('div')
  const line = document.createElement('div')
  line.dataset.rpvTextParagraph = ''
  line.style.textIndent = textIndent
  line.innerHTML = inner
  root.append(line)
  document.body.append(root)
  return { root, line }
}

function mountTabRow(
  firstCell: string,
  text: string,
  secondCellStyle = 'grid-column:2'
): { root: HTMLElement; line: HTMLElement; row: HTMLElement } {
  const mounted = mount(
    '-50.4px',
    '<span data-rpv-tab-row style="display:grid;grid-template-columns: 463.067px minmax(0px, 1fr)">' +
      '<span data-rpv-tab-cell="0">' + firstCell + '</span>' +
      '<span data-rpv-tab-cell="1" style="' + secondCellStyle + '">' + text + '</span>' +
      '</span>'
  )
  return { ...mounted, row: mounted.line.querySelector<HTMLElement>('[data-rpv-tab-row]')! }
}

describe('hanging-indent leading tabs', () => {
  it('moves a leading tab to the hanging indent instead of the explicit stop', () => {
    const { root, row } = mountTabRow('', '形成的末端，可以通')
    applyHangingTabIndents(root)
    // The empty first column is removed so the text cell begins at the paragraph's left
    // margin, and its own text-indent is zeroed so wrapped lines share that margin.
    expect(row.style.gridTemplateColumns).toBe('0px minmax(0px, 1fr)')
    const text = row.querySelector<HTMLElement>('[data-rpv-tab-cell="1"]')!
    expect(text.style.textIndent).toBe('0px')
    expect(row.style.gridTemplateColumns).not.toContain('463.067px')
    expect(row.dataset.luocastHangingTab).toBe('fixed')
    root.remove()
  })

  it('is idempotent across repaints', () => {
    const { root, row } = mountTabRow('', '连接')
    applyHangingTabIndents(root)
    const first = row.style.gridTemplateColumns
    applyHangingTabIndents(root)
    expect(row.style.gridTemplateColumns).toBe(first)
    root.remove()
  })

  it('leaves a tab stop that follows text alone', () => {
    const { root, row } = mountTabRow('A. ', '后面的文字')
    const before = row.style.gridTemplateColumns
    applyHangingTabIndents(root)
    expect(row.style.gridTemplateColumns).toBe(before)
    root.remove()
  })

  it('leaves a right-aligned explicit stop alone', () => {
    const { root, row } = mountTabRow('', '右对齐', 'grid-column:1;justify-self:end')
    const before = row.style.gridTemplateColumns
    applyHangingTabIndents(root)
    expect(row.style.gridTemplateColumns).toBe(before)
    expect(row.dataset.luocastHangingTab).toBeUndefined()
    root.remove()
  })

  it('leaves a centred explicit stop alone', () => {
    const { root, row } = mountTabRow(
      '',
      '居中',
      'position:absolute;left:463px;transform:translateX(-50%)'
    )
    const before = row.style.gridTemplateColumns
    applyHangingTabIndents(root)
    expect(row.style.gridTemplateColumns).toBe(before)
    expect(row.dataset.luocastHangingTab).toBeUndefined()
    root.remove()
  })

  it('does nothing when the paragraph has no hanging indent', () => {
    const { root, line } = mount(
      '0px',
      '<span data-rpv-tab-row style="grid-template-columns: 463.067px minmax(0px, 1fr)">' +
        '<span data-rpv-tab-cell="0"></span><span data-rpv-tab-cell="1">文字</span></span>'
    )
    const row = line.querySelector<HTMLElement>('[data-rpv-tab-row]')!
    const before = row.style.gridTemplateColumns
    applyHangingTabIndents(root)
    expect(row.style.gridTemplateColumns).toBe(before)
    root.remove()
  })

  it('starts a plain leading tab at the hanging margin too', () => {
    const { root, line } = mount('-50.4px', '\t缓癌细胞增殖')
    applyHangingTabIndents(root)
    expect(line.style.textIndent).toBe('0px')
    expect(line.style.tabSize).toBe('0px')
    root.remove()
  })

  it('keeps an explicit stop as a first-line indent when the paragraph has no hanging indent', () => {
    // 第6课时 page 54: the answer paragraph starts with a tab at the authored 463px stop
    // and has no hanging indent. The stop must advance only the line carrying the tab;
    // the grid column used to park the wrapped second line under the stop too, running
    // the red answer into the question text above it.
    const { root, line } = mount(
      '0px',
      '<span data-rpv-tab-row style="display:grid;grid-template-columns: 463.067px minmax(0px, 1fr)">' +
        '<span data-rpv-tab-cell="0"></span>' +
        '<span data-rpv-tab-cell="1" style="grid-column:2">杀死不含光控表达载体的杂菌</span>' +
        '</span>'
    )
    const row = line.querySelector<HTMLElement>('[data-rpv-tab-row]')!
    applyHangingTabIndents(root)
    expect(row.style.gridTemplateColumns).toBe('0px minmax(0px, 1fr)')
    const text = row.querySelector<HTMLElement>('[data-rpv-tab-cell="1"]')!
    expect(text.style.textIndent).toBe('463.067px')
    expect(row.dataset.luocastHangingTab).toBe('fixed')
    root.remove()
  })

  it('leaves a fractional-only stop column alone when the paragraph has no hanging indent', () => {
    const { root, line } = mount(
      '0px',
      '<span data-rpv-tab-row style="display:grid;grid-template-columns: minmax(0px, 1fr)">' +
        '<span data-rpv-tab-cell="0"></span>' +
        '<span data-rpv-tab-cell="1" style="grid-column:2">文字</span>' +
        '</span>'
    )
    const row = line.querySelector<HTMLElement>('[data-rpv-tab-row]')!
    const before = row.style.gridTemplateColumns
    applyHangingTabIndents(root)
    expect(row.style.gridTemplateColumns).toBe(before)
    expect(row.dataset.luocastHangingTab).toBeUndefined()
    root.remove()
  })

  it('leaves later tabs as layout', () => {
    const { root, line } = mount('-50.4px', '\t一\t二')
    applyHangingTabIndents(root)
    expect(line.style.textIndent).toBe('-50.4px')
    expect(line.style.tabSize).toBe('')
    root.remove()
  })
})
