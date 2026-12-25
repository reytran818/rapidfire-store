/* eslint-disable @typescript-eslint/no-explicit-any */
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { runInNewContext } from "node:vm"
import { BUILD_TOKEN, serviceWorkerSource } from "../sw-source"

const SOURCE = readFileSync(resolve(__dirname, "../../../../public/sw.js"), "utf8")

/** In-memory Cache API, enough for the worker. */
function fakeCaches() {
  const stores = new Map<string, Map<string, Response>>()
  const open = async (name: string) => {
    if (!stores.has(name)) stores.set(name, new Map())
    const store = stores.get(name)!
    const keyOf = (k: Request | string) => (typeof k === "string" ? k : k.url)
    return {
      match: async (k: Request | string) => store.get(keyOf(k))?.clone(),
      put: async (k: Request | string, r: Response) => void store.set(keyOf(k), r),
      delete: async (k: Request | string) => store.delete(keyOf(k)),
      keys: async () => Array.from(store.keys()).map((u) => new Request(u)),
      addAll: async () => {},
    }
  }
  return {
    stores,
    api: { open, keys: async () => Array.from(stores.keys()), delete: async (n: string) => stores.delete(n), match: async () => undefined },
  }
}

function load(opts: { build?: string; href?: string; fetch?: jest.Mock; personal?: boolean } = {}) {
  const listeners: Record<string, (event: any) => void> = {}
  const { stores, api } = fakeCaches()
  const source = opts.build ? serviceWorkerSource(SOURCE, opts.build) : SOURCE
  const ctx: any = {
    URL, Request, Response, Headers, MessageChannel, setTimeout, clearTimeout,
    self: {
      location: { href: opts.href ?? "https://example.com/sw.js", origin: "https://example.com" },
      addEventListener: (n: string, l: (e: any) => void) => (listeners[n] = l),
      registration: { update: jest.fn(async () => {}) },
      clients: { claim: async () => {}, matchAll: async () => [] },
      skipWaiting: async () => {},
    },
    caches: api,
    fetch: opts.fetch ?? jest.fn(),
  }
  const sw = runInNewContext(`${source}\n({ navigate, sameBuild, readEntry, BUILD, put, PAGES, DATA, rsc, cacheFirst, cacheFirstImage })`, ctx)
  return { sw, listeners, stores, ctx }
}

const html = (build: string | null, text = "page") =>
  new Response(text, { status: 200, headers: build ? { "x-rf-build": build, "content-type": "text/html" } : { "content-type": "text/html" } })

describe("build identity", () => {
  it("takes the build embedded by the server, not the registration URL", () => {
    expect(load({ build: "b2", href: "https://example.com/sw.js?v=b1" }).sw.BUILD).toBe("b2")
  })
  it("falls back to ?v= and then dev when nothing was embedded", () => {
    expect(load({ href: "https://example.com/sw.js?v=abc" }).sw.BUILD).toBe("abc")
    expect(load().sw.BUILD).toBe("dev")
  })
  it("embedding changes the bytes of the worker for every build (so the browser can see an update)", () => {
    expect(SOURCE).toContain(BUILD_TOKEN)
    expect(serviceWorkerSource(SOURCE, "one")).not.toEqual(serviceWorkerSource(SOURCE, "two"))
    expect(serviceWorkerSource(SOURCE, 'x";evil(')).not.toContain("evil(")
  })
})

describe("catalog RSC never shows a stale price while online", () => {
  const url = "https://example.com/us/products/x?_rsc=abc"
  const prefetch = () => new Request(url, { headers: { "next-router-prefetch": "1" } })
  const flight = (text: string) =>
    new Response(text, { status: 200, headers: { "x-rf-build": "b1", "content-type": "text/x-component" } })
  const event = { waitUntil: jest.fn() }

  it("answers with the network price even when the device holds an older copy and the network is slow", async () => {
    jest.useFakeTimers()
    try {
      const fetchMock = jest.fn(() => new Promise<Response>((r) => setTimeout(() => r(flight("price $20")), 10_000)))
      const { sw, stores } = load({ build: "b1", fetch: fetchMock as any })
      stores.set(sw.PAGES, new Map([[url, flight("price $10")]]))
      const answer = sw.rsc(event, prefetch())
      await jest.advanceTimersByTimeAsync(10_000)
      expect(await (await answer).text()).toBe("price $20")
    } finally {
      jest.useRealTimers()
    }
  })

  it("a non-prefetch RSC request waits for a slow network and does not take the older device copy", async () => {
    jest.useFakeTimers()
    try {
      const fetchMock = jest.fn(() => new Promise<Response>((r) => setTimeout(() => r(flight("price $20")), 10_000)))
      const { sw, stores } = load({ build: "b1", fetch: fetchMock as any })
      stores.set(sw.PAGES, new Map([[url, flight("price $10")]]))
      const answer = sw.rsc(event, new Request(url))
      await jest.advanceTimersByTimeAsync(10_000)
      expect(await (await answer).text()).toBe("price $20")
    } finally {
      jest.useRealTimers()
    }
  })

  it("a non-prefetch RSC request gets the device copy when the network fails", async () => {
    const fetchMock = jest.fn(async () => {
      throw new TypeError("offline")
    })
    const { sw, stores } = load({ build: "b1", fetch: fetchMock as any })
    stores.set(sw.PAGES, new Map([[url, flight("price $10")]]))
    expect(await (await sw.rsc(event, new Request(url))).text()).toBe("price $10")
  })

  it("falls back to the device copy only when the network fails (offline)", async () => {
    const fetchMock = jest.fn(async () => {
      throw new TypeError("offline")
    })
    const { sw, stores } = load({ build: "b1", fetch: fetchMock as any })
    stores.set(sw.PAGES, new Map([[url, flight("price $10")]]))
    expect(await (await sw.rsc(event, prefetch())).text()).toBe("price $10")
  })
})

describe("entries are tied to the build", () => {
  it("serves an entry of its own build and deletes one of another build or with no stamp", async () => {
    const { sw } = load({ build: "b2" })
    const store = new Map<string, Response>()
    const fake = {
      match: async (k: string) => store.get(k)?.clone(),
      delete: async (k: string) => store.delete(k),
    }
    store.set("good", html("b2"))
    store.set("old", html("b1"))
    store.set("unstamped", html(null))
    expect(await sw.readEntry(fake, "good")).toBeDefined()
    expect(await sw.readEntry(fake, "old")).toBeUndefined()
    expect(await sw.readEntry(fake, "unstamped")).toBeUndefined()
    expect(Array.from(store.keys())).toEqual(["good"])
  })

  it("stores a page only when the response carries this build, and asks for an update when another build answers", async () => {
    const { sw, stores, ctx } = load({ build: "b2" })
    await sw.put(sw.PAGES, "https://example.com/us", html("b2", "mine"))
    expect(await stores.get(sw.PAGES)!.get("https://example.com/us")!.text()).toBe("mine")
    await sw.put(sw.PAGES, "https://example.com/store", html("b3"))
    await sw.put(sw.PAGES, "https://example.com/about", html(null))
    expect(Array.from(stores.get(sw.PAGES)!.keys())).toEqual(["https://example.com/us"])
    expect(ctx.self.registration.update).toHaveBeenCalledTimes(1)
  })
})

describe("navigation", () => {
  it("never answers a navigation from the device while the network works", async () => {
    const network = jest.fn(async () => html("b2", "fresh"))
    const { listeners, stores, sw } = load({ build: "b2", fetch: network })
    stores.set(sw.PAGES, new Map([["https://example.com/us", html("b2", "cached")]]))
    for (const personalValue of ["0", "1"]) {
      stores.set("rf-state-v1", new Map([["/__rf_state", new Response(personalValue)]]))
      let answer: Promise<Response> | undefined
      listeners.fetch({
        request: { method: "GET", url: "https://example.com/us", mode: "navigate", headers: new Headers() },
        respondWith: (p: Promise<Response>) => (answer = p),
        waitUntil: () => {},
        resultingClientId: "c1",
      })
      expect(await (await answer!).text()).toBe("fresh")
    }
  })

  it("a catalog HTML navigation waits for a slow network instead of taking the older device copy", async () => {
    jest.useFakeTimers()
    try {
      const pageUrl = "https://example.com/us/products/x"
      const fetchMock = jest.fn(() => new Promise<Response>((r) => setTimeout(() => r(html("b2", "price $20")), 10_000)))
      const { sw, stores } = load({ build: "b2", fetch: fetchMock as any })
      stores.set(sw.PAGES, new Map([[pageUrl, html("b2", "price $10")]]))
      const answer = sw.navigate({ waitUntil: () => {} }, new Request(pageUrl), new URL(pageUrl))
      await jest.advanceTimersByTimeAsync(10_000)
      expect(await (await answer).text()).toBe("price $20")
    } finally {
      jest.useRealTimers()
    }
  })

  it("falls back to the device copy of its own build when the network fails, and to the offline page otherwise", async () => {
    const network = jest.fn(async () => { throw new TypeError("offline") })
    const { listeners, stores, sw } = load({ build: "b2", fetch: network })
    stores.set(sw.PAGES, new Map([["https://example.com/us", html("b2", "cached")]]))
    stores.set("rf-shell-b2", new Map([["/offline.html", html(null, "offline page")]]))
    const ask = (url: string) => {
      let answer: Promise<Response> | undefined
      listeners.fetch({
        request: { method: "GET", url, mode: "navigate", headers: new Headers() },
        respondWith: (p: Promise<Response>) => (answer = p),
        waitUntil: () => {},
      })
      return answer!
    }
    expect(await (await ask("https://example.com/us")).text()).toBe("cached")
    // An entry from another build is not an answer.
    stores.set(sw.PAGES, new Map([["https://example.com/us", html("b1", "old build")]]))
    const r = await ask("https://example.com/us")
    expect(await r.text()).not.toBe("old build")
  })
})

// A phone whose storage was full or blocked saw "You are offline" on every page of the shop, with a working network.
describe("storage that fails never hides a working network", () => {
  // An iPhone reports broken storage as a TypeError, like a file that cannot be fetched.
  const broken = async () => { throw new TypeError("no storage") }
  const silent = () => new Promise<never>(() => {})
  const storages = [
    ["cannot be opened", { open: broken, keys: broken, match: broken }],
    ["cannot be read or written", { open: async () => ({ match: broken, put: broken, keys: broken, delete: broken }), keys: broken, match: broken }],
    ["does not answer", { open: silent, keys: silent, match: silent }],
  ] as const
  const start = (storage: object, fetch: unknown) => {
    const loaded = load({ build: "b1", fetch: fetch as jest.Mock })
    loaded.ctx.caches = { ...loaded.ctx.caches, ...storage }
    loaded.ctx.setTimeout = (run: () => void) => setTimeout(run, 5) // the worker's patience, shortened
    loaded.ctx.self.skipWaiting = jest.fn(async () => {})
    loaded.ctx.self.clients.claim = jest.fn(async () => {})
    return loaded
  }
  /** Fires "install" or "activate" and gives what the browser waits for. */
  const fire = (listeners: Record<string, (event: any) => void>, name: string) =>
    new Promise((resolve, reject) => listeners[name]({ waitUntil: (work: Promise<unknown>) => work.then(resolve, reject) }))

  it.each(storages)("the newest worker still starts when it %s", async (_, storage) => {
    const { listeners, ctx } = start(storage, jest.fn(async () => html(null)))
    await fire(listeners, "install")
    expect(ctx.self.skipWaiting).toHaveBeenCalledTimes(1)
    await fire(listeners, "activate")
    expect(ctx.self.clients.claim).toHaveBeenCalledTimes(1)
  })

  it.each(storages)("an offline shopper gets a plain answer when it %s", async (_, storage) => {
    const { sw } = start(storage, jest.fn(async () => { throw new TypeError("offline") }))
    const page = new Request("https://example.com/us/store")
    const answer = await sw.navigate({ waitUntil: () => {} }, page, new URL(page.url))
    expect([answer.status, await answer.text()]).toEqual([503, "You are offline."])
  })

  it("the offline page is stored whole, and a file that cannot be fetched stops the install", async () => {
    const { listeners, stores } = start({}, jest.fn(async (path: string) => html(null, `file ${path}`)))
    await fire(listeners, "install")
    expect(await stores.get("rf-shell-b1")!.get("/offline.html")!.text()).toBe("file /offline.html")
    expect(stores.get("rf-shell-b1")!.size).toBe(4)

    const icon = (answer: () => Response) => jest.fn(async (path: string) => (path.endsWith("icon-512.png") ? answer() : html(null)))
    const halfway = () => new Response(new ReadableStream({ pull: (body) => (body.enqueue(new Uint8Array(9)), body.error(new TypeError("offline"))) }))
    for (const fetch of [icon(() => { throw new TypeError("offline") }), icon(() => new Response("", { status: 404 })), icon(halfway)]) {
      const failed = start({}, fetch)
      await expect(fire(failed.listeners, "install")).rejects.toThrow()
      expect(failed.ctx.self.skipWaiting).not.toHaveBeenCalled()
      expect(failed.stores.size).toBe(0)
    }
  })

  it.each(storages)("when it %s", async (_, storage) => {
    const fetch = jest.fn(async (request: Request) => html("b1", `network ${new URL(request.url).pathname}`))
    const { sw } = start(storage, fetch)
    const at = (path: string) => new Request(`https://example.com${path}`)
    const event = { waitUntil: () => {} }
    const page = at("/us/store"), script = at("/_next/static/chunks/a.js"), photo = at("/photo.webp"), data = at("/us/store?_rsc=a")
    expect(await (await sw.navigate(event, page, new URL(page.url))).text()).toBe("network /us/store")
    expect(await (await sw.rsc(event, data)).text()).toBe("network /us/store")
    expect(await (await sw.cacheFirst(script, "rf-static-b1")).text()).toBe("network /_next/static/chunks/a.js")
    expect(await (await sw.cacheFirstImage(photo)).text()).toBe("network /photo.webp")
    expect(fetch).toHaveBeenCalledTimes(4)
  })
})

describe("activate", () => {
  it("deletes the caches of other builds and keeps its own, images and state", async () => {
    const { listeners, stores } = load({ build: "b2" })
    for (const n of ["rf-pages-b1", "rf-static-b1", "rf-shell-b1", "rf-data-b1", "rf-pages-b2", "rf-images-v1", "rf-state-v1"]) stores.set(n, new Map())
    let done: Promise<unknown> | undefined
    listeners.activate({ waitUntil: (p: Promise<unknown>) => (done = p) })
    await done
    expect(Array.from(stores.keys()).sort()).toEqual(["rf-images-v1", "rf-pages-b2", "rf-state-v1"])
  })

  // It used to load a page anew that did not answer within 2.5 s, at the address the window was first opened with. A page
  // that is still starting on a slow line is silent too, and the shopper may be in checkout by then.
  it("leaves the open pages alone, also one that is still starting", async () => {
    jest.useFakeTimers()
    try {
      const { listeners, ctx } = load({ build: "b2" })
      const open = { url: "https://example.com/us/store", navigate: jest.fn(async () => {}), postMessage: jest.fn() }
      ctx.self.clients = { claim: jest.fn(async () => {}), matchAll: async () => [open] }
      let done: Promise<unknown> | undefined
      listeners.activate({ waitUntil: (p: Promise<unknown>) => (done = p) })
      await jest.advanceTimersByTimeAsync(60_000)
      await done
      expect(ctx.self.clients.claim).toHaveBeenCalledTimes(1)
      expect(open.navigate).not.toHaveBeenCalled()
    } finally {
      jest.useRealTimers()
    }
  })
})
