import { useEffect, useState } from 'react'
import { getVersion } from '@tauri-apps/api/app'
import { platform } from '../platform/api'
import { Close } from './icons'

const GITHUB_URL = 'https://github.com/IPF-Sinon/LuoCast'

export interface AboutModalProps {
  open: boolean
  onClose: () => void
}

/**
 * Project information.
 *
 * The Star button is the point of the dialog: this is free software that asks for nothing
 * else, and the request is made once, where the user went looking for the version number,
 * rather than on every launch.
 */
export function AboutModal({ open, onClose }: AboutModalProps): React.JSX.Element | null {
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
    <div className="about-backdrop" role="dialog" aria-modal="true" aria-label="关于洛映">
      <div className="about" data-testid="about-modal">
        <button type="button" className="about-close" aria-label="关闭" onClick={onClose}>
          <Close />
        </button>

        <img className="about-icon" src="/icon.png" alt="" draggable={false} />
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
