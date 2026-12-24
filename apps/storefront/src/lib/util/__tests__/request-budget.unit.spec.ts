import * as fs from "fs"
import * as path from "path"
import {
  attemptTimeout,
  FETCH_FLOOR_MS,
  FUNCTION_LIMIT_MS,
  MIDDLEWARE_BUDGET_MS,
  RENDER_BUDGET_MS,
  RESPONSE_MARGIN_MS,
} from "../request-budget"
import { readCatalog } from "../catalog-read"
import { getRegionMap, resetRegionLookup } from "../../catalog/region-lookup"
import { catalogSlugExists, resetSlugGateMemo } from "../../catalog/slug-gate"

// Review round 1, finding 2: every read a catalog request needs is bounded, and middleware plus render fit ONE budget.

it("fits middleware, render and one fetch floor inside the function limit", () => {
  expect(MIDDLEWARE_BUDGET_MS + RENDER_BUDGET_MS + RESPONSE_MARGIN_MS).toBe(FUNCTION_LIMIT_MS)
  expect(RESPONSE_MARGIN_MS).toBeGreaterThanOrEqual(FETCH_FLOOR_MS)
  expect(FUNCTION_LIMIT_MS).toBeLessThanOrEqual(25_000)
})

it("never gives an attempt more time than the deadline leaves", () => {
  expect(attemptTimeout(4000, 1_000 + 1_500, 1_000)).toBe(1_500)
  expect(attemptTimeout(4000, 1_000 + 9_000, 1_000)).toBe(4000)
  expect(attemptTimeout(4000, 900, 1_000)).toBeLessThan(0)
  expect(attemptTimeout(4000, undefined)).toBe(4000)
})

it("stops a read that never answers at the deadline and does not retry past it", async () => {
  const read = jest.fn(() => new Promise<string>(() => undefined))
  const started = Date.now()
  await expect(readCatalog(read, { deadline: started + 600, pauseMs: 0 })).rejects.toThrow(/timed out/)
  expect(Date.now() - started).toBeLessThan(600 + FETCH_FLOOR_MS + 300)
  expect(read).toHaveBeenCalledTimes(1)
})

it("bounds the middleware region lookup by its deadline, and asks nothing once it has passed", async () => {
  resetRegionLookup()
  const fetchImpl = jest.fn(async () => ({ ok: true, json: async () => ({ regions: [] }) })) as unknown as typeof fetch
  await getRegionMap({ backendUrl: "http://backend.example.com", publishableKey: "pk", cacheId: "x", fetchImpl, deadline: Date.now() - 1 })
  expect(fetchImpl).not.toHaveBeenCalled()
  resetRegionLookup()
  const hang = jest.fn((_url: string, init?: RequestInit) =>
    new Promise((_, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal!.reason)))
  ) as unknown as typeof fetch
  const started = Date.now()
  await getRegionMap({ backendUrl: "http://backend.example.com", publishableKey: "pk", cacheId: "y", fetchImpl: hang, deadline: started + 400, pauseMs: 0 })
  expect(Date.now() - started).toBeLessThan(400 + 300)
})

it("lets the catalog address check fail open once the middleware deadline has passed", async () => {
  resetSlugGateMemo()
  const fetchImpl = jest.fn() as unknown as typeof fetch
  const exists = await catalogSlugExists(
    { kind: "product", key: "a-product" } as never,
    { backendUrl: "http://backend.example.com", publishableKey: "pk", fetchImpl, deadline: Date.now() - 1 }
  )
  expect(exists).toBeNull()
  expect(fetchImpl).not.toHaveBeenCalled()
})

// Every backend read of a static catalog render must be bounded by the render deadline: SDK reads through the wrapper in
// lib/config.ts (public catalog paths only, see isPublicCatalogRead) or a raw fetch inside boundedCatalogRead. The sweep
// follows the real import graph from every static catalog route (home, store, category, brand, product, deals, about,
// help, legal, collections) and its layouts, so a module reached through modules/ is checked too, not only lib/data.
// Client modules ("use client") are not followed: their code runs data reads from effects and handlers, never during
// the server render. Type-only imports are not followed (erased at build).
const SRC = path.join(__dirname, "..", "..", "..")
const STATIC_CATALOG_SECTIONS = ["products", "categories", "brands", "store", "deals", "about", "help", "legal", "collections"]
const ROUTE_FILE = /\/(page|layout|not-found|loading|error|template|default)\.tsx?$/

function routeFilesUnder(rel: string): string[] {
  const abs = path.join(SRC, rel)
  if (!fs.existsSync(abs)) return []
  if (fs.statSync(abs).isFile()) return ROUTE_FILE.test(rel) ? [rel] : []
  return fs.readdirSync(abs).flatMap((name) => routeFilesUnder(path.join(rel, name)))
}

function catalogRouteEntries(): string[] {
  const main = "app/[countryCode]/(main)"
  return [
    "app/layout.tsx",
    `${main}/layout.tsx`,
    `${main}/page.tsx`,
    `${main}/not-found.tsx`,
    `${main}/loading.tsx`,
    ...STATIC_CATALOG_SECTIONS.flatMap((section) => routeFilesUnder(`${main}/${section}`)),
  ].filter((rel) => fs.existsSync(path.join(SRC, rel)))
}

/** A specifier that names a file of this app (relative, absolute or a tsconfig alias), not a package. */
const isLocalSpec = (spec: string) => /^(\.|\/|@lib\/|@modules\/|@pages\/)/.test(spec)
const isStylesheet = (spec: string) => /\.(css|scss|sass)$/.test(spec)

function resolveImport(from: string, spec: string): string | null {
  let base: string
  if (spec.startsWith("@lib/")) base = path.join(SRC, "lib", spec.slice(5))
  else if (spec.startsWith("@modules/")) base = path.join(SRC, "modules", spec.slice(9))
  else if (spec.startsWith("@pages/")) base = path.join(SRC, "pages", spec.slice(7))
  else if (spec.startsWith(".")) base = path.resolve(path.dirname(from), spec)
  else if (spec.startsWith("/")) base = spec
  else return null
  for (const ext of [".ts", ".tsx", ".js", ".jsx", ".mjs", "/index.ts", "/index.tsx", "/index.js", ""]) {
    const candidate = base + ext
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate
  }
  return null
}

const IMPORT = /(?:import|export)\s+(type\s+)?(?:[^"';]*?\sfrom\s+)?["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)/g
const isClient = (text: string) => /^\s*["']use client["']/.test(text)

type CatalogRenderGraph = { modules: Map<string, string>; unresolved: string[] }

/**
 * Every server module (relative to src) a static catalog render can execute, plus every local import the walk could
 * not resolve (review fix4, finding 2): an unresolved import would silently cut a branch out of the sweep, so it fails
 * the test instead. Packages (bare names, scoped packages, `node:` builtins) and stylesheets are not followed.
 */
function catalogRenderGraph(): CatalogRenderGraph {
  const modules = new Map<string, string>()
  const unresolved: string[] = []
  const seen = new Set<string>()
  const visit = (abs: string) => {
    if (seen.has(abs)) return
    seen.add(abs)
    const text = fs.readFileSync(abs, "utf8")
    if (isClient(text)) return
    modules.set(path.relative(SRC, abs), text)
    for (const m of Array.from(text.matchAll(IMPORT))) {
      if (m[1]) continue
      const spec = m[2] ?? m[3]
      if (!isLocalSpec(spec) || isStylesheet(spec)) continue
      const target = resolveImport(abs, spec)
      if (target) visit(target)
      else unresolved.push(`${path.relative(SRC, abs)}: ${spec}`)
    }
  }
  for (const entry of catalogRouteEntries()) visit(path.join(SRC, entry))
  return { modules, unresolved }
}

const serverModulesOfCatalogRender = () => catalogRenderGraph().modules

it("resolves every local import a static catalog render reaches, so no branch drops out of the sweep", () => {
  expect(catalogRenderGraph().unresolved).toEqual([])
})

it("follows the catalog routes into modules/ and finds the product page's also-bought rail", () => {
  const modules = serverModulesOfCatalogRender()
  expect(modules.has("modules/personal/also-bought-section.tsx")).toBe(true)
  expect(modules.has("modules/deals/templates/deal-list-preview.ts")).toBe(true)
  expect(modules.has("modules/personal/also-bought-client.tsx")).toBe(false)
})

it("has no unbounded raw fetch() in a server module a static catalog render reaches", () => {
  // Reviewed raw fetch() callers: also-bought-server runs its fetch inside boundedCatalogRead (checked below).
  const BOUNDED_RAW = new Set(["lib/data/also-bought-server.ts"])
  const offenders: string[] = []
  for (const [rel, text] of Array.from(serverModulesOfCatalogRender())) {
    if (BOUNDED_RAW.has(rel)) continue
    if (/(^|[^.\w])fetch\(/m.test(text)) offenders.push(rel)
  }
  expect(offenders).toEqual([])
  const rail = fs.readFileSync(path.join(SRC, "lib/data/also-bought-server.ts"), "utf8")
  expect(rail).toMatch(/return await boundedCatalogRead\(async \(\{ signal, dispatcher \}\) => \{\s*const response = await fetch\(/)
  const config = fs.readFileSync(path.join(SRC, "lib/config.ts"), "utf8")
  expect(config).toMatch(/isPublicCatalogRead\(input, init[^)]*\)\) \{\s*[\s\S]*?return boundedCatalogRead</)
})

it("reads only allow-listed public catalog paths through the SDK in a static catalog render", () => {
  // The SDK wrapper bounds a read only when isPublicCatalogRead says so; a static render that read any other path
  // (or used sdk.store.*, which builds its own paths) would wait on the backend with no limit.
  const { isPublicCatalogRead } = jest.requireActual("../public-catalog-read") as typeof import("../public-catalog-read")
  const unbounded: string[] = []
  const storeHelpers: string[] = []
  for (const [rel, text] of Array.from(serverModulesOfCatalogRender())) {
    if (/\bsdk\.store\./.test(text)) storeHelpers.push(rel)
    for (const m of Array.from(text.matchAll(/sdk(?:\.client)?\s*\.fetch\s*(?:<[^>]*>)?\s*\(\s*(["'`])([^"'`]*)\1/g))) {
      const literal = m[2].replace(/\$\{[^}]*\}/g, "x")
      if (!isPublicCatalogRead(literal, { method: "GET", next: { revalidate: 60 } })) unbounded.push(`${rel}: ${m[2]}`)
      // Review fix4, finding 3: the call's OWN options must also keep it a public cached read. isPublicCatalogRead
      // refuses (so the wrapper does not bound) a read with no data-cache option, `no-store` or an Authorization header.
      // The call's own "(" is the last one before the path literal (the literal itself may hold parentheses).
      const pathStart = m[0].length - (m[2].length + 2)
      const args = callArguments(text, m.index! + m[0].lastIndexOf("(", pathStart))
      const problem = optionsProblem(args)
      if (problem) unbounded.push(`${rel}: ${m[2]} (${problem})`)
    }
  }
  expect(storeHelpers).toEqual([])
  expect(unbounded).toEqual([])
})

/** The source text between a call's opening parenthesis (at `open`) and its matching closing one. */
function callArguments(text: string, open: number): string {
  let depth = 0
  for (let i = open; i < text.length; i++) {
    const ch = text[i]
    if (ch === '"' || ch === "'" || ch === "`") {
      for (i++; i < text.length && text[i] !== ch; i++) if (text[i] === "\\") i++
      continue
    }
    if (ch === "(") depth++
    else if (ch === ")" && --depth === 0) return text.slice(open + 1, i)
  }
  return text.slice(open + 1)
}

/** Why a reached SDK call's own options would make the read unbounded, or null when they keep it a cached public read. */
function optionsProblem(args: string): string | null {
  if (/no-store/.test(args)) return "no-store"
  if (/authorization|getAuthHeaders/i.test(args)) return "authorization header"
  if (!/force-cache|revalidate/.test(args)) return "no force-cache or revalidate"
  return null
}

it("judges a reached SDK call by its own options", () => {
  expect(optionsProblem(`"/store/products", { method: "GET", next: { revalidate: 60 } }`)).toBeNull()
  expect(optionsProblem(`"/store/products", { cache: "force-cache" }`)).toBeNull()
  expect(optionsProblem(`"/store/products", { cache: "no-store" }`)).toBe("no-store")
  expect(optionsProblem(`"/store/products", { cache: "force-cache", headers: { Authorization: "x" } }`)).toBe("authorization header")
  expect(optionsProblem(`"/store/products", { headers: { ...(await getAuthHeaders()) }, next: { revalidate: 60 } }`)).toBe("authorization header")
  expect(optionsProblem(`"/store/products", { method: "GET" }`)).toBe("no force-cache or revalidate")
  expect(callArguments(`f("a)", { q: g(1) }) + 1`, 1)).toBe(`"a)", { q: g(1) }`)
})
