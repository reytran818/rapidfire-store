/* eslint-disable @typescript-eslint/no-explicit-any */
import { runInNewContext } from "node:vm"
import { HEAL_AFTER_MS, SELF_HEAL_BOOT } from "../self-heal"

function boot(opts: { flag?: string; reactKey?: boolean } = {}) {
  const session = new Map<string, string>(opts.flag ? [["rf-heal", opts.flag]] : [])
  const listeners: Record<string, (e: any) => void> = {}
  const timers: Array<() => void> = []
  const unregister = jest.fn(async () => true)
  const deleted: string[] = []
  const reload = jest.fn()
  const document: Record<string, unknown> = opts.reactKey ? { "__reactContainer$abc": {} } : {}
  const ctx: any = {
    Object, Promise,
    window: undefined as unknown,
    document,
    sessionStorage: {
      getItem: (k: string) => session.get(k) ?? null,
      setItem: (k: string, v: string) => void session.set(k, v),
      removeItem: (k: string) => void session.delete(k),
    },
    navigator: { serviceWorker: { getRegistrations: async () => [{ unregister }, { unregister }] } },
    caches: {
      keys: async () => ["rf-pages-a", "rf-static-a", "rf-shell-a", "rf-data-a", "rf-images-v1", "rf-state-v1", "other"],
      delete: async (n: string) => void deleted.push(n),
    },
    location: { reload },
    addEventListener: (n: string, l: (e: any) => void) => (listeners[n] = l),
    setTimeout: (fn: () => void) => void timers.push(fn),
  }
  ctx.window = ctx
  runInNewContext(SELF_HEAL_BOOT, ctx)
  const settle = () => new Promise((r) => setImmediate(r))
  return { listeners, timers, unregister, deleted, reload, session, settle }
}

describe("self-heal boot script", () => {
  it("is tiny", () => {
    expect(SELF_HEAL_BOOT.length).toBeLessThan(1100)
    expect(SELF_HEAL_BOOT).not.toContain("\u2014")
    expect(HEAL_AFTER_MS).toBeGreaterThanOrEqual(8000)
  })

  it("unregisters workers, clears page/static/shell/data caches and reloads once when a build script fails to load", async () => {
    const h = boot()
    h.listeners.error({ target: { tagName: "SCRIPT", src: "https://example.com/_next/static/chunks/webpack-old.js" } })
    await h.settle()
    expect(h.unregister).toHaveBeenCalledTimes(2)
    expect(h.deleted.sort()).toEqual(["rf-data-a", "rf-pages-a", "rf-shell-a", "rf-static-a"])
    expect(h.reload).toHaveBeenCalledTimes(1)
    expect(h.session.get("rf-heal")).toBe("1")
  })

  it("does not heal on a failed stylesheet or font (a passing network drop)", async () => {
    const h = boot()
    h.listeners.error({ target: { tagName: "LINK", href: "https://example.com/_next/static/css/a.css" } })
    h.listeners.error({ target: { tagName: "LINK", href: "https://example.com/_next/static/media/f.woff2" } })
    await h.settle()
    expect(h.reload).not.toHaveBeenCalled()
    expect(h.unregister).not.toHaveBeenCalled()
  })

  it("ignores failures of other files", async () => {
    const h = boot()
    h.listeners.error({ target: { src: "https://example.com/pixel.js" } })
    h.listeners.error({ target: null })
    await h.settle()
    expect(h.reload).not.toHaveBeenCalled()
  })

  it("never reloads twice in one tab (no loop)", async () => {
    const h = boot({ flag: "1" })
    h.listeners.error({ target: { tagName: "SCRIPT", src: "/_next/static/a.js" } })
    h.timers[0]()
    await h.settle()
    expect(h.reload).not.toHaveBeenCalled()
  })

  it("heals when React has not started by the deadline, and clears the flag when it has", async () => {
    const dead = boot()
    dead.timers[0]()
    await dead.settle()
    expect(dead.reload).toHaveBeenCalledTimes(1)

    const alive = boot({ flag: "1", reactKey: true })
    alive.timers[0]()
    await alive.settle()
    expect(alive.reload).not.toHaveBeenCalled()
    expect(alive.session.has("rf-heal")).toBe(false)
  })
})
