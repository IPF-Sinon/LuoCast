/**
 * The fixed-window preference and the window defaults.
 *
 * The pure helpers are what the settings sheet uses to show a number Rust would accept, so
 * they are tested here directly. The configuration checks below pin the values that live in
 * files rather than code: tauri.conf.json declares the first-run window, and the sheet has to
 * expose the controls the preference needs.
 */
import { describe, expect, it } from 'vitest'
import {
  clampFixedWindowSize,
  clampWindowDimension,
  DEFAULT_FIXED_WINDOW_SIZE,
  DEFAULT_WINDOW_HEIGHT,
  DEFAULT_WINDOW_WIDTH,
  MAX_FIXED_WINDOW_SIZE,
  MIN_WINDOW_HEIGHT,
  MIN_WINDOW_WIDTH
} from '@shared/types'
import { readCode, readSource } from '../helpers/source'

describe('clampWindowDimension', () => {
  it('raised a too-small value to the minimum', () => {
    expect(clampWindowDimension(10, MIN_WINDOW_WIDTH)).toBe(MIN_WINDOW_WIDTH)
    expect(clampWindowDimension(0, MIN_WINDOW_HEIGHT)).toBe(MIN_WINDOW_HEIGHT)
  })

  it('pulls a too-large value back to the sanity bound', () => {
    expect(clampWindowDimension(99999, MIN_WINDOW_WIDTH)).toBe(MAX_FIXED_WINDOW_SIZE)
  })

  it('keeps a value inside the range, rounded to whole pixels', () => {
    expect(clampWindowDimension(800, MIN_WINDOW_WIDTH)).toBe(800)
    expect(clampWindowDimension(800.6, MIN_WINDOW_WIDTH)).toBe(801)
  })

  it('falls back to the minimum for a value that is not a number', () => {
    expect(clampWindowDimension(Number.NaN, MIN_WINDOW_WIDTH)).toBe(MIN_WINDOW_WIDTH)
    expect(clampWindowDimension(Number.POSITIVE_INFINITY, MIN_WINDOW_HEIGHT)).toBe(MIN_WINDOW_HEIGHT)
  })
})

describe('clampFixedWindowSize', () => {
  it('clamps both dimensions and leaves the switches alone', () => {
    const clamped = clampFixedWindowSize({
      enabled: true,
      width: 1,
      height: 99999,
      applyOnUnminimize: true
    })
    expect(clamped.width).toBe(MIN_WINDOW_WIDTH)
    expect(clamped.height).toBe(MAX_FIXED_WINDOW_SIZE)
    expect(clamped.enabled).toBe(true)
    expect(clamped.applyOnUnminimize).toBe(true)
  })

  it('leaves an in-range size as it is', () => {
    const size = { enabled: true, width: 700, height: 500, applyOnUnminimize: false }
    expect(clampFixedWindowSize(size)).toEqual(size)
  })

  it('defaults to off at the first-run size', () => {
    expect(DEFAULT_FIXED_WINDOW_SIZE).toEqual({
      enabled: false,
      width: DEFAULT_WINDOW_WIDTH,
      height: DEFAULT_WINDOW_HEIGHT,
      applyOnUnminimize: false
    })
    expect(DEFAULT_FIXED_WINDOW_SIZE.width).toBe(660)
    expect(DEFAULT_FIXED_WINDOW_SIZE.height).toBe(432)
  })
})

describe('the declared window matches the constants', () => {
  const conf = JSON.parse(readSource('src-tauri/tauri.conf.json'))
  const main = conf.app.windows.find((w: { label: string }) => w.label === 'main')

  it('opens at 60% of the old 1100x720 size', () => {
    expect(main.width).toBe(DEFAULT_WINDOW_WIDTH)
    expect(main.height).toBe(DEFAULT_WINDOW_HEIGHT)
    expect(DEFAULT_WINDOW_WIDTH).toBe(660)
    expect(DEFAULT_WINDOW_HEIGHT).toBe(432)
  })

  it('keeps the 480x360 floor and stays resizable', () => {
    expect(main.minWidth).toBe(MIN_WINDOW_WIDTH)
    expect(main.minHeight).toBe(MIN_WINDOW_HEIGHT)
    expect(main.resizable).toBe(true)
  })
})

describe('the settings sheet exposes the fixed-window controls', () => {
  const sheet = readCode('src/renderer/src/components/Sheets.tsx')

  it('has the switch, both numbers and the unminimize child', () => {
    expect(sheet).toContain('data-testid="fixed-window"')
    expect(sheet).toContain("data-testid={id}")
    expect(sheet).toContain('fixed-window-width')
    expect(sheet).toContain('fixed-window-height')
    expect(sheet).toContain('data-testid="fixed-window-unminimize"')
  })

  it('hides the children unless the switch is on', () => {
    expect(sheet).toContain('{fixed.enabled ? (')
    expect(sheet).not.toContain('disabled={busy || !settings || !fixed.enabled}')
  })

  it('still keeps the reset-window control', () => {
    expect(sheet).toContain('data-testid="reset-window"')
  })

  it('shows the data root with a first-run notice', () => {
    expect(sheet).toContain('data-testid="data-root-path"')
    expect(sheet).toContain('data-testid="data-root-mode"')
    expect(sheet).toContain('data-testid="data-root-notice"')
    // The notice states that the folder was created; it never claims settings were copied
    // from an install, because a portable launch no longer imports them.
    expect(sheet).not.toContain('已从旧位置复制设置与批注')
  })
})