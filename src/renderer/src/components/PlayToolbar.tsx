import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'

/** Widest the pen/eraser panel gets, matching .ink-popover's max-width. */
const POPOVER_WIDTH = 320
/** Smallest gap the panel keeps from a window edge. */
const POPOVER_MARGIN = 8
import {
  Board,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  EndShow,
  Eraser,
  Magnifier,
  Pen,
  Pointer,
  Trash,
  Undo
} from './icons'
import { EraserPopover, PenPopover } from './InkPopover'

export type PlayTool = 'pointer' | 'pen' | 'eraser'

/** Which settings panel is open, if any. */
export type PopoverKind = 'pen' | 'eraser' | null

interface PlayToolbarProps {
  tool: PlayTool
  boardOpen: boolean
  canUndo: boolean
  penColor: string
  penWidth: number
  eraserSize: number
  visible: boolean
  popover: PopoverKind
  /** Hide the paging buttons when side navigation is in use. */
  hidePaging?: boolean
  /**
   * True while the magnifier is on. Independent of the tool: it is a lens, not a pen.
   *
   * Optional, along with the handlers below, so that a caller which has no lens yet still
   * renders a working bar instead of failing to compile. The button only appears when
   * there is something to switch on.
   */
  magnifierOn?: boolean
  /** Which page is showing, zero based. Omitted means no page capsule. */
  pageIndex?: number
  pageCount?: number
  /** Animation steps on the current page, and how many have run. */
  step?: number
  totalSteps?: number
  /** Hide the page capsule when the column view shows the page number itself. */
  hidePageCapsule?: boolean
  onTool: (tool: PlayTool) => void
  onPopover: (kind: PopoverKind) => void
  onPrev: () => void
  onNext: () => void
  onToggleBoard: () => void
  onToggleMagnifier?: () => void
  onColor: (color: string) => void
  onWidth: (width: number) => void
  onEraserSize: (size: number) => void
  onUndo: () => void
  onClear: () => void
  onEnd: () => void
  /** Put the bar away. It comes back when the pointer returns to the bottom edge. */
  onCollapse?: () => void
  /** Jump straight to a page, one based as the user typed it. */
  onJumpToPage?: (page: number) => void
  /**
   * Show or hide the bar, driven by the pull tab on the window's bottom edge.
   *
   * Explicit state, not an edge hover: the presenter can put the bar away on purpose, and
   * a touch screen has no pointer to bring it back with. A caller that does not supply
   * this keeps a working tab that can hide the bar but not reopen it.
   */
  onToggleVisible?: (visible: boolean) => void
}

/**
 * The page number in the middle of the bar.
 *
 * Clicking it turns it into a number field in place. It replaces itself rather than
 * opening a panel because a jump is a one-number errand: a popover would cover the slide
 * and then need dismissing, which is more work than typing the number.
 */
function PageCapsule(props: {
  pageIndex: number
  pageCount: number
  step: number
  totalSteps: number
  onJumpToPage: (page: number) => void
}) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  const inputRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    if (!editing) return
    const input = inputRef.current
    if (!input) return
    input.focus()
    input.select()
  }, [editing])

  const commit = (): void => {
    const parsed = Number.parseInt(draft, 10)
    setEditing(false)
    setDraft('')
    if (!Number.isFinite(parsed)) return
    // The user types a page number, not an index; the page is clamped by the store.
    props.onJumpToPage(parsed)
  }

  if (editing) {
    return (
      <input
        ref={inputRef}
        className="page-jump"
        data-testid="page-jump-input"
        type="text"
        inputMode="numeric"
        value={draft}
        aria-label="跳到指定页"
        onChange={(event) => setDraft(event.target.value.replace(/[^0-9]/g, ''))}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault()
            commit()
            return
          }
          if (event.key === 'Escape') {
            // Only the field closes. Escape is also "leave the show", so it has to be
            // stopped here or cancelling a jump would end the presentation.
            event.preventDefault()
            event.stopPropagation()
            setEditing(false)
            setDraft('')
          }
        }}
        onBlur={commit}
      />
    )
  }

  const total = Math.max(1, props.pageCount)
  const ratio = Math.min(1, Math.max(0, (props.pageIndex + 1) / total))

  return (
    <button
      type="button"
      className="page-capsule"
      data-testid="page-capsule"
      title="点击跳转到指定页"
      aria-label={'第 ' + (props.pageIndex + 1) + ' 页，共 ' + props.pageCount + ' 页，点击跳转'}
      onClick={() => {
        setDraft(String(props.pageIndex + 1))
        setEditing(true)
      }}
    >
      <span data-testid="page-capsule-label">
        {props.pageIndex + 1} / {props.pageCount}
      </span>
      {props.totalSteps > 0 ? (
        <span className="page-capsule-step" data-testid="page-capsule-step">
          · {props.step}/{props.totalSteps}
        </span>
      ) : null}
      <span className="page-capsule-track" aria-hidden="true">
        <span className="page-capsule-fill" style={{ width: Math.round(ratio * 100) + '%' }} />
      </span>
    </button>
  )
}

/**
 * Floating playback toolbar.
 *
 * The bar keeps a fixed height. Colour and width used to be inlined here, which made
 * the bar grow and shift the paging buttons whenever the pen was selected; those now
 * live in a panel that floats above the bar instead.
 */
export function PlayToolbar(props: PlayToolbarProps) {
  const { tool, boardOpen, canUndo, penColor, penWidth, eraserSize, visible, popover } = props
  /** The button row, so a tool's settings panel can open above its own button. */
  const clusterRef = useRef<HTMLDivElement | null>(null)

  const items: Array<{ id: PlayTool; label: string; icon: ReactNode; testId: string }> = [
    { id: 'pointer', label: '指针', icon: <Pointer size={16} />, testId: 'tool-pointer' },
    { id: 'pen', label: '画笔', icon: <Pen size={16} />, testId: 'tool-pen' },
    { id: 'eraser', label: '橡皮', icon: <Eraser size={16} />, testId: 'tool-eraser' }
  ]

  /**
   * Selecting a tool also opens its panel; selecting it again closes the panel but
   * keeps the tool, so the presenter can dismiss it without losing the pen.
   */
  const pickTool = (id: PlayTool): void => {
    const panel = id === 'pen' ? 'pen' : id === 'eraser' ? 'eraser' : null
    const sameTool = tool === id
    props.onTool(id)
    // First click on a tool selects it and nothing else. Opening the colour panel on that
    // same click put a popover in front of the slide before the presenter had asked for it,
    // and made switching tools feel like two actions instead of one.
    //
    // A second click on the tool that is already selected is a request for its settings, and
    // clicking it a third time closes them.
    if (panel === null || !sameTool) {
      props.onPopover(null)
      return
    }
    props.onPopover(popover === panel ? null : panel)
  }

  /**
   * Collapse or expand the bar from the pull tab.
   *
   * The tab is the only control that is on screen whether the bar is out or away, so its
   * arrow has to mean the next state: up while the bar is hidden, down while it is out.
   */
  /**
   * Where each tool's settings panel should sit, in cluster coordinates.
   *
   * The panels used to be centred on the cluster, so the pen's colours opened under the
   * middle of the bar rather than under the pen. They now open above the button that owns
   * them, clamped to the cluster so an edge button's panel cannot hang off the bar.
   */
  const anchorFor = (kind: 'pen' | 'eraser'): { left: number } | undefined => {
    const cluster = clusterRef.current
    const button = cluster?.querySelector<HTMLElement>('[data-testid="tool-' + kind + '"]')
    if (!cluster || !button) return undefined
    const clusterBox = cluster.getBoundingClientRect()
    const buttonBox = button.getBoundingClientRect()
    // The panel is centred on this anchor and is up to POPOVER_WIDTH wide, so an anchor on
    // an edge button would put half of it off the window. Clamp the anchor itself: the
    // stylesheet centres on it, so clamping here is what actually keeps the panel on screen.
    const half = POPOVER_WIDTH / 2 + POPOVER_MARGIN
    const centreInWindow = buttonBox.left + buttonBox.width / 2
    const clampedInWindow = Math.min(window.innerWidth - half, Math.max(half, centreInWindow))
    return { left: clampedInWindow - clusterBox.left }
  }

  const toggleChrome = (): void => {
    const next = !visible
    if (props.onToggleVisible) {
      props.onToggleVisible(next)
      return
    }
    // No toggle handler: the tab can still put the bar away, which is the direction that
    // needs no state the bar does not own.
    if (!next) props.onCollapse?.()
  }

  return (
    <>
      <div
        className="play-chrome"
        data-visible={visible}
        data-testid="play-toolbar"
        // Inert while hidden: the bar is transparent and out of the pointer's way, and a
        // keyboard or a screen reader must not be able to walk into it either.
        inert={visible ? undefined : true}
      >
        <div className="tool-cluster" style={{ position: 'relative' }} ref={clusterRef}>
        {props.hidePaging ? null : (
          <>
            <button
              type="button"
              className="tool-btn"
              title="上一页"
              aria-label="上一页"
              data-testid="tool-prev"
              onClick={props.onPrev}
            >
              <ChevronLeft size={16} />
            </button>
            <button
              type="button"
              className="tool-btn"
              title="下一页"
              aria-label="下一页"
              data-testid="tool-next"
              onClick={props.onNext}
            >
              <ChevronRight size={16} />
            </button>
            <span className="tool-sep" aria-hidden="true" />
          </>
        )}

        {items.map((item) => (
          <button
            key={item.id}
            type="button"
            className="tool-btn"
            data-active={tool === item.id}
            title={item.label}
            aria-label={item.label}
            aria-pressed={tool === item.id}
            data-testid={item.testId}
            onClick={() => pickTool(item.id)}
          >
            {item.icon}
          </button>
        ))}

        {props.onToggleMagnifier ? (
          <button
            type="button"
            className="tool-btn"
            data-active={props.magnifierOn === true}
            title="放大镜（L）"
            aria-label="放大镜"
            aria-pressed={props.magnifierOn === true}
            data-testid="tool-magnifier"
            onClick={props.onToggleMagnifier}
          >
            <Magnifier size={16} />
          </button>
        ) : null}

        <span className="tool-sep" aria-hidden="true" />

        <button
          type="button"
          className="tool-btn"
          title="撤销（Ctrl+Z）"
          aria-label="撤销"
          data-testid="tool-undo"
          disabled={!canUndo}
          onClick={props.onUndo}
        >
          <Undo size={16} />
        </button>
        <button
          type="button"
          className="tool-btn"
          title="清空（可撤销）"
          aria-label="清空"
          data-testid="tool-clear"
          onClick={props.onClear}
        >
          <Trash size={16} />
        </button>

        <span className="tool-sep" aria-hidden="true" />

        <button
          type="button"
          className="tool-btn"
          data-active={boardOpen}
          title="白板（D）"
          aria-label="白板"
          aria-pressed={boardOpen}
          data-testid="tool-board"
          onClick={props.onToggleBoard}
        >
          <Board size={16} />
        </button>

        {props.hidePageCapsule || props.pageCount === undefined ? null : (
          <>
            <span className="tool-sep" aria-hidden="true" />
            <PageCapsule
              pageIndex={props.pageIndex ?? 0}
              pageCount={props.pageCount}
              step={props.step ?? 0}
              totalSteps={props.totalSteps ?? 0}
              onJumpToPage={(page) => props.onJumpToPage?.(page)}
            />
          </>
        )}

        <PenPopover
          open={popover === 'pen'}
          color={penColor}
          width={penWidth}
          anchor={anchorFor('pen')}
          onColor={props.onColor}
          onWidth={props.onWidth}
          onClose={() => props.onPopover(null)}
        />
        <EraserPopover
          open={popover === 'eraser'}
          size={eraserSize}
          anchor={anchorFor('eraser')}
          onSize={props.onEraserSize}
          onClose={() => props.onPopover(null)}
        />

        {/* Leaving the show belongs to the bar. As its own red circle beside the bar it
            read as a second surface the bar did not own, and it was the one thing on
            screen that turned red. */}
        <span className="tool-sep" aria-hidden="true" />
        {/* Puts the bar away from inside the bar. The pull tab on the window edge used to
            be the only way, and it was on screen even when the bar was, so the control the
            presenter wanted was a small target at the bottom of the slide rather than a
            button next to the others. */}
        <button
          type="button"
          className="tool-btn tool-collapse"
          title="收起底栏"
          aria-label="收起底栏"
          data-testid="tool-collapse"
          onClick={toggleChrome}
        >
          <ChevronDown size={16} />
        </button>
        <button
          type="button"
          className="tool-btn tool-end"
          title="结束放映"
          aria-label="结束放映"
          data-testid="tool-end"
          onClick={props.onEnd}
        >
          <EndShow size={16} />
        </button>
      </div>
      </div>

      {/* The way back to a bar that is away.
          It appears only while the bar is hidden: with the bar on screen it was a second
          control at the bottom edge that duplicated the bar's own collapse button, and it
          sat on the slide for no reason. A touch screen has no edge to hover, so the tab
          still has to exist — just only when it is the only way back. */}
      {visible ? null : (
        <button
          type="button"
          className="chrome-grab"
          data-testid="chrome-grab"
          title="展开底栏"
          aria-label="展开底栏"
          aria-expanded={false}
          onClick={toggleChrome}
        >
          <ChevronUp size={14} />
        </button>
      )}
    </>
  )
}
