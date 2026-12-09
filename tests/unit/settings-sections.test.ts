import { describe, expect, it } from 'vitest'
import { readCode, readSource } from '../helpers/source'

/**
 * Every settings tab hides the rows that belong to another tab.
 *
 * The "更新" rows had no rule, so they showed on every tab — the settings sheet looked
 * like it dumped everything everywhere. A tab added without its rule would do the same,
 * and the "全部设置" tab is the one that is *meant* to show everything.
 */
describe('the settings sheet tabs', () => {
  const sheet = readSource('src/renderer/src/components/Sheets.tsx')
  const css = readCode('src/renderer/src/styles/app.css')

  const ids = [...sheet.matchAll(/\{ id: '([a-z]+)', label: '/g)].map((m) => m[1])

  it('has the sections the sheet declares', () => {
    expect(ids).toContain('general')
    expect(ids).toContain('all')
  })

  it('hides other sections for every tab except 全部设置', () => {
    for (const id of ids) {
      if (id === 'all') continue
      expect(css, 'missing hide rule for ' + id).toContain(
        ".sheet-body[data-section-active='" + id + "'] .sheet-row:not([data-section='" + id + "'])"
      )
    }
    // 全部设置 must not hide anything: no rule may target it.
    expect(css).not.toContain("data-section-active='all'")
  })

  it('keeps autostart and close-to-tray as separate switches', () => {
    expect(sheet).toContain('id="autostart"')
    expect(sheet).toContain('id="close-to-tray"')
    // One must not drive the other: each patches its own field.
    expect(sheet).toContain('patch({ autostart: e.target.checked })')
    expect(sheet).toContain('patch({ closeToTray: e.target.checked })')
  })
})
