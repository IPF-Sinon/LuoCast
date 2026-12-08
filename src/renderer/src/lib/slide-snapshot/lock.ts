/**
 * Freezing one frame before it is drawn.
 *
 * A snapshot is only worth sharing if it shows what the presenter was looking at.
 * Rendering is asynchronous — images have to be fetched and inlined — and a deck can
 * turn a page while that is happening. Reading the page number, the step, the dragged
 * element positions and the strokes *once*, up front, is what makes the result a
 * photograph of that moment rather than a blend of two.
 *
 * Everything here is plain data with no DOM in it, so it can be tested without a
 * browser.
 */

import type { InkStroke } from '@shared/types'

/** The seven facts that decide what a snapshot shows. */
export interface SnapshotState {
  /** Tab title, as the tab bar shows it. */
  tab: string
  /** Deck file name, without a directory. */
  deck: string
  /** Zero-based page index, matching the renderer's `pageIndex`. */
  page: number
  /** Total pages, for the caption. */
  pageCount: number
  /** Click step within the page. 0 is the page as authored. */
  step: number
  /** How far each trigger track has run. */
  triggerProgress: Readonly<Record<string, number>>
  /** Element positions the presenter dragged, in slide pixels, keyed by node id. */
  transform: Readonly<Record<string, { x: number; y: number }>>
  /** Ink on the page being captured. */
  strokes: readonly InkStroke[]
}

/**
 * A snapshot state that cannot be changed under the renderer's feet.
 *
 * Deep-frozen because a shallow freeze on the strokes array would still let the
 * stroke objects be mutated by a later undo, which would silently redraw history.
 */
export type LockedSnapshotState = Readonly<{
  tab: string
  deck: string
  page: number
  pageCount: number
  step: number
  triggerProgress: Readonly<Record<string, number>>
  transform: Readonly<Record<string, { x: number; y: number }>>
  strokes: readonly Readonly<InkStroke>[]
}>

/** Copy a value through JSON, which is all these shapes need. */
function copy<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function deepFreeze<T>(value: T): T {
  if (Array.isArray(value)) {
    for (const entry of value) deepFreeze(entry)
  } else if (value && typeof value === 'object') {
    for (const entry of Object.values(value as Record<string, unknown>)) deepFreeze(entry)
  }
  return Object.freeze(value)
}

/** Take the copy a capture renders from. */
export function lockSnapshotState(state: SnapshotState): LockedSnapshotState {
  return deepFreeze(copy(state)) as LockedSnapshotState
}

/**
 * Which of the locked facts have changed since the lock was taken.
 *
 * Names rather than a boolean because the message the presenter sees has to be
 * actionable: "翻页了" tells them to share again, "出错了" does not.
 */
export function snapshotStateDrift(
  locked: LockedSnapshotState,
  current: SnapshotState
): string[] {
  const drift: string[] = []
  if (locked.tab !== current.tab) drift.push('标签页')
  if (locked.deck !== current.deck) drift.push('文件')
  if (locked.page !== current.page) drift.push('页码')
  if (locked.step !== current.step) drift.push('动画步')
  if (stable(locked.triggerProgress) !== stable(current.triggerProgress)) drift.push('触发器')
  if (stable(locked.transform) !== stable(current.transform)) drift.push('元素位置')
  if (stable(locked.strokes) !== stable(current.strokes)) drift.push('墨迹')
  return drift
}

/** Order-insensitive-enough key order for comparing two small records. */
function stable(value: unknown): string {
  if (!value || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return '[' + value.map(stable).join(',') + ']'
  const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0
  )
  return '{' + entries.map(([key, entry]) => JSON.stringify(key) + ':' + stable(entry)).join(',') + '}'
}

/** What the saved HTML puts under the picture. */
export function snapshotCaption(state: SnapshotState | LockedSnapshotState): string {
  const name = state.deck || state.tab || '演示文稿'
  const page = Math.max(1, Math.floor(state.page) + 1)
  const total = Math.max(page, Math.floor(state.pageCount))
  return `${name} · 第 ${page} 页 / 共 ${total} 页`
}

/**
 * The name the save dialog starts with.
 *
 * Only a suggestion: the Rust side sanitises it again and forces the extension, because
 * this string travels through IPC and comes back as a file name.
 */
export function snapshotFileStem(state: SnapshotState | LockedSnapshotState): string {
  const name = state.deck || state.tab || '洛映快照'
  const page = Math.max(1, Math.floor(state.page) + 1)
  return `${name} 第${page}页`
}
