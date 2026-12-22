/** Global lock while a native file/save dialog is open. */
let active = 0
const listeners = new Set<() => void>()

function emit(): void {
  for (const listener of listeners) listener()
}

export function dialogIsOpen(): boolean {
  return active > 0
}

export function subscribeDialogLock(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Run a native dialog call and block the rest of the UI until it settles. */
export function withDialogLock<T>(task: () => Promise<T>): Promise<T> {
  active += 1
  emit()
  return task().finally(() => {
    active = Math.max(0, active - 1)
    emit()
  })
}
