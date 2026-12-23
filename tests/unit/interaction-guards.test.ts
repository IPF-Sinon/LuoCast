import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const app = readFileSync('src/renderer/src/App.tsx', 'utf8')
const css = readFileSync('src/renderer/src/styles/app.css', 'utf8')
const playback = readFileSync('src/renderer/src/pages/Playback.tsx', 'utf8')
const inline = readFileSync('src/renderer/src/components/InlineReader.tsx', 'utf8')
const column = readFileSync('src/renderer/src/components/SingleColumnView.tsx', 'utf8')
const docx = readFileSync('src/renderer/src/components/DocxView.tsx', 'utf8')
const tabbar = readFileSync('src/renderer/src/components/TabBar.tsx', 'utf8')
const preview = readFileSync('src/renderer/src/pages/Preview.tsx', 'utf8')

describe('native dialogs and chrome gestures', () => {
  it('blocks the UI while a native dialog is open', () => {
    expect(app).toContain('dialog-blocker')
    expect(app).toContain('subscribeDialogLock')
  })

  it('keeps chrome unselectable and reading text selectable', () => {
    expect(css).toContain('body {')
    expect(css).toContain('user-select: none')
    expect(css).toContain('.inline-reader .single-column')
    expect(css).toContain('user-select: text')
  })

  it('suppresses browser context menus outside the reader and fields', () => {
    expect(app).toContain("window.addEventListener('contextmenu'")
    expect(app).toContain('.inline-reader')
  })

  it('does not open a page menu or pinch while pen/eraser is active', () => {
    expect(playback).toContain("if (tool !== 'pointer') return")
    expect(inline).toContain("if (tool !== 'pointer') {")
    expect(column).toContain('if (zoomLocked) {')
    expect(docx).toContain("scroller.addEventListener('touchmove', onTouchMove")
  })

  it('allows native drag from the title strip only outside fullscreen', () => {
    expect(tabbar).toContain('data-tauri-drag-region')
    expect(preview).toContain('draggable={!fullscreen}')
  })
})
