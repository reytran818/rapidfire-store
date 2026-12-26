const checkEnvVariables = require("./check-env-variables")
const { securityHeaders } = require("./security-headers")
const { NOT_BELOW_A_COUNTRY, PRIVATE_SEGMENTS, cacheHeaderRules } = require("./cache-headers")
const { imageRemotePatterns } = require("./image-hosts")

checkEnvVariables()

// Refuse unusable redirect configuration before the application serves requests.
require("./src/lib/redirects/canonical-host").canonicalHostname(process.env.CANONICAL_HOST)

/**
 * Medusa Cloud-related environment variables
 */
const S3_HOSTNAME = process.env.MEDUSA_CLOUD_S3_HOSTNAME

/**
 * @type {import('next').NextConfig}
 */
// One id per build: it names the service worker's caches (`/sw.js?v=<id>`), so a
// deploy discards the previous build's cached pages and chunks. Set RF_BUILD_ID
// in CI to make it match a release; otherwise build-id.js generates one id per build tree.
const BUILD_ID = require("./build-id").resolveBuildId()

// Client entries of the (main) route group: its layout, its pages and their nested layouts.
const MAIN_ENTRY_PREFIX = "app/[countryCode]/(main)/"
const MAIN_SHELL_ENTRY = "app/[countryCode]/(main)/layout"
// The last error page loads with every page too, like the root layout's own code.
const ROOT_SHELL_ENTRIES = ["app/layout", "app/[countryCode]/layout", "app/global-error"]

const fileOf = (entry) => entry.nameForCondition?.()?.replaceAll("\\", "/") ?? ""

/** Small primitives shared by the shells and catalog clients (one copy instead of one per entry). */
const isPrimitiveModule = (entry) => {
  const file = fileOf(entry)
  return /\/node_modules\/clsx\//.test(file) || /\/src\/(lib\/(revalidation\/recommendation-refresh|hooks\/use-age-ok|performance\/(overlay-loaders|intent-loader)|util\/isEmpty|tracking\/(track|consent|storage)|motion\/view-transition|util\/money)|modules\/(common\/components\/(localized-client-link|overlay)\/index|design\/components\/(action-button(?:-classes)?|icons(?:\/(base|search-icon|bag-icon|tag-icon))?)))\.tsx?$/.test(file)
}

/** The request guard: tiny client entries would otherwise each carry a copy. */
const isRequestGenerationModule = (entry) =>
  /\/src\/lib\/(hooks\/use-request-generation|util\/request-generation)\.ts$/.test(fileOf(entry))

/** Names of the entrypoints a chunk belongs to, directly or through dynamic imports. */
const entryNamesOf = (chunk) => {
  const names = new Set()
  const seen = new Set()
  const stack = [...chunk.groupsIterable]
  while (stack.length) {
    const group = stack.pop()
    if (seen.has(group)) continue
    seen.add(group)
    // An entrypoint's own parents are the entries it depends on (Next's shared runtime), not callers.
    if (group.isInitial()) names.add(group.name)
    else stack.push(...group.parentsIterable)
  }
  return names
}

/** A chunk only (main) routes load: never one that checkout, bare or root-layout code can reach. */
const isMainOnlyChunk = (chunk) => {
  const names = [...entryNamesOf(chunk)]
  return names.length > 0 && names.every((name) => typeof name === "string" && name.startsWith(MAIN_ENTRY_PREFIX))
}

// Next merges the client manifests of all entries whose route segments (route groups removed) are
// ancestors of a page, so the root layout, every route group's layout and the home page share one
// merged map from module to chunks, in which the last entry wins.
const OUTER_GROUPS = ["", "app", "app/[countryCode]"]
const groupNameOf = (entryName) => entryName.slice(0, entryName.lastIndexOf("/"))
  .replace(/\/@[^/]+/g, "").replace(/\/\([^/]+\)(?=(\/|$))/g, "").replace(/\/\[?\[\.\.\.[^\]]*]]?/g, "")

/**
 * A module a checkout, bare or root-layout entry at that shared level holds. Its chunk assignment
 * must be the same for every entry there, or those routes would request the (main) chunk instead.
 */
const isOuterShellModule = (entry, chunkGraph) =>
  [...chunkGraph.getModuleChunksIterable(entry)].some((chunk) => [...entryNamesOf(chunk)].some((name) =>
    typeof name === "string" && !name.startsWith(MAIN_ENTRY_PREFIX) && OUTER_GROUPS.includes(groupNameOf(name))))

/** A module only (main) routes load: checkout and bare routes never need a chunk holding it. */
const isMainOnlyModule = (entry, chunkGraph) => {
  const chunks = [...chunkGraph.getModuleChunksIterable(entry)]
  return chunks.length > 0 && chunks.every(isMainOnlyChunk)
}

const initialChunksOf = (entry, chunkGraph) =>
  [...chunkGraph.getModuleChunksIterable(entry)].filter((chunk) => chunk.canBeInitial())
// Script modules only: the layouts' stylesheets keep Next's own CSS chunking (inlined in the HTML, see `inlineCss` below).
const isSource = (entry) => /[\\/]src[\\/].*\.[cm]?[jt]sx?$/.test(entry.nameForCondition?.() ?? "")
// Next's client stubs for server actions carry no resource path; they belong to whoever imports them.
const isActionReference = (entry) => /next-flight-server-reference-proxy-loader/.test(entry.identifier?.() ?? "")
const isShellSource = (entry) => isSource(entry) || isActionReference(entry)

/** Application source the root layout and the last error page render: every route already loads it. */
const isRootShellModule = (entry, chunkGraph) =>
  isShellSource(entry) && initialChunksOf(entry, chunkGraph).some((chunk) => ROOT_SHELL_ENTRIES.includes(chunk.name))

/** Application source the initial (main) layout renders and the root layout does not. */
const isMainShellModule = (entry, chunkGraph) => {
  if (!isShellSource(entry)) return false
  const initial = initialChunksOf(entry, chunkGraph)
  return initial.some((chunk) => chunk.name === MAIN_SHELL_ENTRY) &&
    !initial.some((chunk) => ROOT_SHELL_ENTRIES.includes(chunk.name))
}

/** The catalog listing pages (store, category, brand): each renders the same browser and cards. */
const CATALOG_BROWSE_ENTRIES = [
  "app/[countryCode]/(main)/store/page",
  "app/[countryCode]/(main)/categories/[...category]/page",
  "app/[countryCode]/(main)/brands/[slug]/page",
]

/** Code every catalog listing page loads initially (the shells and framework are taken first). */
const isCatalogBrowseModule = (entry, chunkGraph) => {
  if (/\.(css|scss|sass)$/.test(fileOf(entry))) return false
  const names = new Set(initialChunksOf(entry, chunkGraph).map((chunk) => chunk.name))
  return CATALOG_BROWSE_ENTRIES.every((name) => names.has(name))
}

const nextConfig = {
  // Keep monorepo resolution inside this workspace on hosts with unrelated parent lockfiles.
  turbopack: { root: require("node:path").resolve(__dirname, "../..") },
  outputFileTracingRoot: require("node:path").resolve(__dirname, "../.."),
  // Let middleware combine old paths with trailing-slash and host changes in one hop.
  skipTrailingSlashRedirect: true,
  skipMiddlewareUrlNormalize: true,
  // Keep the development badge from covering the mobile Shop tab during QA.
  devIndicators: false,
  // NEXT_DIST_DIR lets a production build live beside the running dev server.
  distDir: process.env.NEXT_DIST_DIR || ".next",
  generateBuildId: async () => BUILD_ID,
  env: {
    NEXT_PUBLIC_BUILD_ID: BUILD_ID,
    // Hosts whose product photos the service worker may cache (R2 public
    // domain from MEDUSA_CLOUD_S3_HOSTNAME, plus the image CDN).
    NEXT_PUBLIC_IMAGE_HOSTS: [S3_HOSTNAME, "cdn.rapidfirenow.com"].filter(Boolean).join(","),
  },
  // The private pages of the old shop, still in bookmarks and old emails. The middleware never redirects a private page, and
  // without a country the address rule below would call it unknown.
  async redirects() {
    const section = `:section(${PRIVATE_SEGMENTS.join("|")})`
    return ["", "/lobby"].map((old) => ({ source: `${old}/${section}/:rest*`, destination: "/us/:section/:rest*", permanent: false }))
  },
  async rewrites() {
    // The worker is served with this build's id written into its body (src/app/api/sw), so a deploy is a new worker.
    return {
      beforeFiles: [{ source: "/sw.js", destination: "/api/sw" }],
      afterFiles: [{ source: NOT_BELOW_A_COUNTRY, destination: "/api/unknown-address" }],
    }
  },
  async headers() {
    return [
      // Every response says which build produced it; the service worker stores and serves a page only from its own build.
      { source: "/:path*", headers: [{ key: "X-RF-Build", value: BUILD_ID }] },
      // Security headers on every response (CSP in report-only or enforce mode, HSTS, nosniff, referrer and
      // permissions policy, COOP, frame-ancestors). Built in security-headers.js; see CLAUDE.md "Security headers".
      { source: "/:path*", headers: securityHeaders() },
      {
        // Personal and payment routes (and any page a lane adds under them) are never indexed, whatever their
        // metadata says. Mirrors PRIVATE_SEGMENTS in src/lib/seo/site.ts and the robots.txt disallows.
        source: "/:countryCode([a-z]{2})/:section(account|cart|checkout|order|octopay|verify-account|search|email|unsubscribe)/:path*",
        headers: [{ key: "X-Robots-Tag", value: "noindex, nofollow" }],
      },
      {
        // The worker itself must never be served stale, or it could not update.
        source: "/sw.js",
        headers: [
          { key: "Cache-Control", value: "no-cache, no-store, must-revalidate" },
          { key: "Service-Worker-Allowed", value: "/" },
        ],
      },
      // Cache-Control per route class (public catalog = edge cached, personal and payment pages = no-store, the rest =
      // never in a shared cache but restorable from bfcache). Defined and tested in cache-headers.js; see docs/edge-caching.md.
      ...cacheHeaderRules(),
      { source: "/offline.html", headers: [{ key: "Cache-Control", value: "no-cache" }] },
      {
        source: "/pwa/:path*",
        headers: [{ key: "Cache-Control", value: "public, max-age=604800, stale-while-revalidate=86400" }],
      },
      {
        // The brand page's round mark loads these files directly (no optimiser). Every URL carries a ?v= version
        // (src/lib/brand-logos.ts), so new artwork is a new URL and the files may be kept for a year.
        source: "/brand-logos/:path*",
        headers: [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }],
      },
    ]
  },
  // CSS is inlined (DECISIONS.md "Stylesheets are inlined again: a first visit paints sooner", which supersedes "Stylesheets
  // are linked, not inlined"). Linked stylesheets saved about 74 KB per HTML document but cost a render-blocking round
  // trip: measured cold first paint 480 to 660 ms later on Slow 4G and 180 to 420 ms later on Fast 4G (375 px, 4x CPU).
  experimental: {
    inlineCss: true,
    optimizePackageImports: ["@modules/design", "@modules/common/components/ui"],
  },
  webpack(config, { isServer, dev }) {
    if (!isServer) {
      // React #418 on streamed pages (the filled cart): rewind the hydration cursor when React replays a host
      // component whose children suspended on a late RSC row. See scripts/react-dom-replay-patch.cjs.
      config.module.rules.push({
        test: require("./scripts/react-dom-replay-patch.cjs").CLIENT_BUILD,
        use: [{ loader: require.resolve("./scripts/react-dom-replay-loader.cjs") }],
      })
      // A server action dispatched while a page change loads was lost, and the cart queue waited for it for ever.
      // See scripts/next-action-queue-patch.cjs.
      config.module.rules.push({
        test: require("./scripts/next-action-queue-patch.cjs").ACTION_QUEUE,
        use: [{ loader: require.resolve("./scripts/next-action-queue-loader.cjs") }],
      })
      // Safari cut a running refresh off when the shopper left, and Next then loaded the page they were leaving.
      // See scripts/next-lost-request-patch.cjs.
      config.module.rules.push({
        test: require("./scripts/next-lost-request-patch.cjs").PAGE_REQUEST,
        use: [{ loader: require.resolve("./scripts/next-lost-request-loader.cjs") }],
      })
    }
    if (!isServer && !dev) {
      // These presentation-only modules declare components and have no import-time effects.
      config.module.rules.push({
        test: /[\\/]src[\\/]modules[\\/](design[\\/]|common[\\/]components[\\/]ui[\\/]).*\.[jt]sx?$/,
        sideEffects: false,
      })
      // The checkout's payment step (crypto and cards, off at launch) stays one file. Cut into shared pieces it is four, and
      // the loader that every page of the shop carries has to name each of them.
      const splittable = config.optimization.splitChunks.chunks
      config.optimization.splitChunks.chunks = (chunk) => chunk.name !== "pay" && splittable(chunk)
      // These primitives are already shared by the root shell and catalog clients.
      // One chunk removes duplicate module bodies without pulling in closed panels.
      config.optimization.splitChunks.cacheGroups.catalogPrimitives = {
        // Primitives the root, checkout or bare layouts render stay in one global chunk: Next merges
        // those layouts' client manifests with the (main) layout's, so a module they share must sit
        // in the same chunk for all of them. Other primitives stay with the pages that use them.
        test: (entry, { chunkGraph }) => isPrimitiveModule(entry) && isOuterShellModule(entry, chunkGraph),
        chunks: "all",
        minChunks: 2,
        minSize: 0,
        name: "catalog-framework",
        priority: 30,
        reuseExistingChunk: true,
      }
      // Keep the request guard shared when tiny client entries would duplicate it (unless only
      // (main) pages use it: then those pages keep it and other routes never download it).
      config.optimization.splitChunks.cacheGroups.requestGeneration = {
        test: (entry, { chunkGraph }) => isRequestGenerationModule(entry) && !isMainOnlyModule(entry, chunkGraph),
        chunks: "all",
        minChunks: 2,
        minSize: 0,
        name: "catalog-framework",
        priority: 31,
        reuseExistingChunk: true,
      }
      // Every route loads the root layout and the framework chunk, so compress the root layout's
      // own source with the framework. Extracting every use keeps page chunks from repeating it.
      config.optimization.splitChunks.cacheGroups.rootShell = {
        test: (entry, { chunkGraph }) => isRootShellModule(entry, chunkGraph),
        chunks: "all",
        name: "catalog-framework",
        priority: 29,
        enforce: true,
        reuseExistingChunk: true,
      }
      // The (main) shell is required on every catalog route. Compress its source in one
      // chunk instead of paying for separate gzip dictionaries in every page entry.
      // Select modules of the initial (main) layout that the root layout does not load,
      // that no checkout, bare or root-layout entry at the shared level holds (isOuterShellModule):
      // Next merges those layouts' client manifests with the (main) layout's, so moving only the
      // (main) copy of a module they share would make checkout and bare pages request this chunk.
      // Extract from (main)-only chunks so pages do not repeat the shell; checkout and bare pages
      // keep their own copies of anything else (their own manifest entries win for those).
      // Intent-only panels do not match.
      config.optimization.splitChunks.cacheGroups.catalogShell = {
        test: (entry, { chunkGraph }) => isMainShellModule(entry, chunkGraph) && !isOuterShellModule(entry, chunkGraph),
        chunks: isMainOnlyChunk,
        name: "catalog-shell",
        priority: 29,
        enforce: true,
        reuseExistingChunk: true,
      }
      // Store, category and brand pages all render the catalog browser and product cards. Compress
      // the code all three share in one chunk they alone require; any other page that uses some of
      // it (home, product, cart) keeps its own chunks, so nothing it did not load before is added.
      // Each listing page's own client manifest is merged last, so its mapping wins; no checkout,
      // bare or other page has these pages' route segments as ancestors.
      config.optimization.splitChunks.cacheGroups.catalogBrowse = {
        test: (entry, { chunkGraph }) => isCatalogBrowseModule(entry, chunkGraph),
        chunks: (chunk) => CATALOG_BROWSE_ENTRIES.includes(chunk.name),
        name: "catalog-browse",
        priority: 28,
        enforce: true,
        reuseExistingChunk: true,
      }
      // Compress the application framework together instead of repeating its dictionaries.
      config.optimization.splitChunks.cacheGroups.catalogFramework = {
        test: /[\\/]node_modules[\\/]next[\\/]dist[\\/]/,
        // A route's error page loads with the route: it uses the same copy.
        chunks: (chunk) => chunk.canBeInitial() && (chunk.name === "main-app" || /^app\/.*\/error$/.test(chunk.name) || [
          // The root and (main) not-found and loading boundaries render with every (main) page (the
          // chunks their client references map to load with it), so their next/link code must sit in
          // this global chunk rather than a copy in each boundary's own chunk.
          "app/layout", "app/not-found", "app/[countryCode]/layout", "app/[countryCode]/(main)/layout",
          "app/[countryCode]/(main)/not-found", "app/[countryCode]/(main)/loading",
          "app/[countryCode]/(main)/page", "app/[countryCode]/(main)/store/page",
          "app/[countryCode]/(main)/categories/[...category]/page",
          "app/[countryCode]/(main)/products/[handle]/page", "app/[countryCode]/(main)/search/page",
          "app/[countryCode]/(main)/brands/page", "app/[countryCode]/(main)/brands/[slug]/page",
          "app/[countryCode]/(main)/deals/page",
          // Every page loads this chunk, so the checkout must not bring the same next/link and next/dynamic along again.
          "app/[countryCode]/(checkout)/layout", "app/[countryCode]/(checkout)/not-found",
          "app/[countryCode]/(checkout)/checkout/page", "app/[countryCode]/(checkout)/checkout/return/page",
        ].includes(chunk.name)),
        name: "catalog-framework",
        priority: 100,
        enforce: true,
      }
    }
    return config
  },
  reactStrictMode: true,
  logging: {
    fetches: {
      fullUrl: true,
    },
  },
  eslint: {
    ignoreDuringBuilds: true,
  },
  typescript: {
    ignoreBuildErrors: true,
  },
  images: {
    // Product photos are 2-4 MB originals on the image CDN: resize them per
    // viewport and serve AVIF/WebP through /_next/image. Photo file names are
    // content-unique (a new upload is a new name), so the result may be cached
    // for a year (Cloudflare caches /_next/image at the edge; the service
    // worker keeps it on the device).
    formats: ["image/avif", "image/webp"],
    minimumCacheTTL: 31536000,
    deviceSizes: [360, 640, 828, 1080, 1440, 2048, 2560],
    imageSizes: [40, 56, 96, 150, 200, 256, 400],
    // Only this store's own image hosts; see image-hosts.js for why never a wildcard.
    remotePatterns: imageRemotePatterns(),
  },
}

module.exports = nextConfig
