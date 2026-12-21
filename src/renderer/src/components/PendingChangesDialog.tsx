interface PendingChangesDialogProps {
  open: boolean
  title: string
  detail?: string
  /** The choice for one item in a close queue. */
  onDecide: (choice: 'save' | 'discard' | 'cancel') => void
  busy?: boolean
}

/**
 * One question for a close queue item: save, discard, or stop closing.
 *
 * Deliberately not the annotation-specific dialog: settings, ink and element transforms
 * all reach the same decision here, and one wording keeps the queue predictable.
 */
export function PendingChangesDialog({
  open,
  title,
  detail,
  onDecide,
  busy = false
}: PendingChangesDialogProps): React.JSX.Element | null {
  if (!open) return null
  return (
    <div className="exit-dialog-backdrop" data-testid="pending-changes-dialog" role="presentation">
      <div className="exit-dialog" role="dialog" aria-modal="true" aria-label={title}>
        <h2>{title}</h2>
        {detail ? <p>{detail}</p> : null}
        <div className="exit-dialog-actions">
          <button
            type="button"
            className="btn"
            data-testid="pending-cancel"
            disabled={busy}
            onClick={() => onDecide('cancel')}
          >
            取消
          </button>
          <button
            type="button"
            className="btn"
            data-testid="pending-discard"
            disabled={busy}
            onClick={() => onDecide('discard')}
          >
            不保存
          </button>
          <button
            type="button"
            className="btn btn-primary"
            data-testid="pending-save"
            disabled={busy}
            onClick={() => onDecide('save')}
          >
            {busy ? '正在保存…' : '保存'}
          </button>
        </div>
      </div>
    </div>
  )
}
