// Cache-Control classes for the storefront (required by next.config.js, unit tested in __tests__/cache-headers.unit.spec.ts).
//
// Three classes, decided by route, never by who is asking:
//   edge     public catalog HTML. Rendered WITHOUT cookies, headers or cart/customer state, so one copy can serve
//            every shopper: `public, s-maxage=300, stale-while-revalidate=60`. Cloudflare keeps it at the edge,
//            on-demand revalidation (docs/storefront-revalidation.md) and the purge adapter (docs/edge-caching.md)
//            replace it sooner. `max-age` is absent, so a browser always revalidates and still gets bfcache.
//   no-store personal and payment pages: account, cart, checkout, order, octopay, verify-account, search, email,
//            unsubscribe (SEO PRIVATE_SEGMENTS in src/lib/seo/site.ts) and everything under /api that does not
//            set its own header.
//   revalidate any other page (affiliates, collections, ...): never in a shared cache, restorable from bfcache.
//
// A page in the edge class must never read cookies()/headers() on the server: the test walks every app route and
// the build route table shows it as static (a dynamic route would send `private, no-store` from Next itself).

const EDGE = "public, s-maxage=300, stale-while-revalidate=60"
const NO_STORE = "private, no-cache, no-store, max-age=0, must-revalidate"
const REVALIDATE = "private, no-cache, must-revalidate"

// Route patterns (Next `source` syntax) of the public catalog. Add a page here only after it is static.
const EDGE_ROUTES = [
  "/:countryCode([a-z]{2})",
  "/:countryCode([a-z]{2})/store",
  "/:countryCode([a-z]{2})/categories/:category+",
  "/:countryCode([a-z]{2})/brands",
  "/:countryCode([a-z]{2})/brands/:slug",
  "/:countryCode([a-z]{2})/products/:handle",
  "/:countryCode([a-z]{2})/deals",
  "/:countryCode([a-z]{2})/about",
  "/:countryCode([a-z]{2})/help",
  "/:countryCode([a-z]{2})/legal/:slug",
]

const PRIVATE_SEGMENTS = ["account", "cart", "checkout", "order", "octopay", "verify-account", "search", "email", "unsubscribe"]

function cacheHeaderRules() {
  return [
    // Lowest precedence first: Next applies every matching rule in order, a later one replaces the same key.
    { source: "/:countryCode([a-z]{2})/:path*", headers: [{ key: "Cache-Control", value: REVALIDATE }] },
    ...EDGE_ROUTES.map((source) => ({ source, headers: [{ key: "Cache-Control", value: EDGE }] })),
    {
      source: `/:countryCode([a-z]{2})/:section(${PRIVATE_SEGMENTS.join("|")})/:path*`,
      headers: [{ key: "Cache-Control", value: NO_STORE }],
    },
    // Route handlers set their own header where they need to (product-detail is public for 30 s); the rest never cache.
    { source: "/api/:path((?!product-detail/).*)", headers: [{ key: "Cache-Control", value: "private, no-store" }] },
  ]
}

module.exports = { EDGE, NO_STORE, REVALIDATE, EDGE_ROUTES, PRIVATE_SEGMENTS, cacheHeaderRules }
