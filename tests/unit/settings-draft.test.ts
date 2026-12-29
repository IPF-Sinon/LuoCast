import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppSettings } from '@shared/types'

const setSettings = vi.fn()
vi.mock('../../src/renderer/src/platform/api', () => ({
  platform: () => ({ setSettings })
}))

import {
  currentSettingsDraft,
  discardSettingsDraft,
  loadSettingsDraft,
  mergeSettings,
  resetSettingsDraftForTest,
  saveSettingsDraft,
  settingsDraftIsDirty,
  updateSettingsDraft
} from '../../src/renderer/src/lib/settings-draft'

function base(): AppSettings {
  return {
    cacheBudgetMb: 2048,
    recentFiles: [],
    enableTransitions: true,
    navButtonPosition: 'side',
    keepToolbarInInkMode: true,
    inkOnExit: 'ask',
    keepElementMove: false,
    keepElementScale: false,
    bindings: {
      ppt: { viewMode: 'slide', toolbarStyle: 'bar' },
      pdf: { viewMode: 'slide', toolbarStyle: 'bar' },
      docx: { viewMode: 'single-column', toolbarStyle: 'fab' },
      xls: { viewMode: 'single-column', toolbarStyle: 'fab' }
    },
    autostart: false,
    closeToTray: true,
    themeColor: '#66CCFF',
    readerBackground: 'follow-theme',
    readerBackgroundCustom: '',
    toolbarThemeColor: '',
    toolbarOpacity: 82,
    rememberWindowSize: true,
    sideNavOpacity: 82,
    showStartMode: 'prefer-here',
    showOpenExternal: false,
    wpsPath: '',
    allowElementMove: true,
    allowElementTransform: false,
    twoFingerElementMove: true,
    updateAutoCheck: false,
    updateMirror: '',
    palmThreshold: 28,
    uiFontSize: 'normal',
    home: {
      mode: 'builtin',
      title: '洛 映',
      subtitle: '请将文件拖到窗口内以打开',
      idleImagePath: '',
      dragImagePath: '',
      dragBadgeImagePath: '',
      customHtmlPath: ''
    },
    toolbarAutoHide: { mode: 'delay', seconds: 3 },
    sideNavAutoHide: { mode: 'never', seconds: 3 },
    fixedWindowSize: { enabled: false, width: 660, height: 432, applyOnUnminimize: false },
    closeTabsOnMinimize: true
  }
}

describe('settings draft', () => {
  beforeEach(() => {
    resetSettingsDraftForTest()
    setSettings.mockReset()
  })

  it('merges nested settings without dropping untouched siblings', () => {
    const merged = mergeSettings(base(), {
      home: { ...base().home, title: '新标题' },
      fixedWindowSize: { ...base().fixedWindowSize, width: 900 }
    })
    expect(merged.home.title).toBe('新标题')
    expect(merged.home.subtitle).toBe(base().home.subtitle)
    expect(merged.fixedWindowSize.width).toBe(900)
    expect(merged.fixedWindowSize.height).toBe(432)
  })

  it('keeps a draft across category changes and only clears it after a successful save', async () => {
    const saved = loadSettingsDraft(base())
    updateSettingsDraft({ themeColor: '#EE0000' })
    expect(settingsDraftIsDirty()).toBe(true)
    // A category change is not a save; reading the draft again keeps the edit.
    expect(loadSettingsDraft(saved).themeColor).toBe('#EE0000')
    setSettings.mockResolvedValueOnce({ ...saved, themeColor: '#EE0000' })
    const result = await saveSettingsDraft()
    expect(result.themeColor).toBe('#EE0000')
    expect(settingsDraftIsDirty()).toBe(false)
    expect(currentSettingsDraft()?.themeColor).toBe('#EE0000')
  })

  it('keeps the draft and its dirty flag when the write fails', async () => {
    loadSettingsDraft(base())
    updateSettingsDraft({ themeColor: '#0080FF' })
    setSettings.mockRejectedValueOnce(new Error('disk full'))
    await expect(saveSettingsDraft()).rejects.toThrow('disk full')
    expect(settingsDraftIsDirty()).toBe(true)
    expect(currentSettingsDraft()?.themeColor).toBe('#0080FF')
  })

  it('discarding returns to the last written settings', () => {
    loadSettingsDraft(base())
    updateSettingsDraft({ themeColor: '#FFFF00' })
    const restored = discardSettingsDraft()
    expect(restored?.themeColor).toBe('#66CCFF')
    expect(settingsDraftIsDirty()).toBe(false)
  })
})
