import fs from "node:fs"
import ts from "typescript"
import path from "node:path"
import vm from "node:vm"
import { gzipSync } from "node:zlib"
import { fileURLToPath } from "node:url"

export const BUDGET_BYTES = 150000
// Owner decision OL7 (2026-11-07): the overage on these four routes is accepted for now, so builds and deploys finish.
// Each limit is the size measured on the server build of 2026-11-06 plus about 2 KB of headroom; the target stays
// 150000 bytes and a reduction is still owed (docs/owner-decisions.md OL7). Lower or remove an entry once its route is back under.
export const ACCEPTED_LIMITS = {
  "/[countryCode]/(main)/page": 152000,
  "/[countryCode]/(main)/store/page": 154000,
  "/[countryCode]/(main)/categories/[...category]/page": 154000,
  "/[countryCode]/(main)/products/[handle]/page": 160000,
}
export const limitFor = (route) => ACCEPTED_LIMITS[route] ?? BUDGET_BYTES
export const CATALOG_ROUTES = [
  "/[countryCode]/(main)/page",
  "/[countryCode]/(main)/store/page",
  "/[countryCode]/(main)/categories/[...category]/page",
  "/[countryCode]/(main)/products/[handle]/page",
  "/[countryCode]/(main)/search/page",
  "/[countryCode]/(main)/deals/page",
  // Brand directory and brand detail: enforced at the plain 150000-byte target, with no accepted overage.
  "/[countryCode]/(main)/brands/page",
  "/[countryCode]/(main)/brands/[slug]/page",
]

/** The checkout: the same target, no accepted overage. No catalog route: it imports every cart writer and is never edge cached. */
export const CHECKOUT_ROUTE = "/[countryCode]/(checkout)/checkout/page"
/** Every route whose size fails a build. */
export const ENFORCED_ROUTES = [...CATALOG_ROUTES, CHECKOUT_ROUTE]

// Exclusions are importer + target pairs, never a target alone: another caller
// could render that same component immediately. Follow imports from each page
// and its layouts, including conditional populated rails/reviews. No catalog
// database or current empty state can hide an initial dynamic implementation.
export const DEFERRED_IMPORTS = new Set([
  // Optional personal rails activate through IntersectionObserver, not unconditional hydration.
  "modules/home/templates/personal-rails.tsx -> ./personal-rails-content",
  "modules/personal/recently-viewed-section.tsx -> ./recently-viewed-content",
  ...[
    "@modules/shipping/components/free-shipping-price-nudge",
    "@modules/bag/components/bag-modal",
    "@modules/products/components/product-modal-host",
    "@modules/layout/components/search/panel",
    "@modules/common/components/overlay/content",
    "@modules/layout/components/side-menu/panel",
    "@modules/layout/components/delivery-pill/panel",
    "@modules/store/components/catalog-browser/filter-sheet",
    "@modules/common/components/toast-region",
    // The first-visit preload starts after load, paint, idle and the overlay code above.
    "@lib/performance/first-visit-preload",
  ].map((target) => `lib/performance/overlay-loaders.ts -> ${target}`),
  "modules/products/components/product-detail/index.tsx -> @modules/personal/also-bought-client",
  // Signed-in "Buy again" rail: fetched after /api/shell/rails answers, never part of the first render.
  "modules/personal/home-rails.tsx -> ./buy-again-section",
  // Shell pieces that are not needed for the first paint: the worker registration (after load and idle), the
  // referral capture (only with ?ref= or a bag), the cart transfer banner and the visitor link (signed in only).
  "modules/pwa/shell-pwa-register.tsx -> ./pwa-register",
  "modules/affiliate/shell-referral-capture.tsx -> ./referral-capture",
  "modules/layout/components/cart-mismatch-banner/gate.tsx -> ./index",
  "modules/tracking/shell-visitor-link.tsx -> ./visitor-link",
  // A signed-in browser that still holds an invitation receipt retries binding 5 s or more after hydration.
  "lib/context/shell-context.tsx -> @lib/data/friends",
  "modules/store/components/catalog-browser/sort-select.tsx -> ./sort-menu",
  "modules/pwa/install-prompt.tsx -> ./install-card",
  "modules/products/hooks/use-open-product.ts -> @lib/data/product-cache",
  // The back-in-stock request under a sold-out size: only a sold-out chosen size renders it.
  "modules/products/components/product-tile/index.tsx -> @modules/products/components/back-in-stock",
  // Tracking is gated after load/idle, consent and configuration, not initial render.
  "modules/tracking/tracking-boot.tsx -> @lib/tracking/engine",
  // The notice at collection: only with CONSENT_MODE=notice, and only after the 21+ gate.
  "modules/tracking/tracking-boot.tsx -> ./consent-notice",
  "lib/tracking/fingerprint.ts -> @fingerprintjs/fingerprintjs",
  "lib/tracking/engine.ts -> ./pixels",
  "lib/context/bag-context.tsx -> @lib/motion/fly-to-bag",
  // Paying in crypto or by card before there is an order: only a press on Place order with such a method leads there.
  "modules/checkout/components/payment-step/index.tsx -> ./payment",
])

const SOURCE_ROOT = fileURLToPath(new URL("../src/", import.meta.url))
const normalize = (key) => key.replaceAll("\\", "/").replace(/^src\//, "")

function sourceResolver(sourceRoot) {
  const configFile = path.join(sourceRoot, "..", "tsconfig.json")
  let options = {
    allowJs: true,
    moduleResolution: ts.ModuleResolutionKind.NodeJs,
    baseUrl: sourceRoot,
    paths: { "@lib/*": ["lib/*"], "@modules/*": ["modules/*"], "@pages/*": ["pages/*"] },
  }
  if (fs.existsSync(configFile)) {
    const config = ts.readConfigFile(configFile, ts.sys.readFile)
    if (config.error) throw new Error("Invalid source compiler configuration")
    const parsed = ts.parseJsonConfigFileContent(config.config, { ...ts.sys, readDirectory: () => [] }, path.dirname(configFile))
    options = { ...options, ...parsed.options }
  }
  const cache = ts.createModuleResolutionCache(sourceRoot, (file) => file, options)
  return (importer, request) => {
    const file = ts.resolveModuleName(request, importer, options, ts.sys, cache).resolvedModule?.resolvedFileName
    if (!file || file.replaceAll("\\", "/").includes("/node_modules/") || file.endsWith(".d.ts")) return null
    return /\.[cm]?[jt]sx?$/.test(file) ? file : null
  }
}

function routeEntries(route) {
  const segments = route.split("/").filter(Boolean)
  return ["/layout", ...segments.slice(0, -1).map((_, i) => `/${segments.slice(0, i + 1).join("/")}/layout`), route]
}

// Special files of every enclosing segment that the RSC payload renders with the page (a loading or
// not-found boundary). The browser does not load their entry chunks, but it does load the chunks the
// merged client manifest names for every client component they reference, like a layout's.
const BOUNDARY_FILES = ["template", "loading", "error", "not-found"]

/** app-build-manifest keys of the boundaries that enclose a route (root level included), and the last error page: every page names it. */
export function boundaryEntries(route) {
  const segments = route.split("/").filter(Boolean)
  const levels = ["", ...segments.slice(0, -1).map((_, i) => `/${segments.slice(0, i + 1).join("/")}`)]
  return ["/global-error", ...levels.flatMap((level) => BOUNDARY_FILES.map((file) => `${level}/${file}`))]
}

/** The boundaries' own client entry chunks (static/chunks/app/...), read only for their references. */
export function boundaryReferenceFiles(pages, route) {
  return [...new Set(boundaryEntries(route).flatMap((key) => pages[key] ?? []))].filter((file) => file.startsWith("static/chunks/app/") && file.endsWith(".js"))
}

/** First-view code includes hydration-triggered imports and their eager descendants. */
function sourceGraph(sourceRoot) {
  const resolve = sourceResolver(sourceRoot)
  const cache = new Map()
  return (route) => {
    const reachable = new Set()
    const visit = (file) => {
      if (!file || reachable.has(file)) return
      reachable.add(file)
      if (!cache.has(file)) {
        const dependencies = []
        const origin = path.relative(sourceRoot, file).replaceAll("\\", "/")
        const source = ts.createSourceFile(file, fs.readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true)
        const scan = (node) => {
          if ((ts.isImportDeclaration(node) && !node.importClause?.isTypeOnly) || (ts.isExportDeclaration(node) && !node.isTypeOnly)) {
            if (node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) dependencies.push(node.moduleSpecifier.text)
          }
          if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "require") {
            const target = node.arguments[0]
            if (!target || !ts.isStringLiteralLike(target)) throw new Error(`Unclassified computed require: ${origin}`)
            dependencies.push(target.text)
          }
          if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
            const target = node.arguments[0]
            if (!target || !ts.isStringLiteralLike(target)) throw new Error(`Unclassified computed import: ${origin}`)
            if (!DEFERRED_IMPORTS.has(`${origin} -> ${target.text}`)) dependencies.push(target.text)
          }
          ts.forEachChild(node, scan)
        }
        scan(source)
        cache.set(file, dependencies.map((request) => resolve(file, request)).filter(Boolean))
      }
      for (const dependency of cache.get(file)) visit(dependency)
    }
    const entryFile = (entry) => resolve(path.join(sourceRoot, "entry.ts"), `./app${entry}`)
    if (!entryFile(route)) throw new Error(`Missing route source: ${route}`)
    for (const entry of routeEntries(route)) visit(entryFile(entry))
    return reachable
  }
}

/** Source files that are first-view code for a route (the page, its layouts and every counted import). */
const graphs = new Map()
export function routeSources(route, sourceRoot = SOURCE_ROOT) {
  if (!graphs.has(sourceRoot)) graphs.set(sourceRoot, sourceGraph(sourceRoot))
  return graphs.get(sourceRoot)(route)
}

export function collectDynamicFiles(manifest, reachable, sourceRoot = SOURCE_ROOT) {
  return Object.entries(manifest).flatMap(([key, entry]) => {
    const normalized = normalize(key)
    if (DEFERRED_IMPORTS.has(normalized)) return []
    if (!Array.isArray(entry.files)) throw new Error(`Missing dynamic files: ${key}`)
    const origin = path.resolve(sourceRoot, normalized.split(" -> ")[0])
    // Unknown/external origins stay conservatively counted, never silently omitted.
    const local = origin.startsWith(path.resolve(sourceRoot) + path.sep)
    if (reachable && local && fs.existsSync(origin) && !reachable.has(origin)) return []
    return entry.files
  }).filter((file) => file.endsWith(".js"))
}

/** Next's printed route sizes omit some inherited layout chunks. Count the union. */
export function collectRouteFiles(pages, route) {
  if (!Array.isArray(pages[route])) throw new Error(`Missing route: ${route}`)
  return [...new Set(routeEntries(route).flatMap((key) => pages[key] ?? []))]
    .filter((file) => file.endsWith(".js"))
}

/** Client component ids a client entry chunk hands to React (`Promise.resolve().then(n.bind(n, id))`). */
export function referencedIds(source) {
  return [...source.matchAll(/\.bind\(\w+,(\d+)[,)]/g)].map((match) => match[1])
}

/** The chunk files the route's merged client reference manifest names for each module id. */
export function manifestChunks(source) {
  const context = { globalThis: {} }
  context.globalThis = context
  vm.runInNewContext(source, context)
  // Copy out of the sandbox's realm.
  const [manifest] = JSON.parse(JSON.stringify(Object.values(context.__RSC_MANIFEST ?? {})))
  if (!manifest) throw new Error("Unreadable client reference manifest")
  const byId = new Map()
  for (const { id, chunks } of Object.values(manifest.clientModules)) {
    byId.set(String(id), chunks.filter((_, i) => i % 2 === 1).map((file) => decodeURIComponent(file.split("?")[0])))
  }
  return byId
}

/**
 * Chunks the browser loads for a route beyond app-build-manifest.json: React requests, from the RSC
 * payload, the chunks the route's merged client reference manifest names for every client component
 * the route's own entry chunks reference. Next merges the manifests of all entries whose segments
 * (route groups removed) are ancestors of the page, last entry winning, so a module the (main) layout
 * shares with the home page can be mapped to home chunks on store. `referenceFiles` are entry chunks
 * read only for their references (the enclosing loading and not-found boundaries). Fails closed
 * without the manifest.
 */
export function collectManifestFiles(distDir, route, files, referenceFiles = []) {
  const manifestFile = path.join(distDir, "server/app", `${route}_client-reference-manifest.js`)
  if (!fs.existsSync(manifestFile)) throw new Error(`Missing client reference manifest: ${route}`)
  const chunks = manifestChunks(fs.readFileSync(manifestFile, "utf8"))
  const extra = new Set()
  for (const file of [...new Set([...files.filter((f) => f.startsWith("static/chunks/app/")), ...referenceFiles])]) {
    for (const id of referencedIds(fs.readFileSync(path.join(distDir, file), "utf8"))) {
      for (const chunk of chunks.get(id) ?? []) extra.add(chunk)
    }
  }
  return [...extra].filter((file) => file.endsWith(".js"))
}

export function checkBudgets(rows, limit = limitFor) {
  const of = typeof limit === "function" ? limit : () => limit
  return rows.filter(({ route, bytes }) => bytes > of(route)).map(({ route, bytes }) => `${route}: ${bytes} > ${of(route)} bytes`)
}

/**
 * First-load JS per route. `complete: true` (the postbuild budget) also counts the chunks the client
 * reference manifest makes the browser load (collectManifestFiles); without it only inherited layouts,
 * the page and counted dynamic imports are counted, which can miss manifest-driven chunks.
 */
export function measureRoutes(distDir, sourceRoot = SOURCE_ROOT, routes = CATALOG_ROUTES, { complete = false } = {}) {
  const { pages } = JSON.parse(fs.readFileSync(path.join(distDir, "app-build-manifest.json"), "utf8"))
  const dynamic = JSON.parse(fs.readFileSync(path.join(distDir, "react-loadable-manifest.json"), "utf8"))
  const reachable = sourceGraph(sourceRoot)
  const sizes = new Map()
  return routes.map((route) => {
    const files = [...new Set([...collectRouteFiles(pages, route), ...collectDynamicFiles(dynamic, reachable(route), sourceRoot)])]
    const all = complete ? [...new Set([...files, ...collectManifestFiles(distDir, route, files, boundaryReferenceFiles(pages, route))])] : files
    return {
      route,
      bytes: all.reduce((total, file) => {
        if (!sizes.has(file)) sizes.set(file, gzipSync(fs.readFileSync(path.join(distDir, file))).length)
        return total + sizes.get(file)
      }, 0),
    }
  })
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const distDir = path.resolve(process.argv[2] ?? process.env.NEXT_DIST_DIR ?? ".next")
  // The complete measure, including manifest-loaded chunks: the limits apply to what a cold visit downloads.
  const rows = measureRoutes(distDir, process.argv[3] ? path.resolve(process.argv[3]) : SOURCE_ROOT, ENFORCED_ROUTES, { complete: true })
  for (const { route, bytes } of rows) console.log(`${route}: ${(bytes / 1000).toFixed(2)} KB gzip (${bytes} bytes)`)
  const errors = checkBudgets(rows)
  if (errors.length) {
    console.error(`CATALOG JS BUDGET RED\n${errors.join("\n")}`)
    process.exitCode = 1
  } else {
    const over = rows.filter(({ route, bytes }) => bytes > BUDGET_BYTES).map(({ route }) => route)
    console.log(over.length
      ? `CATALOG JS BUDGET GREEN (accepted overage, owner decision OL7): over ${BUDGET_BYTES} bytes but within their accepted limits: ${over.join(", ")}`
      : `CATALOG JS BUDGET GREEN: all ${rows.length} routes <= ${BUDGET_BYTES} bytes gzip`)
  }
}
