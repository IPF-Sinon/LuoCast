import { lazy, Suspense, useEffect, useState } from 'react'
import { UI_FONT_SIZE_PX, type UiFontSize } from '@shared/types'
import PreviewPage from './pages/Preview'
import { platform } from './platform/api'

type Mode = 'preview' | 'playback'


/**
 * The colour behind a document, or an empty string to keep the stylesheet's derivation.
 *
 * Follow-theme returns empty on purpose rather than a colour: the stylesheet mixes it from
 * `--accent-base`, so it has to stay a live expression. Writing a resolved hex here would
 * freeze the backdrop at whatever the accent was when the app started.
 */
export function readerBackdrop(mode: string, custom: string): string {
  switch (mode) {
    case 'grey':
      return '#eef0f4'
    case 'white':
      return '#ffffff'
    case 'night':
      return '#1b1f26'
    case 'custom':
      return custom.trim()
    case 'follow-theme':
    default:
      return ''
  }
}

export default function App() {
  const [mode, setMode] = useState<Mode>('preview')

  useEffect(() => {
    const off = platform().onPlayState((state) => {
      setMode(state.active ? 'playback' : 'preview')
    })
    return off
  }, [])

  // Tell the shell the UI is up. The smoke test waits for this and nothing else: a
  // window exists before the renderer runs, so a window is not proof of a working
  // build, but this marker is.
  useEffect(() => {
    void platform().reportReady()
  }, [])

  // The accent is written once, here, and every other colour is mixed from it. Applying
  // it at mount as well as on change means a restart paints the chosen colour on the
  // first frame instead of flashing the default first.
  //
  // The reading backdrop is applied the same way and for the same reason: it is a runtime
  // choice, and painting it from the stylesheet default first would flash the wrong colour
  // behind a document.
  useEffect(() => {
    const apply = (settings: {
      themeColor: string
      readerBackground: string
      readerBackgroundCustom: string
      toolbarThemeColor: string
      toolbarOpacity: number
      sideNavOpacity: number
      uiFontSize: UiFontSize
    }): void => {
      if (settings.themeColor) {
        document.documentElement.style.setProperty('--accent-base', settings.themeColor)
      }
      const resolved = readerBackdrop(settings.readerBackground, settings.readerBackgroundCustom)
      // An empty value means "let the stylesheet's color-mix stand", which is what
      // follow-theme is: it has to re-derive whenever the accent changes.
      if (resolved) document.documentElement.style.setProperty('--reader-bg', resolved)
      else document.documentElement.style.removeProperty('--reader-bg')
      // The ball can be coloured apart from the app. An empty value falls back to the
      // accent by removing the override, which keeps the stylesheet's derivation live.
      if (settings.toolbarThemeColor) {
        document.documentElement.style.setProperty('--toolbar-accent-base', settings.toolbarThemeColor)
      } else {
        document.documentElement.style.removeProperty('--toolbar-accent-base')
      }
      // How opaque the floating chrome is. Written as a 0..1 alpha because that is what
      // the stylesheet's color-mix expressions multiply, and clamped here so a bad stored
      // value cannot make the bar invisible.
      // The setting is a percentage of opacity, but it cannot map straight onto the alpha
      // of the tinted surface: at 30% a bar drawn at 0.3 alpha over a slide is unreadable,
      // and "0%" would erase the control entirely. The surface therefore walks a range that
      // keeps text legible at the low end and reaches fully opaque at the high end.
      const opacity = Number(settings.toolbarOpacity)
      const percent = Number.isFinite(opacity) ? Math.min(100, Math.max(30, opacity)) : 60
      // 30% maps to a surface that is still readable (0.45) and 100% to fully opaque, so
      // the whole slider does something instead of bottoming out at a legibility floor.
      const surface = 0.45 + ((percent - 30) / 70) * 0.55
      document.documentElement.style.setProperty('--toolbar-surface', String(surface))
      // The side rail keeps its own value so it can be lighter than the ball; the same
      // clamp applies so a bad stored number cannot make it disappear.
      const sideRaw = Number(settings.sideNavOpacity)
      const sidePercent = Number.isFinite(sideRaw) ? Math.min(100, Math.max(30, sideRaw)) : 60
      document.documentElement.style.setProperty(
        '--side-nav-surface',
        String(0.45 + ((sidePercent - 30) / 70) * 0.55)
      )
      // The base size every text rule in the stylesheet is derived from. Written as a
      // px value because that is what those rules expect to multiply and add to; an
      // unknown value leaves the stylesheet default standing rather than guessing.
      const size = UI_FONT_SIZE_PX[settings.uiFontSize]
      if (size) document.documentElement.style.setProperty('--ui-font-size', size + 'px')
    }
    void platform()
      .getSettings()
      .then(apply)
      .catch(() => {
        // Outside Tauri the stylesheet defaults stand.
      })
    return platform().onSettingsChanged(apply)
  }, [])

  const playing = mode === 'playback'
  return (
    <>
      <div hidden={playing} style={{ height: '100%' }}>
        <PreviewPage active={!playing} />
      </div>
      {playing ? <Suspense fallback={null}><PlaybackLazy /></Suspense> : null}
    </>
  )
}

const PlaybackLazy = lazy(() => import('./pages/Playback'))
