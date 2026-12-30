/**
 * Hanging-indent tabs, the way PowerPoint lays them out.
 *
 * A paragraph with a hanging indent (a left margin and a negative first-line indent) has
 * an implicit tab stop at that left margin. A paragraph written as "\t续行" is the common
 * shape in these decks: the author pressed Tab at the start of the continuation line to
 * line it up under the hanging indent. PowerPoint therefore lands it at the paragraph's
 * left margin.
 *
 * The library builds explicit tab stops into a CSS grid and ignores the implicit hanging
 * stop, so a leading tab jumped to the next authored stop instead — on 第6课时 page 13 that
 * pushed the rest of option A across the restriction-enzyme diagram, and on page 17 it
 * parked the continuation in the middle of the slide.
 *
 * The fix is view-only: for a hanging paragraph whose tab row starts with an empty cell,
 * remove the empty leading column and clear the text cell's negative first-line indent.
 * The first line and any wrapped continuation then start at the paragraph's left margin,
 * and the row wraps at the text box's right edge as PowerPoint does.
 */
export function applyHangingTabIndents(root: HTMLElement): void {
  for (const line of Array.from(root.querySelectorAll<HTMLElement>('[data-rpv-text-paragraph]'))) {
    // The library writes text-indent inline; only fall back to computed style when it did
    // not, so a repaint does not force a style recalc for every paragraph on the page.
    const indent = Number.parseFloat(line.style.textIndent || getComputedStyle(line).textIndent)
    const hanging = indent < -0.5

    const rows = Array.from(line.querySelectorAll<HTMLElement>('[data-rpv-tab-row]'))
    if (rows.length > 0) {
      for (const row of rows) {
        if (row.dataset.luocastHangingTab === 'fixed') continue
        const cells = Array.from(row.querySelectorAll<HTMLElement>(':scope > [data-rpv-tab-cell]'))
        // Only the simple continuation shape: one leading tab and then the text. A row with
        // more tabs keeps the explicit stops, which are the author's own column layout.
        if (cells.length !== 2) continue
        if ((cells[0].textContent ?? '').trim().length > 0) continue
        // The library gives a left-aligned stop column 2. Right-aligned stops keep
        // column 1 with justify-self:end, and centred ones are absolutely positioned at
        // the authored stop; rebuilding either row's columns would move its text to the
        // wrong place, so leave them on the explicit layout.
        if (cells[1].style.gridColumn !== '2') continue
        if (hanging) {
          // A zero-width first column plus zero text-indent puts both the first line and
          // any wrapped continuation at the paragraph's hanging margin. Keeping a
          // non-zero first column would leave continuation lines one indent to the right,
          // because CSS text-indent only shifts the first line of the cell.
          row.style.gridTemplateColumns = '0px minmax(0, 1fr)'
          cells[1].style.textIndent = '0px'
        } else {
          // No hanging indent: PowerPoint advances only the line that carries the tab to
          // the explicit stop; a wrapped continuation starts at the paragraph's left
          // margin. The grid column would park every continuation under the stop, which
          // ran the answer's second line on page 54 of 第6课时 into the question's
          // "（答出2点即可）。" text. Keep the stop as a first-line indent instead.
          const stop = /^([\d.]+)px\b/.exec(row.style.gridTemplateColumns)
          const px = stop ? Number.parseFloat(stop[1]) : Number.NaN
          if (!(px > 0)) continue
          row.style.gridTemplateColumns = '0px minmax(0, 1fr)'
          cells[1].style.textIndent = px + 'px'
        }
        row.dataset.luocastHangingTab = 'fixed'
      }
      continue
    }

    if (!hanging) continue
    // A leading tab with no explicit tab list is plain text: the browser's tab advance is
    // not the hanging stop either. A zero tab-size plus zero text-indent puts the run at
    // the paragraph's left margin. Only one leading tab is handled; later tabs are layout.
    const text = line.textContent ?? ''
    if (!text.startsWith('\t') || text.indexOf('\t', 1) !== -1) continue
    line.style.textIndent = '0px'
    line.style.tabSize = '0px'
    line.dataset.luocastHangingTab = 'fixed'
  }
}
