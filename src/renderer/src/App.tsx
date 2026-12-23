import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { UI_FONT_SIZE_PX, type UiFontSize } from '@shared/types'
import PreviewPage from './pages/Preview'
import { platform } from './platform/api'
import { dialogIsOpen, subscribeDialogLock } from './lib/dialog-lock'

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
  const [exiting, setExiting] = useState(false)
  const [dialogLocked, setDialogLocked] = useState(false)
  const [windowFullscreen, setWindowFullscreen] = useState(false)
  const [enterReady, setEnterReady] = useState(false)
  const [windowStateSeq, setWindowStateSeq] = useState(0)
  const exitTimer = useRef<number | null>(null)

  useEffect(() => {
    setDialogLocked(dialogIsOpen())
    return subscribeDialogLock(() => setDialogLocked(dialogIsOpen()))
  }, [])

  useEffect(() => {
    const api = platform()
    if (typeof api.onWindowState !== 'function') return
    return api.onWindowState((state) => {
      setWindowFullscreen(state.fullscreen)
      setWindowStateSeq((value) => value + 1)
    })
  }, [])

  // Browser context menus belong to a web page, not to a desktop player. Reading content
  // and text fields keep theirs; the whiteboard/stage have their own menus.
  useEffect(() => {
    const onContextMenu = (event: MouseEvent): void => {
      if (event.defaultPrevented) return
      const target = event.target as Element | null
      if (
        target?.closest(
          '.inline-reader, [data-testid="inline-reader"], input, textarea, [contenteditable="true"]'
        )
      ) {
        return
      }
      event.preventDefault()
    }
    window.addEventListener('contextmenu', onContextMenu)
    return () => window.removeEventListener('contextmenu', onContextMenu)
  }, [])

  useEffect(() => {
    const off = platform().onPlayState((state) => {
      if (state.active) {
        if (exitTimer.current !== null) {
          window.clearTimeout(exitTimer.current)
          exitTimer.current = null
        }
        setExiting(false)
        setEnterReady(false)
        setMode('playback')
        return
      }
      // Repeated false events (for example exitPlayback being called again by the show's
      // own listener) must not restart the timer forever: the host would stay stuck in
      // the faded-out exiting state and the preview would never be revealed.
      if (mode === 'playback' && exitTimer.current === null) {
        setExiting(true)
        exitTimer.current = window.setTimeout(() => {
          exitTimer.current = null
          setMode('preview')
          setExiting(false)
        }, 230)
      }
    })
    return () => {
      off()
      if (exitTimer.current !== null) {
        window.clearTimeout(exitTimer.current)
        exitTimer.current = null
      }
    }
  }, [mode])

  // Let the native fullscreen transition finish before starting the show's entrance
  // motion. Running both at once made the window resize and the playback animation fight,
  // which read as the main window being dragged and stuttered the first slide.
  useEffect(() => {
    if (mode !== 'playback' || !windowFullscreen) return
    // Any resize/focus event restarts the wait: the entrance should begin only after the
    // fullscreen transition has stopped producing window-state changes.
    const timer = window.setTimeout(() => setEnterReady(true), 180)
    return () => window.clearTimeout(timer)
  }, [mode, windowFullscreen, windowStateSeq])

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
      // The setting maps straight onto the background alpha. It used to be raised
      // internally, and the tint was mixed in as an opaque colour on top, so the bar came
      // out far more solid than the number said. What the slider shows is now what the
      // background is; the text and icons keep their own full opacity.
      const opacity = Number(settings.toolbarOpacity)
      const percent = Number.isFinite(opacity) ? Math.min(100, Math.max(30, opacity)) : 60
      document.documentElement.style.setProperty('--toolbar-surface', String(percent / 100))

      /**
       * The chrome backgrounds, pre-blended.
       *
       * A CSS color-mix of an OPAQUE accent with a translucent dark makes the result more
       * opaque than the setting says: the accent contributes its own full alpha, so 60%
       * became ~69% and read as a solid bar. Blending the colour here and writing the alpha
       * once is what makes the slider mean what it shows.
       */
      const accentRgb = hexToRgb(settings.toolbarThemeColor || settings.themeColor || '#66CCFF')
      const dark = { r: 18, g: 22, b: 30 }
      const white = { r: 255, g: 255, b: 255 }
      const alpha = percent / 100
      const root = document.documentElement.style
      root.setProperty('--bar-bg', rgba(dark, alpha))
      root.setProperty('--toolbar-bg', rgba(mix(accentRgb, dark, 0.22), alpha))
      root.setProperty('--toolbar-bg-strong', rgba(mix(accentRgb, dark, 0.34), alpha))
      // Hover is a stronger tint at the *same* alpha. Raising the alpha was what made a
      // 40% bar look 48% under the pointer, so the slider stopped meaning what it said the
      // moment the pointer arrived; the tint alone is enough to read as "live".
      root.setProperty('--toolbar-bg-hover', rgba(mix(accentRgb, dark, 0.5), alpha))

      // The side rail keeps its own value so it can be lighter than the ball; the same
      // clamp applies so a bad stored number cannot make it disappear.
      const sideRaw = Number(settings.sideNavOpacity)
      const sidePercent = Number.isFinite(sideRaw) ? Math.min(100, Math.max(30, sideRaw)) : 60
      document.documentElement.style.setProperty(
        '--side-nav-surface',
        String(sidePercent / 100)
      )
      const sideAlpha = sidePercent / 100
      const rootStyle = document.documentElement.style
      rootStyle.setProperty('--side-nav-bg', rgba(mix(accentRgb, white, 0.18), sideAlpha))
      // The same rule as the bar: a hover is a tint change, never an alpha change.
      rootStyle.setProperty('--side-nav-bg-hover', rgba(mix(accentRgb, white, 0.44), sideAlpha))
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
      {playing || exiting ? (
        <div
          className="playback-host"
          data-exiting={exiting ? 'true' : undefined}
          data-fullscreen={windowFullscreen ? 'true' : undefined}
          data-enter-ready={enterReady ? 'true' : undefined}
        >
          <Suspense fallback={null}><PlaybackLazy /></Suspense>
        </div>
      ) : null}
      {dialogLocked ? (
        <div className="dialog-blocker" data-testid="dialog-blocker" role="presentation" />
      ) : null}
    </>
  )
}

const PlaybackLazy = lazy(() => import('./pages/Playback'))

/** A #rrggbb colour as channels, or the theme's blue when the value is not one. */
function hexToRgb(value: string): { r: number; g: number; b: number } {
  const match = /^#([0-9a-f]{6})$/i.exec(value.trim())
  if (!match) return { r: 102, g: 204, b: 255 }
  const number = parseInt(match[1], 16)
  return { r: (number >> 16) & 255, g: (number >> 8) & 255, b: number & 255 }
}

/** Linear blend from `toward` to `target` by `weight`, used for the chrome tint. */
function mix(
  toward: { r: number; g: number; b: number },
  target: { r: number; g: number; b: number },
  weight: number
): { r: number; g: number; b: number } {
  return {
    r: Math.round(toward.r * weight + target.r * (1 - weight)),
    g: Math.round(toward.g * weight + target.g * (1 - weight)),
    b: Math.round(toward.b * weight + target.b * (1 - weight))
  }
}

function rgba(color: { r: number; g: number; b: number }, alpha: number): string {
  return 'rgba(' + color.r + ', ' + color.g + ', ' + color.b + ', ' + alpha + ')'
}
