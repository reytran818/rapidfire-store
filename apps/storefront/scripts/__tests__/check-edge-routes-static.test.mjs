import assert from "node:assert/strict"
import { test } from "node:test"
import { checkEdgeRoutesStatic, EXPECTED_ROUTES, staticRoutes, toAppRoute } from "../check-edge-routes-static.mjs"

const full = () => ({
  routes: { "/us/legal/terms": { srcRoute: "/[countryCode]/legal/[slug]" } },
  dynamicRoutes: Object.fromEntries(EXPECTED_ROUTES.map((r) => [r, { fallback: null }])),
})

test("expects the ten edge routes in the manifest's spelling", () => {
  assert.equal(EXPECTED_ROUTES.length, 10)
  assert.ok(EXPECTED_ROUTES.includes("/[countryCode]"))
  assert.ok(EXPECTED_ROUTES.includes("/[countryCode]/products/[handle]"))
  assert.ok(EXPECTED_ROUTES.includes("/[countryCode]/categories/[...category]"))
  assert.equal(toAppRoute("/:countryCode([a-z]{2})/legal/:slug"), "/[countryCode]/legal/[slug]")
})

test("passes when every edge route is prerendered", () => {
  assert.deepEqual(checkEdgeRoutesStatic(full()), [])
})

test("accepts a concrete prerendered page through its source route", () => {
  const manifest = full()
  delete manifest.dynamicRoutes["/[countryCode]/legal/[slug]"]
  assert.deepEqual(checkEdgeRoutesStatic(manifest), [])
  assert.ok(staticRoutes(manifest).has("/us/legal/terms"))
})

test("fails for a route that became dynamic (absent from the prerender manifest)", () => {
  const manifest = full()
  delete manifest.dynamicRoutes["/[countryCode]/products/[handle]"]
  const errors = checkEdgeRoutesStatic(manifest)
  assert.equal(errors.length, 1)
  assert.match(errors[0], /products\/\[handle\] is not prerendered/)
})
