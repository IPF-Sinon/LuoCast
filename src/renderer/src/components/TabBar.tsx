import { Fragment, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { ViewMode } from '@shared/types'
import type { TabItem } from '../lib/tabs'
import { Folder, Grid, Settings } from './icons'

interface TabBarProps {
  tabs: TabItem[]
  activeTabId: string | null
  onActivate: (tabId: string) => void
  onClose: (tabId: string) => void
  /**
   * Open a new tab.
   *
   * Separate from onPick because the two are different promises: the + button adds a
   * page to work from, and the folder button asks for a file. They used to share one
   * handler, so + opened a file dialog and there was no way to reach the new-tab page
   * except the keyboard.
   */
  onNewTab: () => void
  onPick: () => void
  onSettings: () => void
  /**
   * Switch how the open document is laid out.
   *
   * Lives here rather than in the floating ball: the ball is for annotating during a lesson,
   * and reading mode is a preference set once rather than a pen stroke. Keeping it in the
   * ball also made that menu longer than the tools it exists to hold.
   */
  viewMode?: ViewMode
  onViewMode?: (mode: ViewMode) => void
  /** Tauri native window drag region; disabled while fullscreen. */
  draggable?: boolean
}

/** Status dot on a tab: converting, partial, ready or failed. */
function statusOf(tab: TabItem): 'loading' | 'partial' | 'ready' | 'error' {
  if (tab.status === 'error') return 'error'
  if (tab.status === 'loading') return 'loading'
  if (tab.headOnly) return 'partial'
  return 'ready'
}

/**
 * The single top strip: tabs on the left, actions on the right.
 *
 * This replaces a separate tab bar plus a separate title bar. The file name used to
 * appear three times (window title, tab, header), and the header carried a close
 * button duplicating the one Windows already draws, so the row is now one layer.
 */
export function TabBar({
  tabs,
  activeTabId,
  onActivate,
  onClose,
  onNewTab,
  onPick,
  onSettings,
  viewMode,
  onViewMode,
  draggable = true
}: TabBarProps) {
  const [closing, setClosing] = useState<ReadonlySet<string>>(new Set())
  const [ghosts, setGhosts] = useState<Array<{ tab: TabItem; index: number }>>([])
  const [indicator, setIndicator] = useState<{ left: number; width: number } | null>(null)
  const [overflow, setOverflow] = useState({ left: false, right: false })
  const [panning, setPanning] = useState(false)
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const timers = useRef(new Map<string, number>())
  const drag = useRef<{ startX: number; startLeft: number; moved: boolean } | null>(null)
  const suppressClick = useRef(false)
  useEffect(() => () => {
    for (const timeout of timers.current.values()) window.clearTimeout(timeout)
  }, [])
  useLayoutEffect(() => {
    const scroller = scrollRef.current
    if (!scroller || !activeTabId) {
      setIndicator(null)
      return
    }
    const measure = (): void => {
      const element = scroller.querySelector<HTMLElement>('[data-testid="tab-' + activeTabId + '"]')
      if (!element) {
        setIndicator(null)
        return
      }
      setIndicator({ left: element.offsetLeft, width: element.offsetWidth })
      // Only report which sides have hidden tabs. Scrolling the active tab into view here
      // would run on every scroll event and snap the strip straight back, so the user could
      // never scroll away from the active tab.
      const max = Math.max(0, scroller.scrollWidth - scroller.clientWidth)
      const left = scroller.scrollLeft > 1
      const right = scroller.scrollLeft < max - 1
      setOverflow((previous) =>
        previous.left === left && previous.right === right ? previous : { left, right }
      )
    }
    measure()
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null
    observer?.observe(scroller)
    const element = scroller.querySelector<HTMLElement>('[data-testid="tab-' + activeTabId + '"]')
    if (element) observer?.observe(element)
    scroller.addEventListener('scroll', measure, { passive: true })
    window.addEventListener('resize', measure)
    return () => {
      observer?.disconnect()
      scroller.removeEventListener('scroll', measure)
      window.removeEventListener('resize', measure)
    }
  }, [activeTabId, tabs.length, closing])

  // Switching tabs from the keyboard or the tray can move the active tab outside the
  // visible strip. 'nearest' leaves the scroll position alone while it is in view. This
  // must not run on scroll: that is what made the strip unscrollable by hand.
  useLayoutEffect(() => {
    const scroller = scrollRef.current
    if (!scroller || !activeTabId) return
    const element = scroller.querySelector<HTMLElement>('[data-testid="tab-' + activeTabId + '"]')
    if (!element) return
    const left = scroller.scrollLeft
    const right = left + scroller.clientWidth
    const elementRight = element.offsetLeft + element.offsetWidth
    if (element.offsetLeft < left || elementRight > right) {
      element.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    }
  }, [activeTabId, tabs.length])

  const closeAnimated = (tabId: string): void => {
    if (closing.has(tabId)) return
    setClosing((previous) => new Set(previous).add(tabId))
    // Switch content now and leave the tab to animate out as a ghost: waiting for the
    // animation before closing made the neighbour render 180ms late, which read as a hitch.
    const index = tabs.findIndex((tab) => tab.tabId === tabId)
    const tab = tabs[index]
    if (tab) setGhosts((previous) => [...previous, { tab, index }])
    onClose(tabId)
    const timeout = window.setTimeout(() => {
      timers.current.delete(tabId)
      setClosing((previous) => {
        const next = new Set(previous)
        next.delete(tabId)
        return next
      })
      setGhosts((previous) => previous.filter((ghost) => ghost.tab.tabId !== tabId))
    }, 180)
    timers.current.set(tabId, timeout)
  }
  return (
    <div
      className="topbar"
      data-testid="tabbar"
      data-tauri-drag-region={draggable ? '' : undefined}
    >
      <div
        className="tabbar-scroll"
        ref={scrollRef}
        role="tablist"
        data-overflow-left={overflow.left ? 'true' : undefined}
        data-overflow-right={overflow.right ? 'true' : undefined}
        data-panning={panning ? 'true' : undefined}
        onWheel={(event) => {
          const scroller = scrollRef.current
          if (!scroller || scroller.scrollWidth <= scroller.clientWidth) return
          if (Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return
          scroller.scrollLeft += event.deltaY
        }}
        onPointerDown={(event) => {
          // A grabbed strip pans like a browser's overscroll strip: press and drag moves
          // the tabs. Only the primary button, and never on the close or new buttons.
          if (event.button !== 0 || !(event.target instanceof Element)) return
          if (event.target.closest('.tab-close, .tab-new')) return
          const scroller = scrollRef.current
          if (!scroller || scroller.scrollWidth <= scroller.clientWidth) return
          drag.current = { startX: event.clientX, startLeft: scroller.scrollLeft, moved: false }
        }}
        onPointerMove={(event) => {
          const state = drag.current
          const scroller = scrollRef.current
          if (!state || !scroller) return
          const delta = event.clientX - state.startX
          if (Math.abs(delta) > 4) {
            state.moved = true
            setPanning(true)
            // Capture only after the drag is real: capturing on pointerdown retargets the
            // click away from the tab and tabs would stop switching.
            if (scroller.hasPointerCapture?.(event.pointerId) === false) {
              scroller.setPointerCapture?.(event.pointerId)
            }
          }
          scroller.scrollLeft = state.startLeft - delta
        }}
        onPointerUp={(event) => {
          const state = drag.current
          drag.current = null
          setPanning(false)
          if (scrollRef.current?.hasPointerCapture?.(event.pointerId)) {
            scrollRef.current.releasePointerCapture(event.pointerId)
          }
          // A drag that moved is not a click: swallowing it stops the pointerup landing
          // on a tab from switching to it.
          suppressClick.current = !!state?.moved
          if (suppressClick.current) window.setTimeout(() => (suppressClick.current = false), 0)
        }}
        onPointerCancel={() => {
          drag.current = null
          setPanning(false)
        }}
      >
        {indicator ? (
          <span
            className="tab-indicator"
            aria-hidden="true"
            data-testid="tab-indicator"
            style={{ transform: 'translateX(' + indicator.left + 'px)', width: indicator.width }}
          />
        ) : null}
        {tabs.map((tab, index) => (
          <Fragment key={'slot-' + tab.tabId}>
            {ghosts
              .filter((ghost) => ghost.index === index)
              .map((ghost) => (
                <div
                  key={'ghost-' + ghost.tab.tabId}
                  className="tab"
                  data-closing="true"
                  data-testid={'tab-ghost-' + ghost.tab.tabId}
                  aria-hidden="true"
                >
                  <span className="tab-dot" data-state={statusOf(ghost.tab)} />
                  <span className="tab-title">{ghost.tab.title}</span>
                  <span className="tab-close">×</span>
                </div>
              ))}
          <div
            key={tab.tabId}
            className="tab"
            data-active={tab.tabId === activeTabId}
            data-closing={closing.has(tab.tabId) ? 'true' : undefined}
            data-testid={'tab-' + tab.tabId}
            title={tab.filePath}
            onClick={() => {
              if (suppressClick.current) return
              onActivate(tab.tabId)
            }}
            role="tab"
            aria-selected={tab.tabId === activeTabId}
            tabIndex={0}
            onKeyDown={(event) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault()
                onActivate(tab.tabId)
              }
            }}
          >
            <span className="tab-dot" data-state={statusOf(tab)} aria-hidden="true" />
            <span className="tab-title" data-testid="deck-name">
              {tab.title}
            </span>
            <button
              type="button"
              className="tab-close"
              aria-label="关闭标签"
              data-testid={'tab-close-' + tab.tabId}
              onClick={(event) => {
                event.stopPropagation()
                closeAnimated(tab.tabId)
              }}
            >
              ×
            </button>
          </div>
          </Fragment>
        ))}
        {ghosts
          .filter((ghost) => ghost.index >= tabs.length)
          .map((ghost) => (
            <div
              key={'ghost-' + ghost.tab.tabId}
              className="tab"
              data-closing="true"
              data-testid={'tab-ghost-' + ghost.tab.tabId}
              aria-hidden="true"
            >
              <span className="tab-dot" data-state={statusOf(ghost.tab)} />
              <span className="tab-title">{ghost.tab.title}</span>
              <span className="tab-close">×</span>
            </div>
          ))}
        <button type="button" className="tab-new" aria-label="新标签页" title="新标签页" data-testid="tab-new" onClick={onNewTab}>
          +
        </button>
      </div>

      <div className="topbar-actions">
        <button
          type="button"
          className="icon-btn"
          title="打开文件"
          aria-label="打开文件"
          data-testid="open-file"
          onClick={onPick}
        >
          <Folder size={17} />
        </button>
        {onViewMode && (
          <button
            type="button"
            className="icon-btn"
            title={viewMode === 'single-column' ? '切换为单页' : '切换为单栏'}
            aria-label="切换阅读方式"
            data-testid="toggle-view-mode"
            data-mode={viewMode ?? 'slide'}
            onClick={() => onViewMode(viewMode === 'single-column' ? 'slide' : 'single-column')}
          >
            <Grid size={17} />
          </button>
        )}
        <button
          type="button"
          className="icon-btn"
          title="设置"
          aria-label="设置"
          data-testid="open-settings"
          onClick={onSettings}
        >
          <Settings size={17} />
        </button>
      </div>
    </div>
  )
}
