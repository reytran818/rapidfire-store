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
import FileSystemCache from "next/dist/server/lib/incremental-cache/file-system-cache"
import { nodeFs } from "next/dist/server/lib/node-fs-methods"
import { getResponseCacheOwner, getRouteCacheKey } from "next/dist/server/lib/route-cache-key"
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
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true })
  // Next keeps stored pages in one memory per process: without this, a later test reads an earlier test's page.
  ;(FileSystemCache as unknown as { memoryCache?: unknown }).memoryCache = undefined
})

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
// The app router's own names of the three listing pages (`routeModule.definition.page`, also the render store's `page`).
const STORE = "/[countryCode]/(main)/store/page"
const BRAND = "/[countryCode]/(main)/brands/[slug]/page"
const CATEGORY = "/[countryCode]/(main)/categories/[...category]/page"
/** The route Next files a page's stored copy under, made by Next itself. */
const ownerOf = (definitionPage: string) =>
  getResponseCacheOwner({ kind: "APP_PAGE", page: definitionPage, pathname: definitionPage } as never)
const pageCtx = (definitionPage: string) => ({
  cacheControl: { revalidate: 300, expire: undefined },
  route: ownerOf(definitionPage),
  isRoutePPREnabled: false,
  isFallback: false,
})

/** The key Next 15.5 stores a dynamic page under for a request URL (route-module.js `prepare`, app-page template). */
const nextKeyForUrl = (urlPath: string): string => removeTrailingSlash(decodePathParams(urlPath))

const insideRender = <T,>(cache: unknown, definitionPage: string, work: () => Promise<T>) =>
  workAsyncStorage.run({ incrementalCache: cache, page: definitionPage } as never, work)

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
  // The route a stored page is filed under is the page the render store names (storedPageCopy passes that one).
  expect(routeModule).toContain("getResponseCacheOwner)(definition)")
  const appRender = fs.readFileSync(path.join(nextRoot, "dist/server/app-render/app-render.js"), "utf8")
  expect(appRender).toContain("page: renderOpts.routeModule.definition.page")
  expect(ownerOf(STORE)).toEqual({ kind: "APP_PAGE", sourceRoute: STORE })
})

it("names listing pages that exist", () => {
  for (const definitionPage of [STORE, BRAND, CATEGORY]) {
    expect(fs.existsSync(path.join(__dirname, "../../../app", `${definitionPage}.tsx`))).toBe(true)
  }
})

it.each([
  ["from disk", 0],
  ["from memory", 50 * 1024 * 1024],
])("finds a good and a degraded page Next stored (%s), and answers none for a page it never stored", async (_n, memory) => {
  const writer = makeCache({ memory })
  await writer.set("/us/store", page("<main><div data-testid=\"catalog-browser\"></div></main>") as never, pageCtx(STORE) as never)
  await writer.set("/us/brands/alpha", page("<div data-listing-state=\"unavailable\"></div>") as never, pageCtx(BRAND) as never)
  const reader = makeCache({ memory })
  expect(await insideRender(reader, STORE, () => storedPageCopy("/us/store"))).toBe("good")
  expect(await insideRender(reader, BRAND, () => storedPageCopy("/us/brands/alpha"))).toBe("degraded")
  expect(await insideRender(reader, CATEGORY, () => storedPageCopy("/us/categories/never"))).toBe("none")
})

// A page made by `next build` stays in the build output, with the route that owns it in its .meta file (export/worker.js).
it("finds the page the build stored", async () => {
  const file = path.join(dir, "app/us/store")
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(`${file}.html`, "<main><div data-testid=\"catalog-browser\"></div></main>")
  fs.writeFileSync(`${file}.rsc`, "0:{}")
  const routeCache = { key: getRouteCacheKey("/us/store", ownerOf(STORE)), owner: ownerOf(STORE), isFallback: false }
  fs.writeFileSync(`${file}.meta`, JSON.stringify({ headers: {}, routeCache }))
  expect(await insideRender(makeCache(), STORE, () => storedPageCopy("/us/store"))).toBe("good")
})

it("never takes another route's stored page for this one", async () => {
  await makeCache().set("/us/store", page("<div></div>") as never, pageCtx(CATEGORY) as never)
  expect(await insideRender(makeCache(), STORE, () => storedPageCopy("/us/store"))).toBe("none")
})

it("answers unknown outside a page, where nothing is filed under the route asking", async () => {
  await makeCache().set("/us/store", page("<div></div>") as never, pageCtx(STORE) as never)
  for (const route of ["/api/revalidate/route", "/[countryCode]/(main)/layout", ""]) {
    expect(await insideRender(makeCache(), route, () => storedPageCopy("/us/store"))).toBe("unknown")
  }
})

it.each([
  ["spaces, a colon and Unicode", "a b/c:\u00fc\u00f1", "/us/categories/a%20b/c%3A%C3%BC%C3%B1"],
  ["a literal colon and an encoded space", "x y:z", "/us/categories/x%20y:z"],
  ["a question mark and a hash", "what?#", "/us/categories/what%3F%23"],
  ["a percent sign", "100%", "/us/categories/100%25"],
])("matches Next's own key for a handle with %s", async (_n, handle, requestPath) => {
  const writer = makeCache()
  await writer.set(nextKeyForUrl(requestPath), page("<div></div>") as never, pageCtx(CATEGORY) as never)
  const reader = makeCache()
  expect(await insideRender(reader, CATEGORY, () => storedPageCopy(listingPath("us", `category:${handle}`)))).toBe("good")
})

it("answers unknown for a platform cache (minimal mode), where a miss proves nothing", async () => {
  const cache = makeCache({ minimalMode: true })
  expect(await insideRender(cache, STORE, () => storedPageCopy("/us/store"))).toBe("unknown")
})

it("answers unknown outside a render", async () => {
  expect(await storedPageCopy("/us/store")).toBe("unknown")
})
