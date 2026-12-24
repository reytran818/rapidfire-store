/**
 * Review speed-catalog-pages-fix1 finding 1: the stored-copy check reads Next's own page cache, an internal API. This
 * test runs the REAL installed IncrementalCache (file-system cache, memory and disk) and the real work store, with no
 * Next module mocked, so a change of its shape, its key or its value on a Next upgrade fails CI here instead of
 * silently answering "none" (which would let a failed rebuild replace a good page). See docs/tech-debt.md item
 * "Stored-copy check reads Next internals".
 */
jest.mock("server-only", () => ({}), { virtual: true })

import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import "./next-async-local-storage"
import { workAsyncStorage } from "next/dist/server/app-render/work-async-storage.external"
import { IncrementalCache } from "next/dist/server/lib/incremental-cache"
import { nodeFs } from "next/dist/server/lib/node-fs-methods"
import { decodePathParams } from "next/dist/server/lib/router-utils/decode-path-params"
import { removeTrailingSlash } from "next/dist/shared/lib/router/utils/remove-trailing-slash"
import { listingPath, storedPageCopy } from "../listing-recovery"

const nextRoot = path.dirname(require.resolve("next/package.json"))
const prerenderManifest = () => ({
  version: 4,
  routes: {},
  dynamicRoutes: {},
  notFoundRoutes: [],
  preview: { previewModeId: "test", previewModeSigningKey: "test", previewModeEncryptionKey: "test" },
})

let dir: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "rf-next-cache-"))
})
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

const makeCache = (opts: { memory?: number; minimalMode?: boolean } = {}) =>
  new IncrementalCache({
    fs: nodeFs,
    dev: false,
    flushToDisk: true,
    minimalMode: opts.minimalMode ?? false,
    serverDistDir: dir,
    requestHeaders: {},
    maxMemoryCacheSize: opts.memory ?? 0,
    getPrerenderManifest: prerenderManifest as never,
    allowedRevalidateHeaderKeys: [],
  } as never)

const page = (html: string) => ({
  kind: "APP_PAGE",
  html,
  rscData: Buffer.from("0:{}"),
  headers: {},
  postponed: undefined,
  status: 200,
  segmentData: undefined,
})
const pageCtx = { cacheControl: { revalidate: 300, expire: undefined }, isRoutePPREnabled: false, isFallback: false }

/** The key Next 15.5 stores a dynamic page under for a request URL (route-module.js `prepare`, app-page template). */
const nextKeyForUrl = (urlPath: string): string => removeTrailingSlash(decodePathParams(urlPath))

const insideRender = <T,>(cache: unknown, work: () => Promise<T>) =>
  workAsyncStorage.run({ incrementalCache: cache } as never, work)

it("is pinned to the Next version whose internals it was checked against", () => {
  const { version } = JSON.parse(fs.readFileSync(path.join(nextRoot, "package.json"), "utf8"))
  // A Next upgrade fails here on purpose: recheck listing-recovery.ts storedPageCopy against the new incremental cache
  // (key, ctx, value shape, minimalMode) and these sources, then move the pin (docs/tech-debt.md).
  expect(version).toMatch(/^15\.5\./)
  const template = fs.readFileSync(path.join(nextRoot, "dist/build/templates/app-page.js"), "utf8")
  expect(template).toContain("ssgCacheKey = resolvedPathname")
  const routeModule = fs.readFileSync(path.join(nextRoot, "dist/server/route-modules/route-module.js"), "utf8")
  expect(routeModule).toContain("decodePathParams)(resolvedPathname)")
  expect(routeModule).toContain("removeTrailingSlash)(resolvedPathname)")
})

it.each([
  ["from disk", 0],
  ["from memory", 50 * 1024 * 1024],
])("finds a good and a degraded page Next stored (%s), and answers none for a page it never stored", async (_n, memory) => {
  const writer = makeCache({ memory })
  await writer.set("/us/store", page("<main><div data-testid=\"catalog-browser\"></div></main>") as never, pageCtx as never)
  await writer.set("/us/brands/alpha", page("<div data-listing-state=\"unavailable\"></div>") as never, pageCtx as never)
  const reader = makeCache({ memory })
  expect(await insideRender(reader, () => storedPageCopy("/us/store"))).toBe("good")
  expect(await insideRender(reader, () => storedPageCopy("/us/brands/alpha"))).toBe("degraded")
  expect(await insideRender(reader, () => storedPageCopy("/us/categories/never"))).toBe("none")
})

it.each([
  ["spaces, a colon and Unicode", "a b/c:\u00fc\u00f1", "/us/categories/a%20b/c%3A%C3%BC%C3%B1"],
  ["a literal colon and an encoded space", "x y:z", "/us/categories/x%20y:z"],
  ["a question mark and a hash", "what?#", "/us/categories/what%3F%23"],
  ["a percent sign", "100%", "/us/categories/100%25"],
])("matches Next's own key for a handle with %s", async (_n, handle, requestPath) => {
  const writer = makeCache()
  await writer.set(nextKeyForUrl(requestPath), page("<div></div>") as never, pageCtx as never)
  const reader = makeCache()
  expect(await insideRender(reader, () => storedPageCopy(listingPath("us", `category:${handle}`)))).toBe("good")
})

it("answers unknown for a platform cache (minimal mode), where a miss proves nothing", async () => {
  const cache = makeCache({ minimalMode: true })
  expect(await insideRender(cache, () => storedPageCopy("/us/store"))).toBe("unknown")
})

it("answers unknown outside a render", async () => {
  expect(await storedPageCopy("/us/store")).toBe("unknown")
})
