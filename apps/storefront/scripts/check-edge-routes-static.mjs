import fs from "node:fs"
import path from "node:path"
import { createRequire } from "node:module"
import { fileURLToPath } from "node:url"

// CI assertion on the production build: the ten public catalog routes that cache-headers.js sends to the edge must be
// prerendered (static `○` or ISR `●` in the route table). A route that became dynamic (`ƒ`, for example through a stray
// cookies() or an uncached Medusa fetch) would answer `private, no-store` and silently leave the edge cache.
const require = createRequire(import.meta.url)
const { EDGE_ROUTES } = require("../cache-headers.js")

/** `/:countryCode([a-z]{2})/products/:handle` -> `/[countryCode]/products/[handle]` (the prerender manifest's spelling). */
export const toAppRoute = (source) =>
  source.replace(/:(\w+)\([^)]*\)\+?/g, "[$1]").replace(/:(\w+)\+/g, "[...$1]").replace(/:(\w+)/g, "[$1]")

export const EXPECTED_ROUTES = EDGE_ROUTES.map(toAppRoute)

/** Routes in the manifest that the build prerendered (a concrete page or a dynamic route with a prerender entry). */
export function staticRoutes(manifest) {
  const set = new Set()
  for (const [route, entry] of Object.entries(manifest.routes ?? {})) {
    set.add(route)
    if (entry?.srcRoute) set.add(entry.srcRoute)
  }
  for (const route of Object.keys(manifest.dynamicRoutes ?? {})) set.add(route)
  return set
}

export function checkEdgeRoutesStatic(manifest, expected = EXPECTED_ROUTES) {
  const have = staticRoutes(manifest)
  return expected.filter((route) => !have.has(route)).map((route) => `${route} is not prerendered (dynamic): it would send private, no-store and miss the edge cache`)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const distDir = path.resolve(process.argv[2] ?? process.env.NEXT_DIST_DIR ?? ".next")
  const manifest = JSON.parse(fs.readFileSync(path.join(distDir, "prerender-manifest.json"), "utf8"))
  const errors = checkEdgeRoutesStatic(manifest)
  if (errors.length) {
    console.error(`EDGE ROUTES NOT STATIC\n${errors.join("\n")}`)
    process.exitCode = 1
  } else console.log(`EDGE ROUTES STATIC: all ${EXPECTED_ROUTES.length} edge routes are prerendered`)
}
