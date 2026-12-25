/* eslint-disable @typescript-eslint/no-explicit-any */
import { runInNewContext } from "node:vm"
import { HEAL_AFTER_MS, SELF_HEAL_BOOT } from "../self-heal"

const PAGE = "https://example.com/us/store?q=gummies"

function boot(opts: { flag?: string; reactKey?: boolean; server?: number | "gone" } = {}) {
  const session = new Map<string, string>(opts.flag ? [["rf-heal", opts.flag]] : [])
  const listeners: Record<string, (e: any) => void> = {}
  const online = new Set<(e: any) => void>()
  const timers: Array<() => void> = []
  const stopped: number[] = []
  const waits: number[] = []
  const added: any[] = []
  const unregister = jest.fn(async () => true)
  const deleted: string[] = []
  const reload = jest.fn()
  // What the server answers when it is asked for the script again; "gone" = the question itself is cancelled or fails.
  const fetch = jest.fn(async (_url: string, _init: object) => { if (opts.server === "gone") throw new Error("Load failed"); const status = opts.server ?? 404; return { status, ok: status === 200 } })
  const document: Record<string, unknown> = {
    createElement: (tagName: string) => ({ tagName: tagName.toUpperCase() }),
    head: { appendChild: (el: any) => void added.push(el) },
    ...(opts.reactKey ? { "__reactContainer$abc": {} } : {}),
  }
  const ctx: any = {
    Object, Promise, Math,
    clearTimeout: (id: number) => void stopped.push(id),
    removeEventListener: (n: string, l: (e: any) => void) => void (n === "online" && online.delete(l)),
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
    location: { reload, href: PAGE },
    fetch,
    addEventListener: (n: string, l: (e: any) => void) => void (n === "online" ? online.add(l) : (listeners[n] = l)),
    setTimeout: (fn: () => void, ms: number) => { waits.push(ms); return timers.push(fn) - 1 },
  }
  ctx.window = ctx
  runInNewContext(SELF_HEAL_BOOT, ctx)
  const settle = () => new Promise((r) => setImmediate(r))
  /** A script (or something else) that did not arrive, the way the browser says so; `heard` = the bundle's loader was told. */
  const lose = (target: any) => {
    const heard = jest.fn(), event = { target: target && { onerror: heard, ...target }, stopPropagation: jest.fn() }
    listeners.error(event)
    return { event, heard }
  }
  const back = () => online.forEach((l) => l({ type: "online" }))
  const start = () => void (document["__reactContainer$abc"] = {})
  return { lose, back, start, timers, stopped, waits, added, unregister, deleted, reload, session, settle, fetch }
}

const CHUNK = { tagName: "SCRIPT", src: "https://example.com/_next/static/chunks/7046.js" }

describe("self-heal boot script", () => {
  it("is tiny", () => {
    expect(SELF_HEAL_BOOT.length).toBeLessThan(1600)
    expect(SELF_HEAL_BOOT).not.toContain("\u2014")
    expect(HEAL_AFTER_MS).toBeGreaterThanOrEqual(8000)
  })

  it("unregisters workers, clears page/static/shell/data caches and reloads once when the server does not have a build script", async () => {
    const h = boot()
    h.lose({ tagName: "SCRIPT", src: "https://example.com/_next/static/chunks/webpack-old.js" })
    await h.settle()
    expect(h.fetch.mock.calls).toEqual([["https://example.com/_next/static/chunks/webpack-old.js", { cache: "reload" }]])
    expect(h.unregister).toHaveBeenCalledTimes(2)
    expect(h.deleted.sort()).toEqual(["rf-data-a", "rf-pages-a", "rf-shell-a", "rf-static-a"])
    expect(h.reload).toHaveBeenCalledTimes(1)
    expect(h.session.get("rf-heal")).toBe("1")
  })

  it.each([200, 502, "gone" as const])("leaves the page alone when the server has the script or cannot be asked (%s): Safari stops loading it when the shopper taps a link", async (server) => {
    const h = boot({ server })
    h.lose({ tagName: "SCRIPT", src: "https://example.com/_next/static/chunks/main.js" })
    await h.settle()
    expect(h.fetch).toHaveBeenCalledTimes(1)
    expect(h.reload).not.toHaveBeenCalled()
    expect(h.session.has("rf-heal")).toBe(false)
  })

  it("does not heal on a failed stylesheet or font (a passing network drop)", async () => {
    const h = boot()
    h.lose({ tagName: "LINK", href: "https://example.com/_next/static/css/a.css" })
    h.lose({ tagName: "LINK", href: "https://example.com/_next/static/media/f.woff2" })
    await h.settle()
    expect(h.reload).not.toHaveBeenCalled()
    expect(h.unregister).not.toHaveBeenCalled()
  })

  it("ignores failures of other files", async () => {
    const h = boot()
    const { event } = h.lose({ tagName: "SCRIPT", src: "https://example.com/pixel.js" })
    h.lose(null)
    await h.settle()
    expect(event.stopPropagation).not.toHaveBeenCalled()
    expect(h.fetch).not.toHaveBeenCalled()
    expect(h.reload).not.toHaveBeenCalled()
  })

  it("never reloads twice in one tab (no loop)", async () => {
    const h = boot({ flag: "1" })
    h.lose({ tagName: "SCRIPT", src: "/_next/static/a.js" })
    h.timers[0]()
    await h.settle()
    expect(h.reload).not.toHaveBeenCalled()
  })

  it.each([200, 404])("heals when React has not started by the deadline and the server answers for the page (%s), and clears the flag when it has", async (server) => {
    const dead = boot({ server })
    dead.timers[0]()
    await dead.settle()
    expect(dead.fetch.mock.calls).toEqual([[PAGE, { method: "HEAD", cache: "reload" }]])
    expect(dead.unregister).toHaveBeenCalledTimes(2)
    expect(dead.reload).toHaveBeenCalledTimes(1)

    const alive = boot({ flag: "1", reactKey: true })
    alive.timers[0]()
    await alive.settle()
    expect(alive.fetch).not.toHaveBeenCalled()
    expect(alive.reload).not.toHaveBeenCalled()
    expect(alive.session.has("rf-heal")).toBe(false)
  })

  it.each([429, 502, "gone" as const])("keeps a page that has not started while the server cannot give it again (%s): the shopper can read it, and an error page would take its place", async (server) => {
    const opts = { server: server as number | "gone" }, h = boot(opts)
    for (const i of [0, 1]) { h.timers[i](); await h.settle() }
    expect(h.waits).toEqual([HEAL_AFTER_MS, HEAL_AFTER_MS, HEAL_AFTER_MS])
    expect(h.reload).not.toHaveBeenCalled()
    expect(h.deleted).toEqual([])
    expect(h.unregister).not.toHaveBeenCalled()
    expect(h.session.has("rf-heal")).toBe(false)

    opts.server = 200
    h.timers[2]()
    await h.settle()
    expect(h.reload).toHaveBeenCalledTimes(1)
  })

  it("loads a lost script again, and nobody hears of the failure", async () => {
    const h = boot({ server: 200 }), { event, heard } = h.lose(CHUNK)
    expect(event.stopPropagation).toHaveBeenCalledTimes(1)
    await h.settle()
    expect(h.added.map((s) => s.src)).toEqual([CHUNK.src])
    expect(heard).not.toHaveBeenCalled()
  })

  it.each([502, "gone" as const])("asks again while the answer is %s, for two minutes and never faster than the wait before", async (server) => {
    const h = boot({ server }), { heard } = h.lose(CHUNK)
    await h.settle()
    for (let i = 1; i < h.timers.length; i++) { h.timers[i](); await h.settle() }
    const waits = h.waits.slice(1)
    expect(waits.slice(0, 6)).toEqual([500, 1000, 2000, 4000, 8000, 8000])
    expect(waits.reduce((a, b) => a + b, 0)).toBe(119_500)
    expect(h.fetch).toHaveBeenCalledTimes(waits.length + 1)
    expect(h.added).toEqual([])
    expect(heard).not.toHaveBeenCalled()
    expect(h.reload).not.toHaveBeenCalled()
  })

  it("leaves a page alone that has started while the server was being asked: the shopper may be typing in it", async () => {
    const h = boot({ server: 200 })
    h.timers[0]()
    h.start()
    await h.settle()
    expect(h.fetch).toHaveBeenCalledTimes(1)
    expect(h.reload).not.toHaveBeenCalled()
    expect(h.session.has("rf-heal")).toBe(false)
  })

  it("asks at once when the browser is back online, only once, and starts the waits again: requests often get through a moment later", async () => {
    const h = boot({ server: "gone" }), wait = async (i: number) => { h.timers[i](); await h.settle() }
    h.lose(CHUNK)
    await h.settle()
    await wait(1)
    await wait(2)
    expect(h.waits.slice(1)).toEqual([500, 1000, 2000])
    h.back()
    await h.settle()
    expect(h.stopped).toContain(3)
    expect(h.fetch).toHaveBeenCalledTimes(4)
    expect(h.waits.slice(1)).toEqual([500, 1000, 2000, 500])
    h.back()
    await h.settle()
    expect(h.fetch).toHaveBeenCalledTimes(5)
  })

  it("asks again when the new copy is lost too, and does not count that as another lost script", async () => {
    const h = boot({ server: 200 })
    h.lose(CHUNK)
    await h.settle()
    const again = h.lose(h.added[0])
    expect(again.event.stopPropagation).not.toHaveBeenCalled()
    h.added[0].onerror()
    expect(h.waits.slice(1)).toEqual([500])
    h.timers[1]()
    await h.settle()
    expect(h.fetch).toHaveBeenCalledTimes(2)
    expect(h.added.map((s) => s.src)).toEqual([CHUNK.src, CHUNK.src])
  })

  it("tells the bundle's loader when the server does not have the script and the page was already loaded again", async () => {
    const h = boot({ flag: "1" }), { event, heard } = h.lose(CHUNK)
    await h.settle()
    expect(heard).toHaveBeenCalledWith(event)
    expect(h.reload).not.toHaveBeenCalled()
    expect(h.waits.length).toBe(1)
  })

  it("reloads once for several scripts the server does not have, with no error page in between", async () => {
    const h = boot(), one = h.lose(CHUNK), two = h.lose({ ...CHUNK, src: CHUNK.src.replace("7046", "4652") })
    await h.settle()
    expect(h.reload).toHaveBeenCalledTimes(1)
    expect(one.heard).not.toHaveBeenCalled()
    expect(two.heard).not.toHaveBeenCalled()
  })
})
