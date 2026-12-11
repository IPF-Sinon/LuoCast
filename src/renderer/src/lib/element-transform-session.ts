/**
 * The transforms a show has applied to its elements, kept for the life of one tab.
 *
 * This is a session, not a document: the file on disk is never written, and closing the
 * tab ends everything in here. It is deliberately NOT a field on TabItem — a tab is
 * serialisable state that the store shuffles around and the close path inspects, while a
 * gesture is view state that exists only while someone is presenting. Keeping them apart
 * also means saving ink never has to walk transforms, and a tab restored from disk cannot
 * come back mis-transformed by a half-finished drag.
 *
 * The store is idempotent by construction: writing the transform a shape already has is
 * a no-op, so replaying a session — after a repaint, a page flip, a window resize — can
 * never accumulate a drift.
 */

import {
  isIdentityTransform,
  sameTransform,
  transformOf,
  type ElementTransform
} from './element-transform'

export interface TransformWrite {
  nodeId: string
  /** Null removes the transform and returns the shape to where the deck put it. */
  transform: ElementTransform | null
}

export class ElementTransformSession {
  /** tabId + page -> nodeId -> transform. */
  private pages = new Map<string, Map<string, ElementTransform>>()
  /** Per page read cache, so a React dependency on the map is stable between writes. */
  private cache = new Map<string, Record<string, ElementTransform>>()
  private listeners = new Set<() => void>()
  private version = 0

  /** The key one page of one tab lives under. */
  static pageKey(tabId: string, page: number): string {
    return tabId + ':' + page
  }

  private pageOf(tabId: string, page: number): Map<string, ElementTransform> | undefined {
    return this.pages.get(ElementTransformSession.pageKey(tabId, page))
  }

  private touch(key: string): void {
    this.cache.delete(key)
    this.version += 1
    for (const listener of this.listeners) listener()
  }

  /** The transforms on one page, as a frozen map. Identity transforms are not stored. */
  read(tabId: string, page: number): Record<string, ElementTransform> {
    const key = ElementTransformSession.pageKey(tabId, page)
    const cached = this.cache.get(key)
    if (cached) return cached
    const stored = this.pages.get(key)
    const snapshot: Record<string, ElementTransform> = {}
    if (stored) {
      for (const [nodeId, transform] of stored) snapshot[nodeId] = Object.freeze({ ...transform })
    }
    const frozen = Object.freeze(snapshot)
    this.cache.set(key, frozen)
    return frozen
  }

  /** A copy the caller may hand to an undo entry; never the live store. */
  snapshot(tabId: string, page: number): Record<string, ElementTransform> {
    const out: Record<string, ElementTransform> = {}
    const stored = this.pageOf(tabId, page)
    if (!stored) return out
    for (const [nodeId, transform] of stored) out[nodeId] = { ...transform }
    return out
  }

  /** The transform of one shape, or the identity when it has none. */
  get(tabId: string, page: number, nodeId: string): ElementTransform {
    const stored = this.pageOf(tabId, page)?.get(nodeId)
    return stored ? transformOf(stored) : transformOf(null)
  }

  /**
   * Store one shape's transform. Returns true only when something actually changed.
   *
   * A transform that draws the shape exactly as authored is the same as no transform, so
   * it deletes the entry instead of keeping a row of zeroes that undo would have to
   * treat as a real step.
   */
  write(tabId: string, page: number, nodeId: string, transform: ElementTransform | null): boolean {
    return this.writeMany(tabId, page, [{ nodeId, transform }])
  }

  /** Store several shapes at once — a batch restore is one step, so it is one write. */
  writeMany(tabId: string, page: number, writes: TransformWrite[]): boolean {
    const key = ElementTransformSession.pageKey(tabId, page)
    let changed = false
    let store = this.pages.get(key)
    for (const { nodeId, transform } of writes) {
      if (!nodeId) continue
      const current = store?.get(nodeId) ?? null
      const next = transform && !isIdentityTransform(transform) ? transformOf(transform) : null
      if (current && next ? sameTransform(current, next) : !current && !next) continue
      if (!store) {
        store = new Map()
        this.pages.set(key, store)
      }
      if (next) store.set(nodeId, next)
      else store.delete(nodeId)
      changed = true
    }
    if (changed) {
      if (store && store.size === 0) this.pages.delete(key)
      this.touch(key)
    }
    return changed
  }

  /**
   * The pages of one tab that hold any transform.
   *
   * Used when saving what a show kept: writing only the pages that were actually changed
   * keeps a long deck from gaining a row per page. A page whose transforms were all undone
   * is gone from the map, so it is not listed.
   */
  pagesFor(tabId: string): number[] {
    const prefix = tabId + ':'
    const out: number[] = []
    for (const key of this.pages.keys()) {
      if (!key.startsWith(prefix)) continue
      const page = Number(key.slice(prefix.length))
      if (Number.isFinite(page)) out.push(page)
    }
    return out.sort((a, b) => a - b)
  }

  /** Replace one page's transforms wholesale, e.g. when the show starts from a file. */
  hydrate(tabId: string, page: number, transforms: Record<string, ElementTransform> | null): void {
    const key = ElementTransformSession.pageKey(tabId, page)
    if (!transforms || Object.keys(transforms).length === 0) {
      if (this.pages.delete(key)) this.touch(key)
      return
    }
    const store = new Map<string, ElementTransform>()
    for (const [nodeId, transform] of Object.entries(transforms)) {
      if (!nodeId || isIdentityTransform(transform)) continue
      store.set(nodeId, transformOf(transform))
    }
    // A saved page that turned out to hold only identity transforms is the same as no page:
    // keeping an empty row would make it show up in the list of kept pages.
    if (store.size === 0) {
      if (this.pages.delete(key)) this.touch(key)
      return
    }
    this.pages.set(key, store)
    this.touch(key)
  }

  /** Forget one page — used when a page's transforms are restored wholesale. */
  clearPage(tabId: string, page: number): boolean {
    const key = ElementTransformSession.pageKey(tabId, page)
    const removed = this.pages.delete(key)
    if (removed) this.touch(key)
    return removed
  }

  /** Forget a whole tab. Called when the tab closes, so a new deck cannot inherit state. */
  clearTab(tabId: string): boolean {
    let changed = false
    for (const key of Array.from(this.pages.keys())) {
      if (key.startsWith(tabId + ':')) {
        this.pages.delete(key)
        this.cache.delete(key)
        changed = true
      }
    }
    if (changed) {
      this.version += 1
      for (const listener of this.listeners) listener()
    }
    return changed
  }

  /**
   * Replay one page's transforms, in a stable order.
   *
   * Idempotent by definition: it reads the store and hands each value to `apply`, which
   * writes it from the authored baseline. Calling it twice produces the same page.
   */
  replay(tabId: string, page: number, apply: (nodeId: string, transform: ElementTransform) => void): number {
    const stored = this.snapshot(tabId, page)
    const ids = Object.keys(stored).sort()
    for (const nodeId of ids) apply(nodeId, stored[nodeId])
    return ids.length
  }

  /** Monotonic change counter. A React view re-reads on change; it is never a value. */
  getVersion(): number {
    return this.version
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }
}
