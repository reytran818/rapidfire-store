import fs from "node:fs"
import path from "node:path"

const { compile, match } = require("next/dist/compiled/path-to-regexp")
const { EDGE, NO_STORE, REVALIDATE, EDGE_ROUTES, NOT_BELOW_A_COUNTRY, PRIVATE_SEGMENTS, cacheHeaderRules } = require("../cache-headers")

const SRC = path.join(__dirname, "..", "src")
const APP = path.join(SRC, "app")

// ---- every route file under src/app, as a URL pattern ---------------------------------------------------------------

type RouteFile = { file: string; route: string; kind: "page" | "route" }

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) walk(full, out)
    else out.push(full)
  }
  return out
}

function routeOf(file: string): string {
  const segments = path
    .relative(APP, path.dirname(file))
    .split(path.sep)
    .filter((s) => s && !/^\(.*\)$/.test(s) && !s.startsWith("@")) // route groups and parallel slots add no segment
  return "/" + segments.join("/")
}

const routeFiles: RouteFile[] = walk(APP)
  .filter((f) => /[\\/](page|route)\.(tsx|ts)$/.test(f))
  .map((file) => ({ file, route: routeOf(file), kind: /page\.tsx?$/.test(file) ? "page" : "route" }) as RouteFile)

// A concrete URL for a route pattern.
const sample = (route: string) =>
  route
    .replace("[countryCode]", "us")
    .replace(/\[\.\.\.(\w+)\]/g, "one/two")
    .replace(/\[(\w+)\]/g, "x") || "/"

// Next applies every matching rule in order; a later rule replaces the same key.
function cacheControlOf(url: string): string | undefined {
  let value: string | undefined
  for (const rule of cacheHeaderRules()) {
    if (match(rule.source, { decode: decodeURIComponent })(url)) value = rule.headers.find((h: { key: string }) => h.key === "Cache-Control")?.value
  }
  return value
}

const isPrivateStorePath = (route: string) => route.startsWith("/[countryCode]/") && PRIVATE_SEGMENTS.includes(route.split("/")[2])

// What each public catalog route must be: written out here, not derived from cache-headers.js, so adding a page to the
// edge class needs a deliberate change in two places.
const EXPECTED_EDGE = [
  "/[countryCode]",
  "/[countryCode]/store",
  "/[countryCode]/categories/[...category]",
  "/[countryCode]/brands",
  "/[countryCode]/brands/[slug]",
  "/[countryCode]/products/[handle]",
  "/[countryCode]/deals",
  "/[countryCode]/about",
  "/[countryCode]/help",
  "/[countryCode]/legal/[slug]",
].sort()

describe("cache header class of every app route", () => {
  it("finds the routes", () => {
    expect(routeFiles.length).toBeGreaterThan(30)
  })

  it("gives exactly the public catalog pages the edge header", () => {
    const edge = routeFiles
      .filter((r) => r.kind === "page" && cacheControlOf(sample(r.route)) === EDGE)
      .map((r) => r.route)
      .sort()
    expect(edge).toEqual(EXPECTED_EDGE)
  })

  it("keeps account, cart, checkout, order, octopay, verify-account, search, email and unsubscribe private and no-store", () => {
    const privates = routeFiles.filter((r) => isPrivateStorePath(r.route))
    expect(privates.length).toBeGreaterThan(8)
    for (const r of privates) expect({ route: r.route, header: cacheControlOf(sample(r.route)) }).toEqual({ route: r.route, header: NO_STORE })
    // The segment list of the headers and the SEO list are the same list.
    const seo = fs.readFileSync(path.join(SRC, "lib/seo/site.ts"), "utf8")
    const listed = /PRIVATE_SEGMENTS = \[([^\]]*)\]/.exec(seo)![1].match(/"([^"]+)"/g)!.map((s) => s.replace(/"/g, ""))
    expect(listed).toEqual(PRIVATE_SEGMENTS)
  })

  it("never lets any other page into a shared cache", () => {
    const others = routeFiles.filter(
      (r) => r.kind === "page" && !EXPECTED_EDGE.includes(r.route) && !isPrivateStorePath(r.route)
    )
    expect(others.length).toBeGreaterThan(0)
    for (const r of others) expect({ route: r.route, header: cacheControlOf(sample(r.route)) }).toEqual({ route: r.route, header: REVALIDATE })
  })

  it("makes every /api route private and no-store, except the ones that set their own header", () => {
    const api = routeFiles.filter((r) => r.route.startsWith("/api/"))
    expect(api.length).toBeGreaterThan(8)
    for (const r of api) {
      const header = cacheControlOf(sample(r.route))
      const own = /Cache-Control/i.test(fs.readFileSync(r.file, "utf8"))
      if (r.route === "/api/product-detail/[handle]") {
        // Public for 30 s by its own header (anonymous price context only); the rule leaves it alone.
        expect(header).toBeUndefined()
        expect(own).toBe(true)
      } else {
        expect({ route: r.route, header }).toEqual({ route: r.route, header: "private, no-store" })
      }
    }
  })

  it("keeps the personal shell endpoints off every shared cache", () => {
    for (const name of ["shell/route.ts", "shell/rails/route.ts"]) {
      const text = fs.readFileSync(path.join(APP, "api", name), "utf8")
      expect(text).toContain('"Cache-Control": "private, no-store"')
      expect(text).toContain('dynamic = "force-dynamic"')
    }
  })

  it("keeps the stale-while-revalidate window short, so a lost purge leaves an old price for minutes, not a day", () => {
    const swr = Number(/stale-while-revalidate=(\d+)/.exec(EDGE)![1])
    const maxAge = Number(/s-maxage=(\d+)/.exec(EDGE)![1])
    expect(swr).toBeLessThanOrEqual(60)
    expect(maxAge + swr).toBeLessThanOrEqual(360)
  })




  it("gives an unknown catalog slug a real 404 from the origin (middleware gate), not a stored page", () => {
    const mw = fs.readFileSync(path.join(__dirname, "..", "src", "middleware.ts"), "utf8")
    expect(mw).toContain("catalogSlugExists(")
    expect(mw).toContain("unknownSlugResponse(request)")
  })

  it("no page refuses unknown addresses with dynamicParams = false: after a catalog change Next answers 404 for its real addresses too", () => {
    const files = routeFiles.map((r) => r.file).concat(walk(APP).filter((f) => /[\\/]layout\.tsx$/.test(f)))
    expect(files.filter((f) => /export const dynamicParams\s*=\s*false/.test(fs.readFileSync(f, "utf8")))).toEqual([])
  })

  // The country page answers any first segment, so each of these was 200 with a stored copy of about 1 MB.
  describe("an address that is neither a file nor below a country", () => {
    const refused = (url: string) => Boolean(match(NOT_BELOW_A_COUNTRY, { decode: decodeURIComponent })(url))

    it.each([
      "/wp-login.php", "/.env", "/backup.zip", "/us.php", "/usa", "/a.b/store", "/admin.php/help", "/.well-known/x",
      "/images/products/x", "/api/products/x", "/API/store", "/api/store", "/_next/store", "/_next/products/x", "/us%2Fx.y/store",
      "/us/categories/x/../../y", "/us/categories/x/%2E%2e/y", "/us/./products/x", "/us/products/..", "/_next/static/../../us/products/x",
    ])("%s gets the 404 that nothing stores", (url) => expect(refused(url)).toBe(true))

    it("leaves every page, every variable API route and the page files alone", () => {
      const variableApi = routeFiles.filter((r) => r.route.startsWith("/api/") && r.route.includes("["))
      expect(variableApi.length).toBeGreaterThan(1)
      const pages = routeFiles.filter((r) => r.route.startsWith("/[countryCode]"))
      for (const r of [...variableApi, ...pages]) expect({ route: r.route, refused: refused(sample(r.route)) }).toEqual({ route: r.route, refused: false })
      for (const url of ["/", "/us", "/us/", "/us/products/a.b", "/us/products/a..b", "/us/categories/.a/b.", "/_next/static/chunks/a.js", "/_next/image"]) expect({ url, refused: refused(url) }).toEqual({ url, refused: false })
    })

    it("is asked after the files, so robots.txt, pictures and the plain API routes keep answering", async () => {
      jest.doMock("../check-env-variables", () => () => {})
      const rules = await require("../next.config.js").rewrites()
      expect(rules.afterFiles).toEqual([{ source: NOT_BELOW_A_COUNTRY, destination: "/api/unknown-address" }])
      expect(rules.beforeFiles.map((r: { source: string }) => r.source)).toEqual(["/sw.js"])
    })
  })

  it("sends the old shop's private addresses to the same page of this shop, never as a permanent move", async () => {
    jest.doMock("../check-env-variables", () => () => {})
    const rules = await require("../next.config.js").redirects()
    const target = (url: string) => {
      for (const { source, destination, permanent } of rules) {
        const found = match(source, { decode: decodeURIComponent })(url)
        if (found) return [compile(destination)(found.params), permanent]
      }
    }
    for (const section of PRIVATE_SEGMENTS) {
      expect(target(`/${section}`)).toEqual([`/us/${section}`, false])
      expect(target(`/lobby/${section}/a/b`)).toEqual([`/us/${section}/a/b`, false])
    }
    for (const url of ["/", "/lobby", "/lobby/products/cart", "/us/cart", "/us/account/orders", "/accounts", "/api/cart"]) expect({ url, target: target(url) }).toEqual({ url, target: undefined })
  })

  it("lists the same edge routes in the header rules as in this test", () => {
    expect(EDGE_ROUTES).toHaveLength(EXPECTED_EDGE.length)
  })
})

// ---- proof that an edge page holds nothing personal ----------------------------------------------------------------

const PAGES = [
  "(main)/page.tsx",
  "(main)/store/page.tsx",
  "(main)/categories/[...category]/page.tsx",
  "(main)/brands/page.tsx",
  "(main)/brands/[slug]/page.tsx",
  "(main)/products/[handle]/page.tsx",
  "(main)/deals/page.tsx",
  "(main)/about/page.tsx",
  "(main)/help/page.tsx",
  "(main)/legal/[slug]/page.tsx",
].map((p) => path.join(APP, "[countryCode]", p))

// Server modules that read the shopper's cookies or personal records. A static page must never import them.
const PERSONAL = [
  "next/headers",
  "@lib/data/cookies",
  "@lib/data/cart",
  "@lib/data/customer",
  "@lib/data/personalization",
  "@lib/data/personalization-server",
  "@lib/data/loyalty",
  "@lib/data/orders",
  "@lib/data/fulfillment",
  "@lib/data/payment",
  "@lib/data/variants",
  "@lib/data/affiliate",
  "@lib/data/email-preferences",
  "@lib/data/review-actions",
  "@lib/data/social-auth",
]

function resolve(spec: string, from: string): string | null {
  let base: string
  if (spec.startsWith("@lib/")) base = path.join(SRC, "lib", spec.slice(5))
  else if (spec.startsWith("@modules/")) base = path.join(SRC, "modules", spec.slice(9))
  else if (spec.startsWith("styles/")) return null
  else if (spec.startsWith(".")) base = path.resolve(path.dirname(from), spec)
  else return null
  for (const candidate of [base + ".tsx", base + ".ts", path.join(base, "index.tsx"), path.join(base, "index.ts")]) {
    if (fs.existsSync(candidate)) return candidate
  }
  return null
}

const importsOf = (text: string): string[] => {
  const out: string[] = []
  const re = /(?:^|\n)\s*(?:import|export)\s+(?!type\b)[^"';]*?from\s+"([^"]+)"|(?:^|\n)\s*import\s+"([^"]+)"|\bimport\(\s*"([^"]+)"\s*\)/g
  for (let m = re.exec(text); m; m = re.exec(text)) out.push(m[1] ?? m[2] ?? m[3])
  return out
}

// The few server files an edge page reaches that mention a personal module for a reason that is proven elsewhere.
// Edges are skipped (not walked), files may import next/headers and call headers().
const rel = (file: string) => path.relative(SRC, file).split(path.sep).join("/")
const ALLOWED_EDGES: Record<string, string[]> = {
  // Reads the sign-in token and cache tag only when `anonymous` is false; every page call passes `anonymous: true` (checked below).
  "lib/data/products.ts": ["./cookies"],
  // Reads the locale cookie only for uncached calls, never for a data-cache fetch (lib/__tests__/config-locale.unit.spec.ts).
  "lib/config.ts": ["@lib/util/get-locale-header"],
}
// headers() lives in getRequestShopperIp, used by withShopperIp around auth and checkout actions; pages only call getShopperIp.
// lib/revalidation/cloudflare.ts: its one no-store fetch is the Cloudflare purge API call a listing page schedules after
// its response once a good render replaced a degraded copy (lib/data/catalog-query.ts); it reads no shopper state.
const ALLOWED_FILES = ["lib/util/shopper-ip.ts", "lib/revalidation/cloudflare.ts"]

// A file is a client module when "use client" is its first statement (comments may come before it).
const isClient = (text: string) => /^(?:\s|\/\*[\s\S]*?\*\/|\/\/[^\n]*\n)*(["'])use client\1/.test(text)

/** Server-side module graph of a page: stops at "use client" files (they cannot call next/headers). */
function serverGraph(entries: string[]): Map<string, string[]> {
  const seen = new Map<string, string[]>()
  const queue = [...entries]
  while (queue.length) {
    const file = queue.pop()!
    if (seen.has(file)) continue
    const text = fs.readFileSync(file, "utf8")
    const specs = importsOf(text)
    seen.set(file, specs)
    if (isClient(text)) continue
    for (const spec of specs) {
      if (ALLOWED_EDGES[rel(file)]?.includes(spec)) continue
      const next = resolve(spec, file)
      if (next) queue.push(next)
    }
  }
  return seen
}

/** Full text of every `sdk.client.fetch(...)` / `sdk.client\n.fetch(...)` call, balanced to the closing parenthesis. */
function fetchCallsOf(text: string): string[] {
  const out: string[] = []
  const re = /sdk\.client\s*\.fetch\b/g
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const open = text.indexOf("(", m.index)
    if (open < 0) continue
    let depth = 0
    let i = open
    for (; i < text.length; i++) {
      if (text[i] === "(") depth++
      else if (text[i] === ")" && --depth === 0) break
    }
    out.push(text.slice(m.index, i + 1))
  }
  return out
}

const usesDataCacheText = (call: string) => /cache:\s*"force-cache"|next:\s*\{|\bnext\b\s*[,}]/.test(call)

describe("edge pages hold nothing personal", () => {
  const layouts = [path.join(APP, "layout.tsx"), path.join(APP, "[countryCode]", "(main)", "layout.tsx")]

  it.each(PAGES.map((p) => [path.relative(APP, p), p]))("%s renders without cookies, headers or shopper state", (_name, page) => {
    const graph = serverGraph([page as string, ...layouts])
    const offenders: string[] = []
    for (const [file, specs] of Array.from(graph)) {
      const text = fs.readFileSync(file, "utf8")
      if (isClient(text) || ALLOWED_FILES.includes(rel(file))) continue
      for (const spec of specs) {
        if (PERSONAL.includes(spec) && !ALLOWED_EDGES[rel(file)]?.includes(spec)) offenders.push(`${rel(file)} imports ${spec}`)
      }
      if (/\b(cookies|headers)\(\)/.test(text)) offenders.push(`${rel(file)} calls cookies()/headers()`)
      if (/\bsearchParams\b/.test(text) && /Promise<\{[^}]*\}>/.test(text) && /props\.searchParams|searchParams:/.test(text)) {
        offenders.push(`${rel(file)} reads searchParams`)
      }
      if (/cache:\s*"no-store"/.test(text) && !file.includes(`${path.sep}lib${path.sep}data${path.sep}`)) offenders.push(`${rel(file)} fetches no-store`)
    }
    expect(offenders).toEqual([])
  })

  // lib/config.ts reads the locale cookie for every sdk.client.fetch that does not go through Next's data cache, and
  // reading a cookie makes the calling page render per request: the page silently leaves the edge cache. So every GET
  // reachable from an edge page must name a cache option (revalidate, tags or force-cache).
  it.each(PAGES.map((p) => [path.relative(APP, p), p]))("%s only makes data-cached Medusa reads", (_name, page) => {
    const graph = serverGraph([page as string, ...layouts])
    const offenders: string[] = []
    for (const file of Array.from(graph.keys())) {
      const text = fs.readFileSync(file, "utf8")
      if (isClient(text) || rel(file) === "lib/config.ts") continue
      for (const call of fetchCallsOf(text)) {
        if (/method:\s*"(POST|PUT|PATCH|DELETE)"/.test(call)) continue // a write, only ever run from a server action
        if (!usesDataCacheText(call)) offenders.push(`${rel(file)}: ${call.replace(/\s+/g, " ").slice(0, 90)}`)
      }
      // The typed SDK helpers (sdk.store.*) call the same fetch with no cache option, so pages may not use them at all.
      if (/\bsdk\.(store|auth|admin)\b/.test(text)) offenders.push(`${rel(file)} uses sdk.store/auth/admin`)
    }
    expect(offenders).toEqual([])
  })

  it("recognises an uncached fetch (the check above fails without it)", () => {
    const bad = 'await sdk.client\n.fetch<X>(`/store/x`, { method: "GET", headers })'
    const good = 'await sdk.client.fetch<X>(`/store/x`, { next: { revalidate: 60, tags: ["a"] } })'
    const forced = 'sdk.client.fetch(`/store/x`, { cache: "force-cache" })'
    expect(fetchCallsOf(bad).map(usesDataCacheText)).toEqual([false])
    expect(fetchCallsOf(good).map(usesDataCacheText)).toEqual([true])
    expect(fetchCallsOf(forced).map(usesDataCacheText)).toEqual([true])
  })

  it("asks for the anonymous price context wherever a page lists products by itself", () => {
    for (const page of PAGES) {
      const text = fs.readFileSync(page, "utf8")
      const calls = text.match(/listProducts\(\{[\s\S]*?\}\)\.then/g) ?? []
      for (const call of calls) expect(call).toContain("anonymous: true")
    }
  })

  it("keeps the shell layout free of server-side shopper reads", () => {
    const text = fs.readFileSync(layouts[1], "utf8")
    expect(text).not.toMatch(/retrieveCart|retrieveCustomer|buyAgainForRequest|cookies\(\)|headers\(\)/)
  })

  it("lets the middleware stay out of the edge response (no Set-Cookie on catalog pages)", () => {
    const text = fs.readFileSync(path.join(SRC, "middleware.ts"), "utf8")
    expect(text).not.toMatch(/response\.cookies\.set|cookies\.set\(/)
  })
})
