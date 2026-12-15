import type { InkStroke } from '@shared/types'
import type { ElementTransform } from './element-transform'
import { DEFAULT_DECORATION_VISIBILITY, type DecorationVisibility, type TabItem } from './tabs'

/** The tab's decoration switches, with every switch on when the tab predates the field. */
export function decorationVisibility(
  tab: Pick<TabItem, 'decorations'> | null | undefined
): DecorationVisibility {
  return { ...DEFAULT_DECORATION_VISIBILITY, ...(tab?.decorations ?? {}) }
}

/** The ink the tab should currently show: hidden ink is not rendered or exported. */
export function visibleStrokes(
  tab: Pick<TabItem, 'ink' | 'decorations'> | null | undefined,
  pageIndex: number
): InkStroke[] {
  if (!tab || !decorationVisibility(tab).ink) return []
  return tab.ink.find((page) => page.pageIndex === pageIndex)?.strokes ?? []
}

/**
 * The transform a shape should show for this tab.
 *
 * Hiding move or scale is a view filter, not a deletion: the saved and in-memory transform
 * stays intact so re-enabling the switch restores it exactly.
 */
export function visibleTransform(
  tab: Pick<TabItem, 'decorations'> | null | undefined,
  transform: ElementTransform
): ElementTransform {
  const visibility = decorationVisibility(tab)
  return {
    x: visibility.move ? transform.x : 0,
    y: visibility.move ? transform.y : 0,
    scaleX: visibility.scale ? transform.scaleX : 1,
    scaleY: visibility.scale ? transform.scaleY : 1,
    rotationDeg: visibility.scale ? transform.rotationDeg : 0
  }
}

export function visibleTransforms(
  tab: Pick<TabItem, 'decorations'> | null | undefined,
  transforms: Record<string, ElementTransform>
): Record<string, ElementTransform> {
  const out: Record<string, ElementTransform> = {}
  for (const [nodeId, transform] of Object.entries(transforms)) {
    out[nodeId] = visibleTransform(tab, transform)
  }
  return out
}
