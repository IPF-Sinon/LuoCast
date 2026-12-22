import { describe, expect, it } from 'vitest'
import { dialogIsOpen, subscribeDialogLock, withDialogLock } from '../../src/renderer/src/lib/dialog-lock'

describe('native dialog lock', () => {
  it('stays locked until every dialog promise settles, including rejection', async () => {
    let notifications = 0
    const off = subscribeDialogLock(() => { notifications += 1 })
    let release!: () => void
    const first = withDialogLock(() => new Promise<void>((resolve) => { release = resolve }))
    expect(dialogIsOpen()).toBe(true)
    const second = withDialogLock(() => Promise.reject(new Error('cancel')))
    await expect(second).rejects.toThrow('cancel')
    expect(dialogIsOpen()).toBe(true)
    release()
    await first
    expect(dialogIsOpen()).toBe(false)
    expect(notifications).toBeGreaterThanOrEqual(3)
    off()
  })
})
