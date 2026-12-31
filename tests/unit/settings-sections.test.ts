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

  it('has the sections the sheet declares and no catch-all tab', () => {
    expect(ids).toContain('general')
    expect(ids).not.toContain('all')
  })

  it('hides other sections for every tab', () => {
    for (const id of ids) {
      expect(css, 'missing hide rule for ' + id).toContain(
        ".sheet-body[data-section-active='" + id + "'] .sheet-row:not([data-section='" + id + "'])"
      )
    }
    expect(css).not.toContain("data-section-active='all'")
  })

  it('keeps autostart and close-to-tray as separate switches', () => {
    expect(sheet).toContain('id="autostart"')
    expect(sheet).toContain('id="close-to-tray"')
    // One must not drive the other: each patches its own field.
    expect(sheet).toContain('patch({ autostart: e.target.checked })')
    expect(sheet).toContain('patch({ closeToTray: e.target.checked })')
  })

  it('offers a per-category override for every playback row shown globally', () => {
    // 每种文件类型可以单独绑定放映设置：每个全局放映行都在类别绑定里有一个
    // "跟随默认" 的覆盖项，缺省时一个字段都不写，旧设置文件的行为不变。
    for (const id of ['nav-position', 'toolbar-auto-hide', 'side-nav-auto-hide', 'keep-toolbar']) {
      expect(sheet, 'missing override for ' + id).toContain("id={'" + id + "-' + key}")
    }
    expect(sheet).toContain("value={binding?.navPosition ?? 'default'}")
    expect(sheet).toContain('跟随默认')
  })

  it('asks about an unsaved settings draft only where it is at risk', () => {
    // 关闭别的无修改标签页不能被设置草稿挡住：只有退出应用、最小化关标签，或关掉的
    // 就是设置标签本身时，才询问是否保存。
    const preview = readSource('src/renderer/src/pages/Preview.tsx')
    expect(preview).toContain("const asksAboutSettings = reason !== 'close-tab' || targetId === useAppStore.getState().tabs.find((t) => t.kind === 'settings')?.tabId")
    expect(preview).toContain('if (asksAboutSettings && settingsDraftIsDirty())')
  })
})
