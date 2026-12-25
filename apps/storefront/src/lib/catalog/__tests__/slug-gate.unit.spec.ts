import fs from "node:fs"
import path from "node:path"

import { NextRequest } from "next/server"

import {
  UNKNOWN_SLUG_CACHE_CONTROL,
  UNKNOWN_SLUG_PATH,
  catalogSlugExists,
  MAX_ENTRIES,
  slugGateMemoSize,
  classifyCatalogDetail,
  resetSlugGateMemo,
  unknownSlugResponse,
} from "../slug-gate"
import { LEGAL_PAGES } from "../../content/legal"
import { LEGAL_SLUGS, isUnknownLegalAddress } from "../../content/legal-slugs"

const opts = (body: unknown, ok = true) => {
  const fetchImpl = jest.fn(async () => ({ ok, json: async () => body }) as unknown as Response)
  return { fetchImpl: fetchImpl as unknown as typeof fetch, mock: fetchImpl, backendUrl: "http://b", publishableKey: "pk" }
}

beforeEach(() => resetSlugGateMemo())

describe("classifyCatalogDetail", () => {
  it("names the three detail shapes and nothing else", () => {
    expect(classifyCatalogDetail("/us/products/blue-dream")).toEqual({ kind: "product", key: "blue-dream" })
    expect(classifyCatalogDetail("/us/brands/raw-garden/")).toEqual({ kind: "brand", key: "raw-garden" })
    expect(classifyCatalogDetail("/us/categories/flower/pre-rolls")).toEqual({ kind: "category", key: "flower/pre-rolls" })
    for (const p of ["/us", "/us/store", "/us/brands", "/us/brands/a/b", "/us/products", "/us/cart", "/us/products/a/b", "/us/legal/terms"]) {
      expect(classifyCatalogDetail(p)).toBeNull()
    }
  })

  it("never asks for an address with a capital country: the page there finds nothing and would be stored", async () => {
    for (const p of ["/US/products/blue-dream", "/Us/brands/raw-garden", "/uS/categories/flower"]) {
      const o = opts({ exists: true, products: [{ id: "p" }], product_categories: [{ id: "c" }] })
      expect(await catalogSlugExists(classifyCatalogDetail(p)!, o)).toBe(false)
      expect(o.mock).not.toHaveBeenCalled()
    }
  })
})

describe("catalogSlugExists", () => {
  it("answers a case variant or padded slug as unknown without asking the backend for products and brands", async () => {
    for (const kind of ["product", "brand"] as const) {
      const o = opts({ exists: true, products: [{ id: "p" }], product_categories: [{ id: "c" }] })
      expect(await catalogSlugExists({ kind, key: "RAW-GARDEN" }, o)).toBe(false)
      expect(await catalogSlugExists({ kind, key: " raw-garden" }, o)).toBe(false)
      expect(o.mock).not.toHaveBeenCalled()
    }
  })

  it("is false for an unknown product and true for a known one", async () => {
    expect(await catalogSlugExists({ kind: "product", key: "nope" }, opts({ products: [] }))).toBe(false)
    expect(await catalogSlugExists({ kind: "product", key: "yes" }, opts({ products: [{ id: "p" }] }))).toBe(true)
  })

  it.each(["Flower/Pre_Rolls", "a:b", "a b", "花", "a".repeat(180), " padded "])("looks up supplied category handles without normalization: %s", async (key) => {
    const o = opts({ product_categories: [{ id: "c" }] })
    expect(await catalogSlugExists({ kind: "category", key }, o)).toBe(true)
    expect(String((o.mock.mock.calls[0] as unknown[])[0])).toContain(encodeURIComponent(key))
  })

  it("checks categories by handle with a single-row lookup", async () => {
    expect(await catalogSlugExists({ kind: "category", key: "x" }, opts({ product_categories: [] }))).toBe(false)
    const o = opts({ product_categories: [{ id: "c" }] })
    expect(await catalogSlugExists({ kind: "category", key: "flower/pre-rolls" }, o)).toBe(true)
    expect(String((o.mock.mock.calls[0] as unknown[])[0])).toContain("handle=flower%2Fpre-rolls&limit=1")
  })

  it("decides a brand from the backend's published-product existence answer", async () => {
    const no = opts({ exists: false })
    expect(await catalogSlugExists({ kind: "brand", key: "zzz-nope" }, no)).toBe(false)
    expect(String((no.mock.mock.calls[0] as unknown[])[0])).toBe("http://b/store/smart-search/brand-exists?slug=zzz-nope")
    expect(await catalogSlugExists({ kind: "brand", key: "raw-garden" }, opts({ exists: true }))).toBe(true)
    // an answer of an unexpected shape never turns a real brand into a 404
    expect(await catalogSlugExists({ kind: "brand", key: "odd" }, opts({}))).toBeNull()
  })

  it("never lists categories to decide a brand (no 100-category cap, no metadata.brands source)", () => {
    const src = fs.readFileSync(path.join(__dirname, "..", "slug-gate.ts"), "utf8")
    expect(src).not.toMatch(/limit=100/)
    expect(src).not.toMatch(/\.brands\?\./)
  })

  it("fails open (null) on a backend error or a thrown fetch", async () => {
    expect(await catalogSlugExists({ kind: "product", key: "a" }, opts({}, false))).toBeNull()
    const o = opts({})
    o.mock.mockRejectedValue(new Error("down"))
    expect(await catalogSlugExists({ kind: "product", key: "b" }, o)).toBeNull()
    expect(o.mock).toHaveBeenCalledTimes(2)
  })

  it("asks once more after a transient failure, so a cold backend does not turn an unknown brand into a stored 200", async () => {
    for (const fail of ["throw", "status"] as const) {
      resetSlugGateMemo()
      const o = opts({ exists: false })
      if (fail === "throw") o.mock.mockRejectedValueOnce(new Error("cold"))
      else o.mock.mockResolvedValueOnce({ ok: false, json: async () => ({}) } as unknown as Response)
      expect(await catalogSlugExists({ kind: "brand", key: "no-such-brand" }, o)).toBe(false)
      expect(o.mock).toHaveBeenCalledTimes(2)
    }
    const known = opts({ exists: true })
    known.mock.mockRejectedValueOnce(new Error("cold"))
    expect(await catalogSlugExists({ kind: "brand", key: "real-brand" }, known)).toBe(true)
  })

  it("does not retry a definite answer", async () => {
    const o = opts({ exists: false })
    expect(await catalogSlugExists({ kind: "brand", key: "once" }, o)).toBe(false)
    expect(o.mock).toHaveBeenCalledTimes(1)
  })

  it("remembers an answer briefly, so a scan does not hit the backend once per request", async () => {
    const o = opts({ products: [] })
    await catalogSlugExists({ kind: "product", key: "scan" }, o)
    await catalogSlugExists({ kind: "product", key: "scan" }, o)
    expect(o.mock).toHaveBeenCalledTimes(1)
  })

  it("trusts a positive answer for 5 minutes, a negative one for 30 seconds", async () => {
    let now = 1_000_000
    const yes = opts({ products: [{ id: "p" }] })
    await catalogSlugExists({ kind: "product", key: "known" }, { ...yes, now: () => now })
    now += 299_000
    expect(await catalogSlugExists({ kind: "product", key: "known" }, { ...yes, now: () => now })).toBe(true)
    expect(yes.mock).toHaveBeenCalledTimes(1)
    const no = opts({ products: [] })
    await catalogSlugExists({ kind: "product", key: "gone" }, { ...no, now: () => now })
    now += 31_000
    await catalogSlugExists({ kind: "product", key: "gone" }, { ...no, now: () => now })
    expect(no.mock).toHaveBeenCalledTimes(2)
  })

  it("never holds a request on a stale positive answer: answers at once and rechecks in the background", async () => {
    let now = 1_000_000
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const bodies = [{ products: [{ id: "p" }] }, { products: [] }]
    const fetchImpl = jest.fn(async () => {
      const body = bodies.shift()
      if (!bodies.length) await gate // the recheck is slow
      return { ok: true, json: async () => body } as unknown as Response
    })
    const background: Promise<unknown>[] = []
    const o = { fetchImpl: fetchImpl as unknown as typeof fetch, backendUrl: "http://b", publishableKey: "pk", now: () => now, waitUntil: (p: Promise<unknown>) => background.push(p) }
    expect(await catalogSlugExists({ kind: "product", key: "unpublished-later" }, o)).toBe(true)
    now += 301_000
    // Stale: answered from memory without waiting for the (blocked) recheck; a second request does not start another.
    expect(await catalogSlugExists({ kind: "product", key: "unpublished-later" }, o)).toBe(true)
    expect(await catalogSlugExists({ kind: "product", key: "unpublished-later" }, o)).toBe(true)
    expect(fetchImpl).toHaveBeenCalledTimes(2)
    expect(background).toHaveLength(1)
    release()
    await Promise.all(background)
    // The recheck found it gone (unpublished): the next request is answered with a 404.
    expect(await catalogSlugExists({ kind: "product", key: "unpublished-later" }, o)).toBe(false)
  })

  it("asks the backend again (and waits) once a positive answer is older than the stale window", async () => {
    let now = 1_000_000
    const o = opts({ products: [{ id: "p" }] })
    await catalogSlugExists({ kind: "product", key: "old" }, { ...o, now: () => now })
    now += 600_001
    expect(await catalogSlugExists({ kind: "product", key: "old" }, { ...o, now: () => now })).toBe(true)
    expect(o.mock).toHaveBeenCalledTimes(2)
  })

  // Review speed-catalog-pages finding 6: a failed recheck never extends a positive answer, the memory is LRU-bounded,
  // and an outage costs one awaited check per address per 30 s (fail open, as before).
  it("never serves a stale positive answer again after its one recheck failed", async () => {
    let now = 1_000_000
    const bodies: Array<unknown> = [{ products: [{ id: "p" }] }]
    const fetchImpl = jest.fn(async () => {
      const body = bodies.shift()
      if (body === undefined) throw new Error("backend down")
      return { ok: true, json: async () => body } as unknown as Response
    })
    const background: Promise<unknown>[] = []
    const o = { fetchImpl: fetchImpl as unknown as typeof fetch, backendUrl: "http://b", publishableKey: "pk", now: () => now, waitUntil: (p: Promise<unknown>) => background.push(p) }
    expect(await catalogSlugExists({ kind: "product", key: "p" }, o)).toBe(true)
    now += 301_000
    expect(await catalogSlugExists({ kind: "product", key: "p" }, o)).toBe(true) // stale, one recheck started
    await Promise.all(background)
    expect(fetchImpl).toHaveBeenCalledTimes(3) // the recheck tried twice and failed
    // The next request waits for a new check (here the backend is still down: fail open, null), not the old "true".
    expect(await catalogSlugExists({ kind: "product", key: "p" }, o)).toBeNull()
    expect(fetchImpl).toHaveBeenCalledTimes(5)
    // ... and that "could not tell" is remembered 30 s, so the outage does not cost a check on every request.
    expect(await catalogSlugExists({ kind: "product", key: "p" }, o)).toBeNull()
    expect(fetchImpl).toHaveBeenCalledTimes(5)
    now += 30_001
    bodies.push({ products: [] })
    expect(await catalogSlugExists({ kind: "product", key: "p" }, o)).toBe(false)
  })

  it("still answers an unknown address at once, and drops only the least recently used entry when full", async () => {
    const no = opts({ products: [] })
    expect(await catalogSlugExists({ kind: "product", key: "never-existed" }, no)).toBe(false)
    const yes = opts({ products: [{ id: "p" }] })
    await catalogSlugExists({ kind: "product", key: "keep" }, yes)
    for (let i = 0; i < MAX_ENTRIES; i++) {
      await catalogSlugExists({ kind: "product", key: `spray-${i}` }, no)
      if (i % 100 === 0) await catalogSlugExists({ kind: "product", key: "keep" }, yes) // used: stays
    }
    expect(slugGateMemoSize()).toBe(MAX_ENTRIES)
    const calls = yes.mock.mock.calls.length
    expect(await catalogSlugExists({ kind: "product", key: "keep" }, yes)).toBe(true)
    expect(yes.mock.mock.calls.length).toBe(calls) // still remembered
  })

  it("encodes the slug in the query", async () => {
    const o = opts({ products: [] })
    await catalogSlugExists({ kind: "product", key: "a&b=c" }, o)
    expect(String((o.mock.mock.calls[0] as unknown[])[0])).toContain("handle=a%26b%3Dc")
  })
})

describe("unknownSlugResponse (behaviour)", () => {
  it("is a 404 rewrite to Next's not-found route with a Cache-Control no cache keeps", () => {
    const res = unknownSlugResponse(new NextRequest("http://localhost/us/products/zzz-nope?utm_source=x"))
    expect(res.status).toBe(404)
    expect(res.headers.get("Cache-Control")).toBe("private, no-cache, no-store, max-age=0, must-revalidate")
    expect(res.headers.get("x-middleware-rewrite")).toBe("http://localhost/api/unknown-address")
    expect(res.headers.get("set-cookie")).toBeNull()
  })

  it("stays on the address the shop listens on: Next calls any other one over the network, which fails behind HTTPS", () => {
    process.env.__NEXT_NO_MIDDLEWARE_URL_NORMALIZE = "true" // Next's name for skipMiddlewareUrlNormalize in next.config.js
    try {
      const res = unknownSlugResponse(new NextRequest("https://127.0.0.1:8000/us/products/zzz-nope?utm_source=x"))
      expect(res.headers.get("x-middleware-rewrite")).toBe("https://127.0.0.1:8000/api/unknown-address")
    } finally {
      delete process.env.__NEXT_NO_MIDDLEWARE_URL_NORMALIZE
    }
  })
})

describe("legal addresses", () => {
  it("knows every legal page and nothing else below /legal", () => {
    expect([...LEGAL_SLUGS]).toEqual(LEGAL_PAGES.map((page) => page.slug))
    for (const slug of LEGAL_SLUGS) expect(isUnknownLegalAddress(`/us/legal/${slug}`)).toBe(false)
    expect(isUnknownLegalAddress("/us/legal/terms/")).toBe(false)
    for (const p of ["/us/legal/nothing", "/us/legal/no.thing", "/US/legal/nothing", "/us/legal/Terms", "/us/legal/%74erms", "/us/legal/nothing/"]) expect(isUnknownLegalAddress(p)).toBe(true)
    for (const p of ["/us", "/us/legal", "/us/store", "/us/products/terms"]) expect(isUnknownLegalAddress(p)).toBe(false)
  })
})

describe("middleware wiring", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "..", "..", "middleware.ts"), "utf8")
  it("rechecks a stale answer after the response (lib/redirects/__tests__/middleware.unit.spec.ts runs the check itself)", () => {
    expect(src).not.toContain("not-found-gate")
    // The stale-answer recheck runs after the response, through the middleware's waitUntil.
    expect(src).toMatch(/catalogSlugExists\(detail, \{[^}]*waitUntil/)
  })
})

describe("the 404 body route", () => {
  it("answers 404 with the no-store header itself (a rewrite to /_not-found came back s-maxage=31536000 on a built server)", async () => {
    const { GET } = await import("../../../app/api/unknown-address/route")
    const res = GET()
    expect(res.status).toBe(404)
    expect(res.headers.get("Cache-Control")).toBe(UNKNOWN_SLUG_CACHE_CONTROL)
    expect(res.headers.get("set-cookie")).toBeNull()
    expect(res.headers.get("X-Robots-Tag")).toBe("noindex")
    expect(await res.text()).toContain("Back to the menu")
  })

  it("is under /api, which the middleware passes through (no country redirect of the rewrite target)", () => {
    expect(UNKNOWN_SLUG_PATH.startsWith("/api/")).toBe(true)
    const src = fs.readFileSync(path.join(__dirname, "..", "..", "..", "middleware.ts"), "utf8")
    expect(src).toMatch(/\^\\\/\(api\|_next\|/)
    expect(src).not.toContain("_not-found")
  })
})
