import { useState } from 'react'

interface ExitInkDialogProps {
  open: boolean
  /** Called with the choice, the retention choices, and whether to remember them. */
  onDecide: (choice: 'keep' | 'discard', answer: ExitInkAnswer) => void
  /** Stay in the show, dismissing the dialog. */
  onCancel: () => void
  /** Whether there is anything to ask about the moved/resized elements. */
  hasTransforms?: boolean
  /** The saved preference, so the checkboxes start where the presenter left them. */
  keepElementMove?: boolean
  keepElementScale?: boolean
}

/** What the presenter chose about annotations and the elements they changed. */
export interface ExitInkAnswer {
  /** Remember this answer for future shows. */
  remember: boolean
  keepElementMove: boolean
  keepElementScale: boolean
}

/**
 * Asks what to do with the annotations drawn during this show.
 *
 * Presenters annotate constantly, so asking every single time would be noise; the
 * "remember" checkbox turns the answer into a setting after the first time.
 */
export function ExitInkDialog({
  open,
  onDecide,
  onCancel,
  hasTransforms = false,
  keepElementMove = false,
  keepElementScale = false
}: ExitInkDialogProps) {
  const [remember, setRemember] = useState(false)
  const [move, setMove] = useState(keepElementMove)
  const [scale, setScale] = useState(keepElementScale)

  if (!open) return null

  return (
    <div className="exit-dialog-backdrop" data-testid="exit-ink-dialog" role="presentation">
      <div className="exit-dialog" role="dialog" aria-modal="true">
        <h2>是否保留本次放映的批注笔迹？</h2>
        <p>保留后下次打开同一份文稿仍能看到这些笔迹。</p>

        <label className="exit-dialog-remember">
          <input
            type="checkbox"
            checked={remember}
            data-testid="exit-ink-remember"
            onChange={(event) => setRemember(event.target.checked)}
          />
          记住我的选择（始终按此操作）
        </label>

        {hasTransforms ? (
          <fieldset className="exit-dialog-transforms" data-testid="exit-transform-options">
            <legend>本次放映中移动或缩放的元素</legend>
            <label>
              <input
                type="checkbox"
                checked={move}
                data-testid="exit-keep-move"
                onChange={(event) => setMove(event.target.checked)}
              />
              保留移动位置
            </label>
            <label>
              <input
                type="checkbox"
                checked={scale}
                data-testid="exit-keep-scale"
                onChange={(event) => setScale(event.target.checked)}
              />
              保留缩放与旋转
            </label>
          </fieldset>
        ) : null}

        <div className="exit-dialog-actions">
          <button type="button" className="btn" onClick={onCancel} data-testid="exit-ink-cancel">
            继续放映
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => onDecide('discard', { remember, keepElementMove: move, keepElementScale: scale })}
            data-testid="exit-ink-discard"
          >
            不保留
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => onDecide('keep', { remember, keepElementMove: move, keepElementScale: scale })}
            data-testid="exit-ink-keep"
          >
            保留
          </button>
        </div>
      </div>
    </div>
  )
}
