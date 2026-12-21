// @vitest-environment jsdom
import { act, createElement, useEffect } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it, vi } from 'vitest'
import App, { readerBackdrop } from '../../src/renderer/src/App'

const playback = vi.hoisted(() => ({
  notify: null as ((state: { active: boolean }) => void) | null,
  mountPreview: vi.fn()
}))

vi.mock('../../src/renderer/src/platform/api', () => ({
  platform: () => ({
    onPlayState: (notify: typeof playback.notify) => {
      playback.notify = notify
      return () => { playback.notify = null }
    },
    reportReady: () => Promise.resolve(),
    getSettings: () => Promise.resolve({}),
    onSettingsChanged: () => () => {}
  })
}))

vi.mock('../../src/renderer/src/pages/Preview', () => ({
  default: function Preview({ active }: { active: boolean }) {
    useEffect(() => { playback.mountPreview() }, [])
    return createElement('input', { 'data-preview': '', disabled: !active })
  }
}))

vi.mock('../../src/renderer/src/pages/Playback', () => ({
  default: () => createElement('div', { 'data-playback': '' })
}))

it('preserves the mounted preview and its local state when exiting playback', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const container = document.createElement('div')
  const root = createRoot(container)
  try {
    await act(() => root.render(createElement(App)))
    const preview = container.querySelector<HTMLInputElement>('[data-preview]')!
    preview.value = 'local preview state'
    expect(preview.disabled).toBe(false)

    await act(async () => { playback.notify?.({ active: true }) })
    await act(async () => { await import('../../src/renderer/src/pages/Playback') })
    expect(container.querySelector('[data-playback]')).not.toBeNull()
    expect(preview.closest('[hidden]')).not.toBeNull()
    expect(preview.disabled).toBe(true)

    await act(async () => {
      playback.notify?.({ active: false })
      // The exit motion keeps the show mounted briefly before returning to preview.
      await new Promise((resolve) => setTimeout(resolve, 260))
    })
    expect(container.querySelector('[data-playback]')).toBeNull()
    expect(container.querySelector('[data-preview]')).toBe(preview)
    expect(preview.closest('[hidden]')).toBeNull()
    expect(preview.disabled).toBe(false)
    expect(preview.value).toBe('local preview state')
    expect(playback.mountPreview).toHaveBeenCalledTimes(1)
  } finally {
    await act(() => root.unmount())
    vi.unstubAllGlobals()
  }
})

/**
 * The reading backdrop.
 *
 * The one behaviour worth pinning is that follow-theme returns an empty string rather than a
 * colour. The stylesheet mixes the backdrop from --accent-base, so it has to stay a live
 * expression; writing a resolved hex here would freeze it at whatever the accent happened to
 * be when the app started, and changing the accent would then leave the page behind.
 */
describe('readerBackdrop', () => {
  it('leaves follow-theme to the stylesheet', () => {
    expect(readerBackdrop('follow-theme', '')).toBe('')
    // Even when a custom colour is also stored, follow-theme wins.
    expect(readerBackdrop('follow-theme', '#123456')).toBe('')
  })

  it('resolves the three named choices', () => {
    expect(readerBackdrop('grey', '')).toBe('#eef0f4')
    expect(readerBackdrop('white', '')).toBe('#ffffff')
    expect(readerBackdrop('night', '')).toBe('#1b1f26')
  })

  it('uses the custom colour when asked for one', () => {
    expect(readerBackdrop('custom', '#2b2b2b')).toBe('#2b2b2b')
    expect(readerBackdrop('custom', '  #2b2b2b  ')).toBe('#2b2b2b')
  })

  it('falls back to follow-theme for a value it does not know', () => {
    // A settings file written by a newer build must not leave the page with no backdrop.
    expect(readerBackdrop('chartreuse', '')).toBe('')
  })
})
