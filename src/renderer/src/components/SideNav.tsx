import { useCallback, useEffect, useRef, useState } from 'react'
import { useAppStore } from '../store'

interface SideNavProps {
  visible: boolean
  onPrev: () => void
  onNext: () => void
  /** Current page, zero based. */
  pageIndex: number
  pageCount: number
  /**
   * Jump straight to a page, zero based.
   *
   * Optional because the component can find the active tab itself, and the side bar is only
   * ever shown for one. Passing it is an override for a caller that already holds a page
   * setter; leaving it out is not a broken tile, it is the normal case.
   */
  onJump?: (page: number) => void
}

/**
 * The progress through the deck, as a fraction from 0 to 1.
 *
 * Exported because the bar's width is the one piece of arithmetic here worth pinning in a
 * test: an off-by-one shows a deck of 62 as 61/62 full on its own last page, which reads as
 * a bug to anyone who looks at it.
 */
export function pageProgress(pageIndex: number, pageCount: number): number {
  if (!Number.isFinite(pageCount) || pageCount <= 0) return 0
  const done = Math.min(Math.max(pageIndex + 1, 0), pageCount)
  return done / pageCount
}

/** The page number to jump to, or null when the input cannot be read as one. */
export function parsePageJump(raw: string, pageCount: number): number | null {
  const trimmed = raw.trim()
  if (!/^\d+$/.test(trimmed)) return null
  const wanted = Number(trimmed)
  // Clamped rather than rejected: typing 99 into a 62-page deck means the last page, and
  // silently doing nothing is the behaviour people describe as a broken field.
  if (wanted < 1) return null
  return Math.min(wanted, Math.max(1, pageCount)) - 1
}

/**
 * A rounded chevron, drawn rather than typed.
 *
 * The arrow glyphs in the UI font are filled, and at 16px on a frosted tile they read as
 * a blob. A stroked path keeps the weight even and the ends round.
 */
function Arrow({ up }: { up: boolean }): React.JSX.Element {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d={up ? 'M4 10l4-4 4 4' : 'M4 6l4 4 4-4'}
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

/**
 * The side paging stack: three frosted tiles, mirrored on both edges.
 *
 * Two groups rather than one because a presenter reaches for whichever edge is nearer
 * their hand, and a class-facing screen has no natural "correct" side. Each group is a
 * column of three: previous, the page number with its progress bar, next.
 *
 * The page number doubles as a jump field. A 62-page deck is not navigable by repeated
 * tapping, and a presenter asked "go back to slide 40" needs to arrive there in one move.
 */
export function SideNav({
  visible,
  onPrev,
  onNext,
  pageIndex,
  pageCount,
  onJump
}: SideNavProps) {
  /**
   * Which side has its jump field open, if either.
   *
   * A single boolean was enough to open a field but not to say which one: both edges share
   * the same state, so clicking the left page tile put a field on the left *and* on the
   * right, both bound to one inputRef. Focus went to whichever mounted last, and touching
   * the other side's field blurred it — which commits — so the field closed before it could
   * be typed into. The side is now part of the state, and each edge keeps its own ref.
   */
  const [jumpingSide, setJumpingSide] = useState<'left' | 'right' | null>(null)
  const [draft, setDraft] = useState('')
  const leftInputRef = useRef<HTMLInputElement | null>(null)
  const rightInputRef = useRef<HTMLInputElement | null>(null)
  // Read once, at the top, so the hook order is fixed. The side bar is only rendered while
  // a deck is open, so a tab id is what makes the tile a real control.
  const hasTab = useAppStore((s) => s.activeTabId !== null)

  useEffect(() => {
    if (!jumpingSide) return
    const ref = jumpingSide === 'left' ? leftInputRef : rightInputRef
    ref.current?.select()
  }, [jumpingSide])

  /**
   * Where a jump goes.
   *
   * The caller's handler when it passed one, otherwise the active tab's own page setter.
   * Resolved here rather than required from the caller so the page tile is never a button
   * that does nothing: the side bar is only rendered for an open deck, so the active tab is
   * the deck being paged through.
   */
  const jumpTo = useCallback(
    (page: number): void => {
      if (onJump) {
        onJump(page)
        return
      }
      const state = useAppStore.getState()
      if (state.activeTabId) state.setPage(state.activeTabId, page)
    },
    [onJump]
  )

  const canJump = onJump !== undefined || hasTab

  const commitJump = useCallback((): void => {
    const target = parsePageJump(draft, pageCount)
    if (target !== null) jumpTo(target)
    setJumpingSide(null)
    setDraft('')
  }, [draft, pageCount, jumpTo])

  const progress = pageProgress(pageIndex, pageCount)

  /** One mirrored stack. Both edges get the same three tiles in the same order. */
  const stack = (side: 'left' | 'right'): React.JSX.Element => (
    <div
      className="side-nav"
      data-side={side}
      data-visible={visible}
      data-testid={'side-nav-' + side}
    >
      <button
        type="button"
        className="side-nav-tile"
        aria-label="上一页"
        data-testid={'side-prev-' + side}
        onClick={onPrev}
      >
        <Arrow up />
      </button>

      {/* The page tile is only a button when it can actually take you somewhere.
          Rendering a button that ignores its press is the thing that reads as broken, and
          a caller that has no jump handler gets a plain readout instead. Every current
          caller passes one; this is what stops a future one from shipping a dead tile. */}
      <button
        type="button"
        className="side-nav-tile side-nav-page"
        aria-label={
          canJump
            ? '第 ' + (pageIndex + 1) + ' 页，共 ' + pageCount + ' 页，点击跳转'
            : '第 ' + (pageIndex + 1) + ' 页，共 ' + pageCount + ' 页'
        }
        data-testid={'side-page-' + side}
        data-jumpable={canJump ? 'true' : 'false'}
        disabled={!canJump}
        onClick={() => {
          if (!canJump) return
          setDraft(String(pageIndex + 1))
          setJumpingSide(side)
        }}
      >
        <span className="side-nav-count" data-testid={'side-count-' + side}>
          {pageIndex + 1}/{pageCount}
        </span>
        {/* The progress bar is a child of the tile so it sits inside the rounded corner.
            Width comes from the fraction, which is the part worth testing. */}
        <span className="side-nav-progress" aria-hidden="true">
          <span
            className="side-nav-progress-fill"
            data-testid={'side-progress-' + side}
            style={{ width: progress * 100 + '%' }}
          />
        </span>
      </button>

      <button
        type="button"
        className="side-nav-tile"
        aria-label="下一页"
        data-testid={'side-next-' + side}
        onClick={onNext}
      >
        <Arrow up={false} />
      </button>

      {jumpingSide === side ? (
        <div className="side-nav-jump" data-testid={'side-jump-' + side}>
          <input
            ref={side === 'left' ? leftInputRef : rightInputRef}
            type="text"
            inputMode="numeric"
            className="side-nav-jump-input"
            data-testid={'side-jump-input-' + side}
            aria-label="跳转到页码"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              // The page keys are bound globally, so typing "12" into this field would
              // otherwise turn the page twice on the way to the digit.
              event.stopPropagation()
              if (event.key === 'Enter') commitJump()
              if (event.key === 'Escape') {
                setJumpingSide(null)
                setDraft('')
              }
            }}
            // Blurring commits rather than cancels: a presenter who taps away has finished
            // with the field, and discarding a typed page number would feel like a misfire.
            onBlur={commitJump}
          />
        </div>
      ) : null}
    </div>
  )

  return (
    <>
      {stack('left')}
      {stack('right')}
    </>
  )
}
