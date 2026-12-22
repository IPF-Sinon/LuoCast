import type { AppSettings } from '@shared/types'
import { platform } from '../platform/api'

/**
 * Settings that have been edited but not written to disk.
 *
 * The settings page is a tab, and a tab can be switched away from. A draft kept in the
 * component would disappear on that switch, so it lives here for the life of the process.
 * Nothing is written until the page's own save button is pressed.
 */
let base: AppSettings | null = null
let draft: AppSettings | null = null
let dirty = false
let saving = false
/** Only fields edited in the draft are sent, so an external recent-file/WPS update is not
 * overwritten by an unrelated save. */
const dirtyKeys = new Set<string>()
const listeners = new Set<() => void>()

function emit(): void {
  for (const listener of listeners) listener()
}

/** Merge one patch into a settings value, keeping nested objects that were not touched. */
export function mergeSettings(current: AppSettings, patch: Partial<AppSettings>): AppSettings {
  return {
    ...current,
    ...patch,
    home: patch.home ? { ...current.home, ...patch.home } : current.home,
    bindings: patch.bindings ? { ...current.bindings, ...patch.bindings } : current.bindings,
    fixedWindowSize: patch.fixedWindowSize
      ? { ...current.fixedWindowSize, ...patch.fixedWindowSize }
      : current.fixedWindowSize,
    toolbarAutoHide: patch.toolbarAutoHide
      ? { ...current.toolbarAutoHide, ...patch.toolbarAutoHide }
      : current.toolbarAutoHide,
    sideNavAutoHide: patch.sideNavAutoHide
      ? { ...current.sideNavAutoHide, ...patch.sideNavAutoHide }
      : current.sideNavAutoHide
  }
}

export function loadSettingsDraft(saved: AppSettings): AppSettings {
  base = saved
  if (!draft || !dirty) {
    draft = saved
  } else {
    // Keep unsaved fields, but refresh every field this draft has not touched from a
    // later external write (recent files, WPS path, autostart) instead of showing stale data.
    const merged = { ...draft } as unknown as Record<string, unknown>
    for (const key of Object.keys(saved)) {
      if (!dirtyKeys.has(key)) {
        merged[key] = (saved as unknown as Record<string, unknown>)[key]
      }
    }
    draft = merged as unknown as AppSettings
  }
  emit()
  return draft
}

export function currentSettingsDraft(): AppSettings | null {
  return draft
}

export function updateSettingsDraft(patch: Partial<AppSettings>): AppSettings | null {
  if (!draft) return null
  draft = mergeSettings(draft, patch)
  for (const key of Object.keys(patch)) dirtyKeys.add(key)
  dirty = true
  emit()
  return draft
}

/** Throw the unsaved edits away and return to the last written settings. */
export function discardSettingsDraft(): AppSettings | null {
  draft = base
  dirty = false
  dirtyKeys.clear()
  emit()
  return draft
}

export function settingsDraftIsDirty(): boolean {
  return dirty
}

export function subscribeSettingsDraft(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Write the draft once. A failed write keeps the draft and its dirty flag. */
export async function saveSettingsDraft(): Promise<AppSettings> {
  if (!draft) throw new Error('设置尚未加载')
  if (saving) throw new Error('正在保存设置')
  saving = true
  emit()
  try {
    const patch: Record<string, unknown> = {}
    for (const key of dirtyKeys) {
      patch[key] = (draft as unknown as Record<string, unknown>)[key]
    }
    const saved = await platform().setSettings(
      (dirtyKeys.size > 0 ? patch : draft) as Partial<AppSettings>
    )
    base = saved
    draft = saved
    dirty = false
    dirtyKeys.clear()
    return saved
  } finally {
    saving = false
    emit()
  }
}

export function settingsDraftIsSaving(): boolean {
  return saving
}

/** Test seam: forget the module state between tests. */
export function resetSettingsDraftForTest(): void {
  base = null
  draft = null
  dirty = false
  dirtyKeys.clear()
  saving = false
  listeners.clear()
}
