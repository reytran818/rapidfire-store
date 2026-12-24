// Complete first-load JS (gzip) for EVERY app route of a production build, grouped by route group,
// so a chunking change can be checked against checkout, bare and account routes as well as the
// catalog budget routes. A route's files are:
//   1. its inherited layouts and page from app-build-manifest.json plus counted dynamic imports
//      (the same set scripts/route-js-budget.mjs enforces for catalog routes), and
//   2. the chunks the server's client reference manifest names for every client component the
//      route's layout and page entries reference. React loads those from the RSC payload. Next
//      merges the manifests of all entries whose segments (route groups removed) are ancestors of
//      the page, so a component the bare layout shares with the (main) layout or home page can be
//      mapped to (main) chunks: that is how (main) code reaches checkout and bare routes.
//
//   node scripts/measure-route-groups.mjs <distDir> [--json <file>] [--compare <before.json>]
//
// --compare fails (exit 1) when any route grew against the saved baseline (no route is exempt).
// Always fails when a catalog route is over its limit (scripts/route-js-budget.mjs limitFor) on this
// complete measure; postbuild enforces the same limits with the same measure.
// Always fails when a route outside the (main) group would load a chunk reserved for (main) routes,
// or when a client module is referenced both by a (main) entry and by a checkout, bare or root entry
// at the level whose manifests every page merges (the outcome would then depend on build order).
import fs from "node:fs"
import path from "node:path"
import { gzipSync } from "node:zlib"
import { fileURLToPath } from "node:url"
import { boundaryReferenceFiles, CATALOG_ROUTES, checkBudgets, collectDynamicFiles, collectManifestFiles, collectRouteFiles, referencedIds, routeSources } from "./route-js-budget.mjs"

export { manifestChunks, referencedIds } from "./route-js-budget.mjs"

const SOURCE_ROOT = fileURLToPath(new URL("../src/", import.meta.url))

/** The route group a page belongs to: catalog budget routes, then the App Router group folder. */
export function groupOf(route) {
  if (CATALOG_ROUTES.includes(route)) return "catalog"
  if (route.includes("/(main)/order/")) return "order"
  if (route.includes("/(main)/account/")) return "account"
  const group = route.match(/\/\(([^)]+)\)\//)?.[1]
  return group ?? "other"
}

/** Every page route in the build that has a source file (Next's own internal pages are skipped). */
export function appRoutes(pages, sourceRoot = SOURCE_ROOT) {
  return Object.keys(pages)
    .filter((route) => route.endsWith("/page"))
    .filter((route) => ["tsx", "ts", "jsx", "js"].some((ext) => fs.existsSync(path.join(sourceRoot, "app", `${route}.${ext}`))))
    .sort()
}

/** Routes that grew between two measurements, catalog routes included (new routes are reported too). */
export function grownRoutes(before, after) {
  return Object.entries(after)
    .filter(([route, bytes]) => !(route in before) || bytes > before[route])
    .map(([route, bytes]) => ({ route, before: before[route] ?? null, after: bytes }))
}

// Chunks next.config.js reserves for (main) routes: checkout and bare routes must never load them.
export const MAIN_ONLY_CHUNKS = ["catalog-shell", "catalog-browse"]

/** Files of a route outside the (main) group that are (main)-only chunks. */
export function leakedMainChunks(route, files) {
  if (route.includes("/(main)/")) return []
  return files.filter((file) => MAIN_ONLY_CHUNKS.some((name) => path.basename(file).startsWith(`${name}-`)))
}

// Next's group name for a client entry: the route segments with route groups, slots and catch-alls removed.
export const groupNameOf = (entry) => entry.slice(0, entry.lastIndexOf("/"))
  .replace(/\/@[^/]+/g, "").replace(/\/\([^/]+\)(?=(\/|$))/g, "").replace(/\/\[?\[\.\.\.[^\]]*]]?/g, "")
// The levels every page's manifest merges: the root and the [countryCode] route-group layouts.
const SHARED_GROUPS = ["", "app", "app/[countryCode]"]

/**
 * Client modules that a (main) entry and a checkout, bare or root entry at the shared level both
 * reference, or that an entry every (main) page renders (the (main) layout, not-found or loading
 * boundary) and any other entry at that level (the home page) both reference. Whichever of them Next merges last decides the chunks every page
 * loads for the module, so such a module can make checkout and bare pages load (main) chunks, or
 * every (main) page whose own entry does not reference it load the home page's chunks for that
 * reference, depending on build order. `references(route)` returns the module ids a
 * route's own client entry chunk references.
 */
// Entries at the shared level that every (main) page renders: sharing a module among them is harmless.
export const MAIN_CHAIN = ["/[countryCode]/(main)/layout", "/[countryCode]/(main)/not-found", "/[countryCode]/(main)/loading", "/[countryCode]/(main)/template", "/[countryCode]/(main)/error"]

export function sharedClientReferences(pages, references) {
  const owners = new Map()
  for (const route of Object.keys(pages)) {
    if (!SHARED_GROUPS.includes(groupNameOf(`app${route}`))) continue
    for (const id of references(route)) owners.set(id, [...(owners.get(id) ?? []), route])
  }
  return [...owners].filter(([, routes]) => (routes.some((r) => r.includes("/(main)/")) && routes.some((r) => !r.includes("/(main)/"))) ||
    (routes.some((r) => MAIN_CHAIN.includes(r)) && routes.some((r) => !MAIN_CHAIN.includes(r))))
    .map(([id, routes]) => `${id}: ${routes.join(", ")}`)
}

/** Module ids the route's own client entry chunk (static/chunks/app/<route>-<hash>.js) references. */
export function entryReferences(distDir, pages, route) {
  const own = (pages[route] ?? []).find((file) => file.startsWith(`static/chunks/app${route}-`))
  return own ? referencedIds(fs.readFileSync(path.join(distDir, own), "utf8")) : []
}

export function routeFiles(distDir, pages, dynamic, route, sourceRoot = SOURCE_ROOT) {
  const files = [...new Set([...collectRouteFiles(pages, route), ...collectDynamicFiles(dynamic, routeSources(route, sourceRoot), sourceRoot)])]
  return [...new Set([...files, ...collectManifestFiles(distDir, route, files, boundaryReferenceFiles(pages, route))])].filter((file) => file.endsWith(".js"))
}

export function measureAll(distDir, sourceRoot = SOURCE_ROOT) {
  const { pages } = JSON.parse(fs.readFileSync(path.join(distDir, "app-build-manifest.json"), "utf8"))
  const dynamic = JSON.parse(fs.readFileSync(path.join(distDir, "react-loadable-manifest.json"), "utf8"))
  const sizes = new Map()
  const gzip = (file) => {
    if (!sizes.has(file)) sizes.set(file, gzipSync(fs.readFileSync(path.join(distDir, file))).length)
    return sizes.get(file)
  }
  return Object.fromEntries(appRoutes(pages, sourceRoot).map((route) => {
    const files = routeFiles(distDir, pages, dynamic, route, sourceRoot)
    return [route, { bytes: files.reduce((total, file) => total + gzip(file), 0), leaks: leakedMainChunks(route, files) }]
  }))
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2)
  const option = (flag) => {
    const i = args.indexOf(flag)
    return i >= 0 ? args[i + 1] : undefined
  }
  const distDir = path.resolve(args.find((arg, i) => !arg.startsWith("--") && !args[i - 1]?.startsWith("--")) ?? ".next")
  const measured = measureAll(distDir)
  const rows = Object.fromEntries(Object.entries(measured).map(([route, { bytes }]) => [route, bytes]))
  const json = option("--json")
  if (json) fs.writeFileSync(json, JSON.stringify(rows, null, 2))
  const compare = option("--compare")
  const before = compare ? JSON.parse(fs.readFileSync(compare, "utf8")) : null
  const byGroup = new Map()
  for (const [route, bytes] of Object.entries(rows)) byGroup.set(groupOf(route), [...(byGroup.get(groupOf(route)) ?? []), [route, bytes]])
  for (const [group, entries] of [...byGroup].sort()) {
    console.log(`\n${group}`)
    for (const [route, bytes] of entries) {
      const was = before?.[route]
      console.log(`  ${route}: ${bytes}${was === undefined ? "" : ` (before ${was}, ${bytes - was >= 0 ? "+" : ""}${bytes - was})`}`)
    }
  }
  const { pages } = JSON.parse(fs.readFileSync(path.join(distDir, "app-build-manifest.json"), "utf8"))
  const shared = sharedClientReferences(pages, (route) => entryReferences(distDir, pages, route))
  if (shared.length) {
    console.error(`\nCLIENT REFERENCES SHARED BETWEEN (MAIN) AND OTHER ROUTE GROUPS\n${shared.join("\n")}`)
    process.exitCode = 1
  } else console.log("\nNo client reference is shared between (main) and checkout, bare or root entries, or by the (main) layout and its boundaries with another entry.")
  const over = checkBudgets(CATALOG_ROUTES.filter((route) => route in rows).map((route) => ({ route, bytes: rows[route] })))
  if (over.length) {
    console.error(`\nCATALOG ROUTES OVER THEIR LIMIT\n${over.join("\n")}`)
    process.exitCode = 1
  } else console.log("\nEvery catalog route is within its limit.")
  const leaks = Object.entries(measured).flatMap(([route, { leaks: files }]) => files.map((file) => `${route}: ${file}`))
  if (leaks.length) {
    console.error(`\n(MAIN) CHUNKS LOADED OUTSIDE (MAIN)\n${leaks.join("\n")}`)
    process.exitCode = 1
  } else console.log("\nNo route outside (main) loads a (main)-only chunk.")
  if (before) {
    const grown = grownRoutes(before, rows)
    if (grown.length) {
      console.error(`\nROUTES GREW\n${grown.map(({ route, before: b, after: a }) => `${route}: ${b} -> ${a}`).join("\n")}`)
      process.exitCode = 1
    } else console.log("\nNo route grew.")
  }
}
