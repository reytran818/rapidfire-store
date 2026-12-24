import { createMedusaContainer, Modules } from "@medusajs/framework/utils"
import { ROLE_LOCK_KEY, staffAccountLockHeld, withStaffAccountLock } from "../owners"

function fixture() {
  let queue = Promise.resolve()
  const execute = jest.fn((_key: string, action: () => Promise<unknown>) => {
    const outcome = queue.then(action)
    queue = outcome.then(() => undefined, () => undefined)
    return outcome
  })
  const scope = createMedusaContainer()
  scope.register({ [Modules.LOCKING]: { resolve: () => ({ execute }) } })
  return { scope, execute }
}

it("recognizes an awaited nested container without acquiring the same shared lock twice", async () => {
  const f = fixture()
  const child = createMedusaContainer({}, f.scope)
  await withStaffAccountLock(f.scope, async () => {
    expect(staffAccountLockHeld(child)).toBe(true)
    await withStaffAccountLock(child, async () => {
      expect(staffAccountLockHeld(f.scope)).toBe(true)
    })
  })
  expect(f.execute).toHaveBeenCalledTimes(1)
  expect(f.execute).toHaveBeenCalledWith(ROLE_LOCK_KEY, expect.any(Function), { timeout: 10 })
  expect(staffAccountLockHeld(f.scope)).toBe(false)
})

it("never treats a different application's registration as the held lock", async () => {
  const first = fixture()
  const second = fixture()
  await withStaffAccountLock(first.scope, async () => {
    expect(staffAccountLockHeld(second.scope)).toBe(false)
    await withStaffAccountLock(second.scope, async () => {
      expect(staffAccountLockHeld(second.scope)).toBe(true)
    })
    expect(staffAccountLockHeld(first.scope)).toBe(true)
  })
  expect(first.execute).toHaveBeenCalledTimes(1)
  expect(second.execute).toHaveBeenCalledTimes(1)
})

it.each([false, true])("expires an inherited marker before a detached task resumes after failure=%s", async (fail) => {
  const f = fixture()
  let resume!: () => void
  const paused = new Promise<void>((resolve) => { resume = resolve })
  let detached!: Promise<void>
  const outcome = withStaffAccountLock(f.scope, async () => {
    detached = (async () => {
      await paused
      expect(staffAccountLockHeld(f.scope)).toBe(false)
      await withStaffAccountLock(f.scope, async () => undefined)
    })()
    if (fail) throw new Error("test failure")
  })
  await Promise.allSettled([outcome])
  resume()
  await detached
  expect(f.execute).toHaveBeenCalledTimes(2)
})

it("invalidates inherited lock ownership immediately when a Redis lease is lost", async () => {
  const controller = new AbortController()
  const scope = createMedusaContainer()
  const execute = jest.fn((_key: string, action: (signal: AbortSignal) => Promise<unknown>) => action(controller.signal))
  scope.register({ [Modules.LOCKING]: { resolve: () => ({ execute }) } })
  await withStaffAccountLock(scope, async () => {
    expect(staffAccountLockHeld(scope)).toBe(true)
    controller.abort(new Error("lease lost"))
    expect(staffAccountLockHeld(scope)).toBe(false)
  })
})
