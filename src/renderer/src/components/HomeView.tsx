import { useCallback, useEffect, useRef, useState } from 'react'
import { platform } from '../platform/api'
import type { HomeCategory } from '../platform/api'
import idleImage from '../assets/mascot-idle.png'
import dragImage from '../assets/mascot-drag.png'

export interface HomeViewProps {
  /** What the page says. Empty fields fall back to the built-in wording. */
  title?: string
  subtitle?: string
  /** Absolute paths to the user's own art. Empty means the bundled mascot. */
  idleImagePath?: string
  dragImagePath?: string
  onOpenSettings: () => void
  onOpenAbout: () => void
  /** Called with the chosen file, or with a category when a card is clicked. */
  onPick: (category?: HomeCategory) => void
}

/** The four formats the cards offer, in the order the design shows them. */
const CARDS: Array<{ category: HomeCategory; label: string; detail: string; glyph: string }> = [
  { category: 'ppt', label: 'PPTX', detail: '.pptx / .ppt', glyph: '▤' },
  { category: 'pdf', label: 'PDF', detail: '便携文档', glyph: '▭' },
  { category: 'xls', label: 'XLS', detail: '.xlsx / .xls', glyph: '▦' },
  { category: 'docx', label: 'DOCX', detail: '.docx', glyph: '▥' }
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
  onOpenSettings,
  onOpenAbout,
  onPick
}: HomeViewProps): React.JSX.Element {
  const [dragging, setDragging] = useState(false)
  const [customIdle, setCustomIdle] = useState<string | null>(null)
  const [customDrag, setCustomDrag] = useState<string | null>(null)
  const dragTimer = useRef<number | null>(null)

  // A user image is served by the host rather than loaded from disk, because the webview
  // cannot read an arbitrary file path.
  useEffect(() => {
    setCustomIdle(idleImagePath ? 'http://home.localhost/asset/idle' : null)
    setCustomDrag(dragImagePath ? 'http://home.localhost/asset/drag' : null)
  }, [idleImagePath, dragImagePath])

  useEffect(() => {
    const off = platform().onDragEvent((event) => {
      if (event.type === 'enter' || event.type === 'over') {
        setDragging(true)
        // Tauri keeps sending over events; the timer is what ends the state when a drag
        // leaves without a leave event of its own.
        if (dragTimer.current) window.clearTimeout(dragTimer.current)
        dragTimer.current = window.setTimeout(() => setDragging(false), 1200)
      } else {
        setDragging(false)
        if (dragTimer.current) window.clearTimeout(dragTimer.current)
      }
    })
    return () => {
      off()
      if (dragTimer.current) window.clearTimeout(dragTimer.current)
    }
  }, [])

  const pick = useCallback((category?: HomeCategory) => onPick(category), [onPick])

  const idle = customIdle ?? idleImage
  const active = customDrag ?? dragImage

  return (
    <div className="home" data-dragging={dragging} data-testid="home-view">
      <div className="home-actions">
        <button
          type="button"
          className="home-icon-button"
          title="关于洛映"
          aria-label="关于洛映"
          data-testid="home-about"
          onClick={onOpenAbout}
        >
          i
        </button>
        <button
          type="button"
          className="home-icon-button"
          title="设置"
          aria-label="设置"
          data-testid="home-settings"
          onClick={onOpenSettings}
        >
          ⚙
        </button>
      </div>

      <div className="home-main">
        <h1 className="home-title">{title || '洛 映'}</h1>

        <button
          type="button"
          className="home-mascot"
          data-testid="home-mascot"
          onClick={() => pick()}
          aria-label="选择文件"
        >
          <img src={dragging ? active : idle} alt="" draggable={false} />
        </button>

        <p className="home-hint">{dragging ? '松手即可打开' : subtitle || '请将文件拖到窗口内以打开'}</p>

        <button type="button" className="home-link" onClick={() => pick()}>
          或点击这里选择文件
        </button>

        <div className="home-cards">
          {CARDS.map((card) => (
            <button
              type="button"
              key={card.category}
              className="home-card"
              data-testid={'home-card-' + card.category}
              onClick={() => pick(card.category)}
            >
              <span className="home-card-glyph" aria-hidden="true">
                {card.glyph}
              </span>
              <span className="home-card-label">{card.label}</span>
              <span className="home-card-detail">{card.detail}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}
