import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const preview = readFileSync('src/renderer/src/pages/Preview.tsx', 'utf8')
const playback = readFileSync('src/renderer/src/pages/Playback.tsx', 'utf8')
const inline = readFileSync('src/renderer/src/components/InlineReader.tsx', 'utf8')
const submenu = readFileSync('src/renderer/src/components/ContextSubmenu.tsx', 'utf8')

describe('share is a submenu in all three menus', () => {
  it('offers both formats in preview, playback and the reader', () => {
    for (const [name, source, prefix] of [
      ['preview', preview, 'preview-menu'],
      ['playback', playback, 'stage-menu'],
      ['reader', inline, 'reader-menu']
    ] as const) {
      expect(source, name + ' html').toContain(prefix + '-share-html')
      expect(source, name + ' png').toContain(prefix + '-share-png')
      expect(source, name + ' submenu').toMatch(new RegExp('<ContextSubmenu[^>]*testId="' + prefix + '-share"'))
    }
  })

  it('passes the chosen format to the save command', () => {
    expect(preview).toMatch(/saveSlideSnapshot\(\{[^}]*format,/s)
    expect(playback).toMatch(/saveSlideSnapshot\(\{[^}]*format,/s)
    expect(inline).toMatch(/saveSlideSnapshot\(\{[^}]*format,/s)
  })

  it('no longer has the old flat share buttons', () => {
    expect(preview).not.toContain('data-testid="preview-menu-share"\n')
    expect(playback).not.toContain('分享本页（图片）')
    expect(playback).not.toContain('分享本页（网页）')
  })
})

describe('the preview menu no longer offers window controls', () => {
  it('drops full screen and fit-to-window', () => {
    expect(preview).not.toContain('preview-menu-fullscreen')
    expect(preview).not.toContain('preview-menu-fit')
    expect(preview).not.toContain('适应窗口（居中）')
  })
})

describe('the decorations submenu', () => {
  it('has one checkbox per decoration in every menu', () => {
    for (const [name, source, prefix] of [
      ['preview', preview, 'preview-menu'],
      ['playback', playback, 'stage-menu'],
      ['reader', inline, 'reader-menu']
    ] as const) {
      for (const kind of ['ink', 'move', 'scale']) {
        expect(source, name + ' ' + kind).toContain(prefix + '-decoration-' + kind)
      }
    }
  })

  it('writes the choice to the tab, not to a global setting', () => {
    expect(preview).toMatch(/setDecorationVisibility\(tab\.tabId/)
    expect(playback).toMatch(/setDecorationVisibility\(tab\.tabId/)
    expect(inline).toMatch(/setDecorationVisibility\(tab\.tabId/)
    expect(preview).not.toMatch(/setDecorationVisibility[\s\S]{0,80}setSettings/)
  })

  it('stays reachable by pointer, not only by keyboard', () => {
    // The panel is fixed-positioned outside its parent, so the pointer crosses a few pixels
    // that belong to neither. Closing on the first mouseleave unmounted the panel on the way
    // to it, and the submenu could only be opened with the keyboard.
    expect(submenu).toContain('onMouseLeave={hideSoon}')
    expect(submenu).toContain('onMouseEnter={cancelHide}')
    expect(submenu).toMatch(/hideTimer\.current = window\.setTimeout/)
    // Flush against the item: a gap is the space that swallowed the pointer.
    expect(submenu).not.toContain('rect.right + 4')
  })

  it('keeps checkbox clicks from closing the menu', () => {
    // The submenu stops the click from reaching the backdrop; only share items close it.
    expect(submenu).toContain('onClick={(event) => event.stopPropagation()}')
    // The checkbox semantics live on the items the three menus render inside it.
    expect(preview).toMatch(/role="menuitemcheckbox"[^>]*aria-checked=/s)
    expect(playback).toMatch(/role="menuitemcheckbox"[^>]*aria-checked=/s)
  })
})
