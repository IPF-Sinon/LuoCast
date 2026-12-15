import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'

interface ContextSubmenuProps {
  label: string
  testId: string
  disabled?: boolean
  children: ReactNode
}

/**
 * A right-click menu item that opens a nested menu.
 *
 * The nested panel is positioned in viewport coordinates so it can escape the parent menu's
 * overflow clip, and flips left/up when there is not enough room on the right or below.
 * Clicking a checkbox item does not close the menu; clicking a share action closes it through
 * the caller's handler.
 */
export function ContextSubmenu({
  label,
  testId,
  disabled = false,
  children
}: ContextSubmenuProps): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null)
  const itemRef = useRef<HTMLButtonElement | null>(null)
  const panelRef = useRef<HTMLDivElement | null>(null)

  const show = (): void => {
    if (!disabled) setOpen(true)
  }
  const hide = (): void => {
    setOpen(false)
    setPos(null)
  }

  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        hide()
        itemRef.current?.focus()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [open])

  useLayoutEffect(() => {
    if (!open) return
    const item = itemRef.current
    const panel = panelRef.current
    if (!item || !panel) return
    const rect = item.getBoundingClientRect()
    const width = panel.offsetWidth || 170
    const height = panel.offsetHeight || 150
    let left = rect.right + 4
    if (left + width > window.innerWidth - 8) left = rect.left - width - 4
    left = Math.max(8, Math.min(left, window.innerWidth - width - 8))
    let top = rect.top
    if (top + height > window.innerHeight - 8) top = window.innerHeight - height - 8
    top = Math.max(8, top)
    setPos({ left, top })
  }, [open])

  return (
    <div className="stage-menu-item" onMouseEnter={show} onMouseLeave={hide}>
      <button
        ref={itemRef}
        type="button"
        role="menuitem"
        aria-haspopup="menu"
        aria-expanded={open}
        data-testid={testId}
        disabled={disabled}
        onClick={(event) => {
          event.stopPropagation()
          if (open) hide()
          else show()
        }}
        onKeyDown={(event) => {
          if (event.key === 'ArrowRight' || event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            show()
            window.requestAnimationFrame(() => {
              panelRef.current?.querySelector<HTMLElement>('button')?.focus()
            })
          }
        }}
      >
        {label}
        <span className="stage-menu-arrow" aria-hidden="true">
          ▸
        </span>
      </button>
      {open ? (
        <div
          ref={panelRef}
          className="stage-submenu"
          role="menu"
          aria-label={label}
          data-testid={testId + '-panel'}
          style={{
            left: pos?.left ?? 0,
            top: pos?.top ?? 0,
            visibility: pos ? 'visible' : 'hidden'
          }}
          onClick={(event) => event.stopPropagation()}
        >
          {children}
        </div>
      ) : null}
    </div>
  )
}
