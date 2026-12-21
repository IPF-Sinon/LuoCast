import { useEffect, useState } from 'react'
import { getVersion } from '@tauri-apps/api/app'
import { platform } from '../platform/api'
import { Close } from './icons'
// The brand mark is bundled through Vite rather than referenced as /icon.png: the renderer
// has no public copy of the icon, so that absolute URL resolved to nothing and the dialog
// showed a broken image. Importing makes the bundler emit a hashed asset and hand back its
// URL, which is also what survives the relative base the Tauri build uses. The mascot is the
// mark the brand ships in the renderer's own assets; src-tauri/icons is outside this bundle
// and cannot be imported from here.
// The application's own icon, not the mascot: "about" answers "what program is this",
// and the mark that identifies it is the one the installer and the task bar show.
import brandMark from '../assets/app-icon.png'

const GITHUB_URL = 'https://github.com/IPF-Sinon/LuoCast'

export interface AboutModalProps {
  open: boolean
  /** Render in a tab instead of as a modal. */
  embedded?: boolean
  onClose: () => void
}

/**
 * Project information.
 *
 * The Star button is the point of the dialog: this is free software that asks for nothing
 * else, and the request is made once, where the user went looking for the version number,
 * rather than on every launch.
 */
export function AboutModal({ open, embedded = false, onClose }: AboutModalProps): React.JSX.Element | null {
  const [version, setVersion] = useState('')

  useEffect(() => {
    if (!open) return
    let cancelled = false
    void getVersion()
      .then((v) => {
        if (!cancelled) setVersion(v)
      })
      .catch(() => {
        // Outside Tauri there is no version to report; the dialog still opens.
      })
    return () => {
      cancelled = true
    }
  }, [open])

  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])

  if (!open) return null

  return (
    <div
      className={embedded ? 'about-tab-page' : 'about-backdrop'}
      role={embedded ? 'region' : 'dialog'}
      aria-modal={embedded ? undefined : true}
      aria-label="关于洛映"
    >
      <div className="about" data-testid="about-modal">
        {embedded ? null : (
          <button type="button" className="about-close" aria-label="关闭" onClick={onClose}>
            <Close />
          </button>
        )}

        <img className="about-icon" src={brandMark} alt="" draggable={false} />
        <h2 className="about-name">洛映</h2>
        <p className="about-version">{version ? 'v' + version : ''}</p>
        <p className="about-desc">
          面向课堂的开源课件放映器。演示文稿、文档、表格与 PDF 均可原生秒开，批注与白板随手可用。
        </p>

        <button
          type="button"
          className="about-star"
          data-testid="about-star"
          onClick={() => void platform().openUrl(GITHUB_URL)}
        >
          前往 GitHub 点个 Star ⭐
        </button>
      </div>
    </div>
  )
}
