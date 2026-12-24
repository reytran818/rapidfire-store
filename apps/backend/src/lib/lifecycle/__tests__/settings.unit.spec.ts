import { RedisLockingProvider } from "@medusajs/locking-redis/dist/services/redis-lock"
import EmailLifecycleModuleService from "../../../modules/email-lifecycle/service"
import { MedusaError } from "@medusajs/framework/utils"
import { runExclusive } from "../lock"
import { DEFAULT_LIFECYCLE_SETTINGS, publicSettings, validateSettingsPatch } from "../settings"

const current = { abandoned_first_delay_hours: 24, abandoned_second_delay_hours: 72 }

describe("lifecycle settings", () => {
  it("defaults: abandoned-cart reminders OFF, welcome on without a coupon", () => {
    expect(DEFAULT_LIFECYCLE_SETTINGS.abandoned_enabled).toBe(false)
    // Default audience: confirmed marketing subscribers only (widening needs counsel, owner decision E2).
    expect(DEFAULT_LIFECYCLE_SETTINGS.abandoned_require_opt_in).toBe(true)
    expect(DEFAULT_LIFECYCLE_SETTINGS.welcome_coupon_code).toBeNull()
    expect(DEFAULT_LIFECYCLE_SETTINGS.abandoned_first_delay_hours).toBe(24)
    expect(DEFAULT_LIFECYCLE_SETTINGS.abandoned_second_delay_hours).toBe(72)
  })

  it("email campaigns are OFF by default and only a real boolean switches them", () => {
    expect(DEFAULT_LIFECYCLE_SETTINGS.campaigns_enabled).toBe(false)
    expect(validateSettingsPatch({ campaigns_enabled: true }, current)).toEqual({ ok: true, patch: { campaigns_enabled: true } })
    expect(validateSettingsPatch({ campaigns_enabled: "true" }, current).ok).toBe(false)
    expect(validateSettingsPatch({ campaigns_enabled: 1 }, current).ok).toBe(false)
    const row = { ...DEFAULT_LIFECYCLE_SETTINGS, key: "default" } as never
    expect(publicSettings(row)).toMatchObject({ campaigns_enabled: false })
  })

  it("accepts a valid patch and ignores unknown keys", () => {
    const out = validateSettingsPatch({ abandoned_enabled: true, abandoned_first_delay_hours: 12, evil: 1, recovery_reconcile_failed: false, recovery_checked_at: "2099-01-01", recovery_scan_cursor: "abc_injected", recovery_scan_upper_id: "abc_injected" }, current)
    expect(out).toEqual({ ok: true, patch: { abandoned_enabled: true, abandoned_first_delay_hours: 12 } })
  })

  it("refuses wrong types and out-of-range values instead of clamping", () => {
    expect(validateSettingsPatch({ abandoned_enabled: "yes" }, current).ok).toBe(false)
    expect(validateSettingsPatch({ abandoned_first_delay_hours: 1 }, current).ok).toBe(false)
    expect(validateSettingsPatch({ abandoned_first_delay_hours: 24.5 }, current).ok).toBe(false)
    expect(validateSettingsPatch({ abandoned_second_delay_hours: 9999 }, current).ok).toBe(false)
    expect(validateSettingsPatch({ cashapp_reminder_hours_before: 1 }, current).ok).toBe(false)
  })

  it("keeps the second reminder at least 12 h after the first", () => {
    expect(validateSettingsPatch({ abandoned_second_delay_hours: 36 }, current).ok).toBe(true)
    expect(validateSettingsPatch({ abandoned_second_delay_hours: 35 }, current).ok).toBe(false)
    expect(validateSettingsPatch({ abandoned_first_delay_hours: 72 }, current).ok).toBe(false)
  })

  it("validates the welcome coupon code shape and lets it be cleared", () => {
    expect(validateSettingsPatch({ welcome_coupon_code: "WELCOME10" }, current)).toEqual({
      ok: true,
      patch: { welcome_coupon_code: "WELCOME10" },
    })
    expect(validateSettingsPatch({ welcome_coupon_code: "" }, current)).toEqual({ ok: true, patch: { welcome_coupon_code: null } })
    expect(validateSettingsPatch({ welcome_coupon_code: "no spaces" }, current).ok).toBe(false)
    expect(validateSettingsPatch({ welcome_coupon_code: "<script>" }, current).ok).toBe(false)
  })
})

describe("publicSettings", () => {
  it("returns only the settings, without row bookkeeping", () => {
    const row = { ...DEFAULT_LIFECYCLE_SETTINGS, key: "default", recovery_reconcile_failed: true, recovery_checked_at: "2026-10-01", recovery_scan_cursor: "abc_internal", recovery_scan_upper_id: "abc_internal", created_at: "x", updated_at: "y", deleted_at: null } as never
    const out = publicSettings(row) as Record<string, unknown>
    expect(Object.keys(out)).not.toEqual(expect.arrayContaining(["key", "recovery_reconcile_failed", "recovery_checked_at", "recovery_scan_cursor", "recovery_scan_upper_id", "created_at", "updated_at", "deleted_at"]))
    expect(out.abandoned_enabled).toBe(false)
    expect(Object.keys(out).sort()).toEqual(Object.keys(DEFAULT_LIFECYCLE_SETTINGS).sort())
  })
})


describe("runExclusive", () => {
  const container = (locking: unknown) => ({ resolve: (k: string) => { if (k !== "locking") throw new Error("nope"); return locking } })

  it("runs the job inside the lock and re-throws the job's own error", async () => {
    const execute = jest.fn(async (_k: string, fn: () => Promise<void>) => fn())
    expect(await runExclusive(container({ execute }), "k", async () => undefined)).toBe(true)
    expect(execute).toHaveBeenCalledWith("k", expect.any(Function), { timeout: 1 })
    await expect(runExclusive(container({ execute }), "k", async () => { throw new Error("boom") })).rejects.toThrow("boom")
  })

  it("passes an explicit renewable lease and forwards ownership loss to the job", async () => {
    const controller = new AbortController()
    const execute = jest.fn(async (_key, job) => job(controller.signal))
    const fn = jest.fn(async (signal?: AbortSignal) => { expect(signal).toBe(controller.signal) })
    await runExclusive(container({ execute }), "recovery", fn, { expire: 900 })
    expect(execute).toHaveBeenCalledWith("recovery", expect.any(Function), { timeout: 1, expire: 900 })
  })

  it("keeps a full slow page exclusive beyond the installed Redis provider's default lease", async () => {
    jest.useFakeTimers()
    let owner: string | null = null
    let expires = 0
    const redisClient = {
      defineCommand: jest.fn(),
      acquireLock: jest.fn(async (_key, nextOwner, ttl) => {
        if (owner && expires > Date.now()) return 0
        owner = nextOwner
        expires = Date.now() + ttl * 1000
        return 1
      }),
      extendLock: jest.fn(async (_key, heldOwner, ttl) => {
        if (heldOwner !== owner || expires <= Date.now()) return 0
        expires = Date.now() + ttl * 1000
        return 1
      }),
      releaseLock: jest.fn(async (_key, heldOwner) => {
        if (owner !== heldOwner) return 0
        owner = null
        return 1
      }),
    }
    const provider = new RedisLockingProvider({ redisClient } as never, {})
    let writes = 0
    const page = runExclusive(container(provider), "recovery", async () => {
      for (let i = 0; i < 500; i++) {
        await new Promise((resolve) => setTimeout(resolve, 150))
        writes++
      }
    })
    try {
      await jest.advanceTimersByTimeAsync(65_000)
      expect(writes).toBeLessThan(500)
      expect(redisClient.extendLock).toHaveBeenCalled()
      expect(await redisClient.acquireLock("recovery", "contender", 60)).toBe(0)
      await jest.advanceTimersByTimeAsync(10_000)
      expect(await page).toBe(true)
      expect(writes).toBe(500)
      expect(owner).toBeNull()
    } finally {
      jest.useRealTimers()
    }
  })

  it("skips quietly when another process holds the lock", async () => {
    const execute = jest.fn(async () => { throw new Error("Timed-out acquiring lock") })
    const fn = jest.fn()
    expect(await runExclusive(container({ execute }), "k", fn)).toBe(false)
    expect(fn).not.toHaveBeenCalled()
  })

  it("just runs when no locking module is registered", async () => {
    const fn = jest.fn(async () => undefined)
    expect(await runExclusive({ resolve: () => { throw new Error("not registered") } }, "k", fn)).toBe(true)
    expect(fn).toHaveBeenCalled()
  })
})


describe("singleton settings creation races", () => {
  const duplicates = [
    Object.assign(new Error("conflict"), { code: "23505" }),
    Object.assign(new Error("conflict"), { cause: { code: "23505" } }),
    new MedusaError(MedusaError.Types.DUPLICATE_ERROR, "Settings already exists"),
    new Error("duplicate key value violates unique constraint"),
  ]

  it.each(duplicates.flatMap((duplicate) => [false, true].map((staffFirst) => ({ duplicate, staffFirst }))))("preserves both patches when creation races: $duplicate, staff first $staffFirst", async ({ duplicate, staffFirst }) => {
    const svc = Object.create(EmailLifecycleModuleService.prototype)
    let row: Record<string, unknown> | undefined
    let arrivals = 0
    let release!: () => void
    const barrier = new Promise<void>((resolve) => { release = resolve })
    svc.listLifecycleSettings = jest.fn(async () => row ? [{ ...row }] : [])
    svc.createLifecycleSettings = jest.fn(async (data) => {
      if (++arrivals === 2) release()
      await barrier
      if (row) throw duplicate
      row = { ...data }
    })
    svc.updateLifecycleSettings = jest.fn(async (patch) => { Object.assign(row!, patch) })
    const patches = staffFirst ? [{ campaigns_enabled: true }, {}] : [{}, { campaigns_enabled: true }]
    await Promise.all(patches.map((patch) => svc.saveSettings(patch)))
    expect(row).toMatchObject({ key: "default", campaigns_enabled: true })
    expect(svc.createLifecycleSettings).toHaveBeenCalledTimes(2)
    expect(svc.updateLifecycleSettings).toHaveBeenCalledTimes(1)
    expect(svc.updateLifecycleSettings.mock.calls[0][0]).not.toHaveProperty("recovery_scan_cursor")
  })

  it("does not mask unrelated creation errors or attempt an update", async () => {
    const svc = Object.create(EmailLifecycleModuleService.prototype)
    svc.listLifecycleSettings = jest.fn(async () => [])
    svc.createLifecycleSettings = jest.fn(async () => { throw new Error("database unavailable") })
    svc.updateLifecycleSettings = jest.fn()
    await expect(svc.saveSettings({})).rejects.toThrow("database unavailable")
    expect(svc.updateLifecycleSettings).not.toHaveBeenCalled()
  })
})
