import { useEffect, useRef, useState } from 'react'
import type { HyperlinkAction, SlideModel, SlideTransition } from '../lib/pptx/types'
import type { ElementTransform } from '../lib/element-transform'
import { PptxSlideView } from './PptxSlideView'
import type { ReactPptxSlideTiming } from '../lib/pptx/deck'
import type { HighlightScanner } from '../lib/pptx/highlight-scan'
import type { ParsedPresentation } from '@extend-ai/react-pptx'

interface PptxTransitionProps {
  slide: SlideModel
  step: number
  transition: SlideTransition | undefined
  /** Set to false by the settings toggle, which makes every change a hard cut. */
  enabled: boolean
  /** Key that changes when the slide changes, used to detect navigation. */
  slideKey: string
  /** How many steps of each trigger track have run. */
  triggerProgress?: Record<string, number>
  /** Called when the audience clicks a trigger button. */
  onTrigger?: (triggerId: string) => void
  /** True when an ink tool is active, so triggers must not swallow clicks. */
  inkActive?: boolean
  /** Which renderer draws the slides. Both layers use the same one. */
  engine?: 'native' | 'react-pptx'
  /** The parsed presentation, required by the react-pptx engine. */
  presentation?: ParsedPresentation
  /** Per-slide animation metadata from the library's raw OOXML. */
  timing?: ReactPptxSlideTiming[]
  /** Reads run-level highlights, which the library does not parse. */
  highlights?: HighlightScanner
  /** Navigate to a slide by index, for a shape carrying a hyperlink. */
  onNavigateSlide?: (index: number) => void
  /** Follow a hyperlink's built-in action: next, previous, first, last. */
  onNavigateAction?: (action: HyperlinkAction) => void
  /** Open an external address. */
  onOpenUrl?: (url: string) => void
  /** Dragged element positions for this page, in slide pixels. */
  elementOffsets?: Record<string, { x: number; y: number }>
  /** True while the presenter may drag elements. */
  moveEnabled?: boolean
  /** Called once per finished drag. */
  onMoveCommit?: (nodeId: string, from: { x: number; y: number }, to: { x: number; y: number }) => void
  /** Where the presenter has moved, resized or turned each shape on this page. */
  elementTransforms?: Record<string, ElementTransform>
  /** True when the shape grips are allowed. */
  allowElementTransform?: boolean
  /** How a touch drag moves an element: see PptxSlideView. */
  touchMoveMode?: 'two-finger' | 'single-finger'
  /** Called once when a single finger tries to drag in two-finger mode. */
  onTouchMoveBlocked?: () => void
  /** Called once per finished move, resize or rotation. */
  onTransformCommit?: (
    nodeId: string,
    before: ElementTransform | null,
    after: ElementTransform | null
  ) => void
  /** Which tab and page this layer belongs to; a gesture cannot outlive it. */
  sessionKey?: string
}

/** CSS animation names for a transition, per role. */
function animationFor(transition: SlideTransition, role: 'in' | 'out'): string {
  const dir = transition.direction ?? 'left'
  switch (transition.type) {
    case 'fade':
      return role === 'in' ? 'pptx-tr-fade-in' : 'pptx-tr-fade-out'
    case 'push':
    case 'cover':
    case 'pull':
      return role === 'in' ? 'pptx-tr-push-' + dir + '-in' : 'pptx-tr-push-' + dir + '-out'
    case 'wipe':
      return role === 'in' ? 'pptx-tr-wipe-' + dir + '-in' : 'none'
    case 'zoom':
      return role === 'in' ? 'pptx-tr-zoom-in' : 'pptx-tr-fade-out'
    case 'split':
      return role === 'in' ? 'pptx-tr-split-in' : 'none'
    default:
      return 'none'
  }
}

/**
 * Wraps the slide in a transition when the presenter navigates.
 *
 * The outgoing slide is kept on screen for the duration so the audience sees a
 * movement rather than a flash. Rapid navigation is handled by keying the effect on
 * the slide index: a new navigation cancels the pending cleanup of the previous
 * one, so two quick presses never leave a stale layer behind.
 */
export function PptxTransition({
  slide,
  step,
  transition,
  enabled,
  slideKey,
  triggerProgress,
  onTrigger,
  inkActive,
  presentation,
  timing,
  highlights,
  onNavigateSlide,
  onNavigateAction,
  onOpenUrl,
  elementOffsets,
  moveEnabled,
  onMoveCommit,
  elementTransforms,
  allowElementTransform = false,
  touchMoveMode = 'single-finger',
  onTouchMoveBlocked,
  onTransformCommit,
  sessionKey
}: PptxTransitionProps) {
  const [outgoing, setOutgoing] = useState<SlideModel | null>(null)
  const [animKey, setAnimKey] = useState(0)
  const previousRef = useRef<SlideModel | null>(null)
  const timerRef = useRef<number | null>(null)

  useEffect(() => {
    const previous = previousRef.current
    previousRef.current = slide

    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current)
      timerRef.current = null
    }
    setOutgoing(null)

    // No transition on first paint, when disabled, or when the slide did not change.
    if (!previous || !enabled || !transition || previous.index === slide.index) return

    setOutgoing(previous)
    setAnimKey((n) => n + 1)
    timerRef.current = window.setTimeout(() => {
      setOutgoing(null)
      timerRef.current = null
    }, transition.duration + 40)
  }, [slideKey, slide, transition, enabled])

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current)
    }
  }, [])

  const duration = transition && enabled ? transition.duration : 0

  return (
    <div className="pptx-stage" style={{ position: 'relative' }}>
      {outgoing && transition ? (
        <div
          key={'out-' + animKey}
          className="transition-layer transition-out"
          data-testid="transition-out"
          style={{
            animationName: animationFor(transition, 'out'),
            animationDuration: duration + 'ms',
            animationFillMode: 'forwards',
            animationTimingFunction: 'ease-out'
          }}
        >
          <PptxSlideView
            slide={outgoing}
            step={outgoing.steps.length}
            fit
            presentation={presentation}
            timing={timing}
            highlights={highlights}
            onNavigateSlide={onNavigateSlide}
            // The leaving page keeps the transforms the presenter gave it — snapping the
            // shapes back to their authored places during the transition is a visible
            // jump on the page that is on its way out. It is a frozen copy, though: no
            // grips and no drag, because it is about to disappear.
            elementTransforms={elementTransforms}
            allowElementTransform={false}
            moveEnabled={false}
          />
        </div>
      ) : null}

      {/*
        The incoming layer keeps its sizing class even when no transition is running.

        It used to be className={outgoing ? 'transition-layer transition-in' : undefined},
        so in the resting state the div had no size of its own and was simply stretched by
        the fixed 1280x720 slide inside it. PptxSlideView then measured a box as large as
        the slide and computed a scale of 1, so a full-screen slide at anything other than
        exactly 1280x720 overflowed and was clipped on all four sides.

        Only the animation is conditional now. The layer itself is always the full stage.
      */}
      <div
        key={'in-' + animKey}
        className="transition-layer"
        data-testid="transition-in"
        style={
          outgoing && transition
            ? {
                animationName: animationFor(transition, 'in'),
                animationDuration: duration + 'ms',
                animationFillMode: 'forwards',
                animationTimingFunction: 'ease-out'
              }
            : undefined
        }
      >
        <PptxSlideView
          slide={slide}
          step={step}
          fit
          triggerProgress={triggerProgress}
          onTrigger={onTrigger}
          inkActive={inkActive}
          presentation={presentation}
          timing={timing}
          highlights={highlights}
          onNavigateSlide={onNavigateSlide}
          onNavigateAction={onNavigateAction}
          // Only the incoming layer is draggable: the outgoing one is a frozen copy.
          elementOffsets={elementOffsets}
          moveEnabled={moveEnabled}
          onMoveCommit={onMoveCommit}
          onOpenUrl={onOpenUrl}
          elementTransforms={elementTransforms}
          allowElementTransform={allowElementTransform}
          touchMoveMode={touchMoveMode}
          onTouchMoveBlocked={onTouchMoveBlocked}
          onTransformCommit={onTransformCommit}
          sessionKey={sessionKey}
        />
      </div>
    </div>
  )
}
