import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { CSSProperties } from 'react'
import { platform } from '../platform/api'
import type { HomeCategory } from '../platform/api'
import { Info } from './icons'
import idleImage from '../assets/mascot-idle.png'
import dragImage from '../assets/mascot-drag.png'
import bunImage from '../assets/mascot-bun.png'

export interface HomeViewProps {
  /** What the page says. Empty fields fall back to the built-in wording. */
  title?: string
  subtitle?: string
  /** Absolute paths to the user's own art. Empty means the bundled mascot. */
  idleImagePath?: string
  dragImagePath?: string
  /**
   * The image that follows the cursor during a drag. Empty means the built-in bun.
   *
   * Separate from dragImagePath, which swaps the mascot on the page: this one travels
   * with the pointer, so it has to be small and readable at 48px.
   */
  dragBadgeImagePath?: string
  /** The user's own home page. Empty or missing means the built-in one. */
  customHtmlPath?: string
  /** The accent, pushed to a custom page so it can theme itself. */
  accentColor?: string
  onOpenSettings: () => void
  onOpenAbout: () => void
  /** Called with the chosen file, or with a category when a card is clicked. */
  onPick: (category?: HomeCategory) => void
  /** Most recent files, newest first. */
  recent?: string[]
  onOpenRecent?: (path: string) => void
  onRemoveRecent?: (path: string) => void
  onClearRecent?: () => void
}


/**
 * The custom home page, when the user has one.
 *
 * The page runs in an iframe served from home://, and talks to the host over
 * postMessage in both directions: the host pushes drag state and the accent colour in,
 * the page asks for a file picker or the settings sheet out. The messages are plain
 * objects with a fixed source field, because the iframe is the user's own content and
 * nothing else should be able to drive the host.
 *
 * A page that has been moved or deleted falls back to the built-in one rather than
 * showing an empty frame: the file path is the user's, and files move.
 */
function useCustomHome(
  customHtmlPath: string | undefined,
  accentColor: string | undefined,
  onPick: (category?: HomeCategory) => void,
  onOpenSettings: () => void,
  onOpenAbout: () => void
): { active: boolean; frameRef: React.RefObject<HTMLIFrameElement | null> } {
  const frameRef = useRef<HTMLIFrameElement | null>(null)
  const [broken, setBroken] = useState(false)

  const entry = (customHtmlPath ?? '').trim()
  const active = entry.length > 0 && !broken

  // A path that no longer resolves is the one failure the iframe cannot report usefully:
  // the frame loads an error page and looks like a blank home. Probing first means the
  // built-in page is shown instead.
  useEffect(() => {
    setBroken(false)
    if (!entry) return
    let cancelled = false
    const name = entry.split(/[\\/]/).pop() ?? ''
    if (!name) {
      setBroken(true)
      return
    }
    void fetch('http://home.localhost/custom/' + encodeURIComponent(name), { method: 'HEAD' })
      .then((response) => {
        if (!cancelled && !response.ok) setBroken(true)
      })
      .catch(() => {
        if (!cancelled) setBroken(true)
      })
    return () => {
      cancelled = true
    }
  }, [entry])

  // Host -> page. Sent on load as well as on change, because the page may have started
  // after the last drag event and would otherwise never learn the current state.
  const post = useCallback(
    (message: Record<string, unknown>) => {
      const win = frameRef.current?.contentWindow
      if (!win) return
      win.postMessage({ source: 'luocast-host', ...message }, '*')
    },
    []
  )

  useEffect(() => {
    if (!active) return
    const off = platform().onDragEvent((event) => {
      if (event.type === 'drop') return
      post({ type: 'drag-state', state: event.type })
    })
    return off
  }, [active, post])

  useEffect(() => {
    if (!active || !accentColor) return
    post({ type: 'theme', accent: accentColor })
  }, [active, accentColor, post])

  // Page -> host. The source field is checked so a random frame on the page cannot ask
  // the host to open a dialog.
  useEffect(() => {
    if (!active) return
    const onMessage = (event: MessageEvent): void => {
      const data = event.data as { source?: string; type?: string; category?: HomeCategory }
      if (!data || data.source !== 'luocast-home') return
      switch (data.type) {
        case 'pick-file':
          onPick(data.category)
          break
        case 'open-settings':
          onOpenSettings()
          break
        case 'open-about':
          onOpenAbout()
          break
      }
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [active, onPick, onOpenSettings, onOpenAbout])

  return { active, frameRef }
}

/**
 * The four formats, each with its own colour.
 *
 * The colour is doing real work rather than decorating: the eye finds "the red one" faster
 * than it reads four words. The hues also differ in lightness, so they stay apart in the
 * common forms of colour blindness where a pure hue difference would not.
 */
/** The format tag shown beside a recent file. */
function recentCategory(path: string): HomeCategory {
  const ext = (path.split('.').pop() ?? '').toLowerCase()
  if (ext === 'pdf') return 'pdf'
  if (ext === 'docx' || ext === 'doc') return 'docx'
  if (ext === 'xlsx' || ext === 'xls' || ext === 'csv') return 'xls'
  return 'ppt'
}

/**
 * The steamed bun that rides with the cursor and sits in the drag hint.
 *
 * It is the drawn illustration, not a line icon: a 24px outline of a basket read as a
 * generic "upload" glyph, which is what the artwork is there to avoid.
 */
function BunIcon({ size = 22 }: { size?: number }): React.JSX.Element {
  return (
    <img
      src={bunImage}
      width={size}
      height={size}
      alt=""
      draggable={false}
      aria-hidden="true"
      style={{ objectFit: 'contain' }}
    />
  )
}

const CARDS: Array<{
  category: HomeCategory
  label: string
  detail: string
  color: string
}> = [
  { category: 'ppt', label: 'PPTX', detail: '.pptx / .ppt', color: '#F97316' },
  { category: 'pdf', label: 'PDF', detail: '.pdf', color: '#EF4444' },
  { category: 'xls', label: 'XLS', detail: '.xlsx / .xls', color: '#10B981' },
  { category: 'docx', label: 'DOCX', detail: '.docx', color: '#0EA5E9' }
]

/**
 * The home page, which is also the new-tab page.
 *
 * It exists to answer one question — "what now?" — and to answer it while a file is
 * already being dragged: the pose changes as soon as a drag enters the window, before the
 * drop, because that is the moment the user is deciding whether to let go.
 */
export function HomeView({
  title,
  subtitle,
  idleImagePath,
  dragImagePath,
  dragBadgeImagePath,
  customHtmlPath,
  accentColor,
  onOpenSettings,
  onOpenAbout,
  onPick,
  recent = [],
  onOpenRecent,
  onRemoveRecent,
  onClearRecent
}: HomeViewProps): React.JSX.Element {
  const custom = useCustomHome(customHtmlPath, accentColor, onPick, onOpenSettings, onOpenAbout)
  const [dragging, setDragging] = useState(false)
  const [customIdle, setCustomIdle] = useState<string | null>(null)
  const [customDrag, setCustomDrag] = useState<string | null>(null)
  const [customBadge, setCustomBadge] = useState<string | null>(null)
  /**
   * The pointer position during a drag, in client coordinates.
   *
   * Held in state rather than written straight to a ref and a style property because the
   * badge has to re-render as it moves; the drag events arrive at pointer rate, which is
   * what a CSS transform can absorb cheaply.
   */
  const [pointer, setPointer] = useState<{ x: number; y: number } | null>(null)
  const dragTimer = useRef<number | null>(null)

  // A user image is served by the host rather than loaded from disk, because the webview
  // cannot read an arbitrary file path.
  useEffect(() => {
    setCustomIdle(idleImagePath ? 'http://home.localhost/asset/idle' : null)
    setCustomDrag(dragImagePath ? 'http://home.localhost/asset/drag' : null)
    setCustomBadge(dragBadgeImagePath ? 'http://home.localhost/asset/drag-badge' : null)
  }, [idleImagePath, dragImagePath, dragBadgeImagePath])

  useEffect(() => {
    const stop = (): void => {
      if (dragTimer.current) window.clearTimeout(dragTimer.current)
      dragTimer.current = null
      setDragging(false)
      // The badge follows the pointer, so it must not outlive the drag: a stale position
      // would leave a bun stranded on the page.
      setPointer(null)
    }

    const off = platform().onDragEvent((event) => {
      // leave and drop are the two events that mean the drag is over. Tauri does not
      // follow a drop with a leave, so treating only leave as the end would leave the
      // mascot in its drag pose until the next drag.
      if (event.type === 'leave' || event.type === 'drop') {
        stop()
        return
      }
      // Every drag event carries the pointer, which is what lets the badge track it.
      if (event.position) setPointer({ x: event.position.x, y: event.position.y })
      setDragging(true)
      // Safety net for a drag the window loses without either event (alt-tab, a shell
      // that swallows the cancel). This is a timeout on silence rather than a cap on the
      // drag: every over event pushes it back, so holding a file still over the window
      // for a long time still reads as a drag.
      if (dragTimer.current) window.clearTimeout(dragTimer.current)
      dragTimer.current = window.setTimeout(() => setDragging(false), 2500)
    })
    return () => {
      off()
      if (dragTimer.current) window.clearTimeout(dragTimer.current)
    }
  }, [])

  const pick = useCallback((category?: HomeCategory) => onPick(category), [onPick])

  const idle = customIdle ?? idleImage
  const dragPose = customDrag ?? dragImage
  const badge = customBadge
  const customEntryName = (customHtmlPath ?? '').split(/[\\/]/).pop() ?? ''

  if (custom.active) {
    return (
      <div className="home home-custom" data-testid="home-view">
        <iframe
          ref={custom.frameRef}
          className="home-frame"
          title="自定义首页"
          src={'http://home.localhost/custom/' + encodeURIComponent(customEntryName)}
          // The page is the user's own file; its scripts must run, which is the whole
          // point of replacing the home page.
          sandbox="allow-scripts allow-same-origin allow-forms"
          onLoad={() => {
            // The frame may have started after the last theme change.
            custom.frameRef.current?.contentWindow?.postMessage(
              { source: 'luocast-host', type: 'theme', accent: accentColor ?? '#7C5CFF' },
              '*'
            )
          }}
        />
      </div>
    )
  }

  return (
    <div className="home" data-dragging={dragging} data-testid="home-view">
      {/* The bun that follows the cursor while a file is dragged over the window.

          Fixed and pointer-events:none, because it is drawn over the page and must not
          intercept the drag it is reporting: a badge that ate the pointer would break the
          drop it exists to announce. Offset from the cursor so it does not sit under the
          pointer arrow, and positioned with transform rather than top/left so the hop can
          animate without fighting the position. */}
      {dragging && pointer
        ? createPortal(
            <div
              className="home-drag-badge"
              data-testid="home-drag-badge"
              aria-hidden="true"
              style={{
                // Tauri reports the drag position in PHYSICAL pixels while CSS lays out in
                // logical ones. Without this division the badge drifts away from the cursor
                // by exactly the display scale — barely on a 100% screen, wildly on a 150%
                // laptop, which is what made it look like it was pointing at nothing.
                // Centred on the pointer: translate3d puts the element's top-left corner
                // at the cursor, and the second translate pulls the badge back by half its
                // own size so the bun itself is under the point. Without it the art hangs
                // down and to the right, which reads as the badge lagging the cursor.
                transform:
                  'translate3d(' +
                  pointer.x / (window.devicePixelRatio || 1) +
                  'px, ' +
                  pointer.y / (window.devicePixelRatio || 1) +
                  'px, 0) translate(-50%, -50%)'
              }}
            >
              {badge ? (
                <img src={badge} alt="" draggable={false} />
              ) : (
                <span className="home-bun">
                  <BunIcon size={48} />
                </span>
              )}
            </div>,
            // Rendered on the body so no positioned or transformed ancestor can shift a
            // fixed element; the coordinates are viewport coordinates, and this keeps them
            // meaning that.
            document.body
          )
        : null}

      <div className="home-actions">
        <button
          type="button"
          className="home-icon-button"
          title="设置"
          aria-label="设置"
          data-testid="home-settings"
          onClick={onOpenSettings}
        >
          <span aria-hidden="true">⚙</span>
        </button>
        <button
          type="button"
          className="home-icon-button"
          title="关于洛映"
          aria-label="关于洛映"
          data-testid="home-about"
          onClick={onOpenAbout}
        >
          <Info size={17} />
        </button>
      </div>

      <div className="home-main">
        {/* Two groups rather than one flat column: on a wide window the hero sits on
            the left and the formats and recent files share a column on the right, while
            on a narrow window both still stack in the original centred order. */}
        <div className="home-hero">
          <h1 className="home-title">{title || '洛 映'}</h1>

          <button
            type="button"
            className="home-mascot"
            data-testid="home-mascot"
            onClick={() => pick()}
            aria-label="选择文件"
          >
            <img src={dragging ? dragPose : idle} alt="" draggable={false} />
            {/* The soft shadow under the mascot: she is standing on something, and without it
                she floats in the middle of the page. */}
            <span className="home-mascot-shadow" aria-hidden="true" />
          </button>

          {dragging ? (
            <p className="home-hint home-hint-drag" data-testid="home-drag-hint">
              <span className="home-bun" aria-hidden="true">
                <BunIcon size={20} />
              </span>
              投喂文件即可打开
            </p>
          ) : (
            <p className="home-hint">{subtitle || '请将文件拖到窗口内以打开'}</p>
          )}

          <button type="button" className="home-link" onClick={() => pick()}>
            或点击这里选择文件
          </button>
        </div>

        <div className="home-side">
          <div className="home-cards">
            {CARDS.map((card) => (
              <button
                type="button"
                key={card.category}
                className="home-card"
                data-testid={'home-card-' + card.category}
                onClick={() => pick(card.category)}
                style={{ '--card-color': card.color } as CSSProperties}
              >
                <span className="home-card-glyph" aria-hidden="true">
                  {card.label.charAt(0)}
                </span>
                <span className="home-card-text">
                  <span className="home-card-label">{card.label}</span>
                  <span className="home-card-detail">{card.detail}</span>
                </span>
              </button>
            ))}
          </div>

          {/* Outside .home-cards on purpose. That container is a two-column grid, so a
              section nested in it became a grid cell: the list was squeezed into one
              176px column and sat beside the cards instead of under them. */}
          {recent.length > 0 && (
            <section className="home-recent" data-testid="home-recent">
              <header className="home-recent-head">
                <span>最近打开</span>
                {onClearRecent && (
                  <button type="button" className="home-recent-clear" onClick={onClearRecent}>
                    清空记录
                  </button>
                )}
              </header>
              <ul className="home-recent-list">
                {recent.slice(0, 6).map((path) => {
                  const name = path.split(/[\\/]/).pop() ?? path
                  const kind = recentCategory(path)
                  return (
                    <li key={path} className="home-recent-item">
                      <button
                        type="button"
                        className="home-recent-open"
                        // The full path is the tooltip: the file name alone is ambiguous when a
                        // teacher has one deck per class.
                        title={path}
                        onClick={() => onOpenRecent?.(path)}
                      >
                        <span className="home-recent-tag" data-kind={kind}>
                          {kind.toUpperCase()}
                        </span>
                        <span className="home-recent-name">{name}</span>
                      </button>
                      {onRemoveRecent && (
                        <button
                          type="button"
                          className="home-recent-remove"
                          title="从记录中移除"
                          aria-label={'移除 ' + name}
                          onClick={() => onRemoveRecent(path)}
                        >
                          ×
                        </button>
                      )}
                    </li>
                  )
                })}
              </ul>
            </section>
          )}
        </div>
      </div>
    </div>
  )
}
