import fs from "node:fs"
import path from "node:path"
import vm from "node:vm"

// Evaluate the real webpack callback without reading local environment or build state.
const loadConfig = () => {
  const context = {
    module: { exports: {} as any },
    __dirname: "/fixture/storefront",
    process: { env: {} },
    require: Object.assign(
      (name: string) => {
        if (name === "node:path") return path
        if (name === "./check-env-variables") return () => {}
        if (name === "./security-headers") return { securityHeaders: () => [] }
        if (name === "./cache-headers") return { cacheHeaderRules: () => [] }
        if (name === "./image-hosts") return { imageRemotePatterns: () => [] }
        if (name === "./src/lib/redirects/canonical-host") return { canonicalHostname: () => null }
        if (name === "./build-id") return { resolveBuildId: () => "fixture" }
        if (name === "./scripts/react-dom-replay-patch.cjs") return { CLIENT_BUILD: /react-dom-client/ }
        if (name === "./scripts/next-action-queue-patch.cjs") return { ACTION_QUEUE: /app-router-instance/ }
        if (name === "./scripts/next-lost-request-patch.cjs") return { PAGE_REQUEST: /fetch-server-response/ }
        throw new Error(`Unexpected config dependency: ${name}`)
      },
      {
        resolve: (name: string) => {
          if (name === "./scripts/react-dom-replay-loader.cjs") return "/fixture/storefront/scripts/react-dom-replay-loader.cjs"
          if (name === "./scripts/next-action-queue-loader.cjs") return "/fixture/storefront/scripts/next-action-queue-loader.cjs"
          if (name === "./scripts/next-lost-request-loader.cjs") return "/fixture/storefront/scripts/next-lost-request-loader.cjs"
          throw new Error(`Unexpected config resolve: ${name}`)
        },
      }
    ),
  }
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../next.config.js"), "utf8"), context)
  return context.module.exports
}

const webpackConfig = () => ({ module: { rules: [] }, optimization: { splitChunks: { cacheGroups: {} as any } } })
const groups = () => {
  const config = webpackConfig()
  loadConfig().webpack(config, { isServer: false, dev: false })
  return config.optimization.splitChunks.cacheGroups
}

// A minimal webpack chunk graph: entrypoints (initial groups) and lazy groups below them.
type Group = { name?: string; isInitial: () => boolean; parentsIterable: Group[] }
const entry = (name: string, dependsOn: Group[] = []): Group => ({ name, isInitial: () => true, parentsIterable: dependsOn })
const lazy = (...parents: Group[]): Group => ({ isInitial: () => false, parentsIterable: parents })
const chunkOf = (group: Group) => ({ name: group.name, canBeInitial: () => group.isInitial(), groupsIterable: [group] })

// Next makes every client entry depend on its shared app runtime.
const mainApp = entry("main-app")
const E = {
  root: entry("app/layout", [mainApp]),
  main: entry("app/[countryCode]/(main)/layout", [mainApp]),
  store: entry("app/[countryCode]/(main)/store/page", [mainApp]),
  category: entry("app/[countryCode]/(main)/categories/[...category]/page", [mainApp]),
  brand: entry("app/[countryCode]/(main)/brands/[slug]/page", [mainApp]),
  brandError: entry("app/[countryCode]/(main)/brands/[slug]/error", [mainApp]),
  lastError: entry("app/global-error", [mainApp]),
  home: entry("app/[countryCode]/(main)/page", [mainApp]),
  cart: entry("app/[countryCode]/(main)/cart/page", [mainApp]),
  checkoutLayout: entry("app/[countryCode]/(checkout)/layout", [mainApp]),
  checkout: entry("app/[countryCode]/(checkout)/checkout/page", [mainApp]),
  bareLayout: entry("app/[countryCode]/(bare)/layout", [mainApp]),
  unsubscribe: entry("app/[countryCode]/(bare)/unsubscribe/page", [mainApp]),
}
const NOT_MAIN = [mainApp, E.root, E.checkoutLayout, E.checkout, E.bareLayout, E.unsubscribe]

const moduleIn = (file: string, ...owners: Group[]) => [
  { nameForCondition: () => file, identifier: () => file },
  { chunkGraph: { getModuleChunksIterable: () => owners.map(chunkOf) } },
] as const
const SHELL_FILE = "/fixture/storefront/src/lib/context/shell-context.tsx"
const BAG_FILE = "/fixture/storefront/src/lib/context/bag-context.tsx"

// Every cache group whose chunk can be required by a checkout, bare or root-layout chunk.
const groupsReachableOutsideMain = (all: Record<string, any>) =>
  Object.entries(all).filter(([, g]) => g.chunks === "all" ||
    (typeof g.chunks === "function" && NOT_MAIN.some((e) => g.chunks(chunkOf(e))) ))

it("keeps the (main) shell in a chunk that checkout, bare and root-layout chunks never require", () => {
  const all = groups()
  const shell = all.catalogShell
  expect(shell.enforce).toBe(true)
  for (const e of NOT_MAIN) expect(shell.chunks(chunkOf(e))).toBe(false)
  // A lazy chunk that checkout or the root layout can load is not (main)-only either.
  expect(shell.chunks(chunkOf(lazy(E.checkout)))).toBe(false)
  expect(shell.chunks(chunkOf(lazy(E.root)))).toBe(false)
  expect(shell.chunks(chunkOf(lazy(E.main, E.checkout)))).toBe(false)
  expect(shell.chunks(chunkOf(lazy(lazy(E.unsubscribe))))).toBe(false)
  // (main) layout, pages and their lazy chunks: extract every use so pages do not repeat the shell.
  for (const e of [E.main, E.store, E.brand, E.cart]) expect(shell.chunks(chunkOf(e))).toBe(true)
  expect(shell.chunks(chunkOf(lazy(E.main)))).toBe(true)
  expect(shell.chunks(chunkOf(lazy(lazy(E.brand, E.cart))))).toBe(true)
  // No group that can serve a non-(main) route writes into the shell's chunk.
  for (const [key, g] of groupsReachableOutsideMain(all)) {
    expect([key, g.name]).not.toEqual([key, shell.name])
    expect(g.name).not.toBe(all.catalogBrowse.name)
  }
})

it("selects only modules the (main) layout renders and the root layout does not", () => {
  const { catalogShell: shell } = groups()
  expect(shell.test(...moduleIn(SHELL_FILE, E.main))).toBe(true)
  // A checkout or bare PAGE keeps its own copy (its own manifest entry wins for it).
  expect(shell.test(...moduleIn(BAG_FILE, E.main, E.store, E.checkout))).toBe(true)
  // A module the checkout or bare LAYOUT also references shares Next's merged manifest level with the
  // (main) layout: moving only the (main) copy would send those routes to the (main) chunk.
  expect(shell.test(...moduleIn(SHELL_FILE, E.main, E.bareLayout))).toBe(false)
  expect(shell.test(...moduleIn(SHELL_FILE, E.main, lazy(E.checkoutLayout)))).toBe(false)
  // Root-layout code (age gate) belongs to every route: never in the (main) shell.
  expect(shell.test(...moduleIn("/fixture/storefront/src/modules/layout/components/age-gate/index.tsx", E.root, E.main))).toBe(false)
  // Page-only code, lazy-only code and framework code stay out.
  expect(shell.test(...moduleIn(SHELL_FILE, E.brand))).toBe(false)
  expect(shell.test(...moduleIn(SHELL_FILE, lazy(E.main)))).toBe(false)
  expect(shell.test(...moduleIn("/fixture/node_modules/next/dist/client/app-dir/link.js", E.main))).toBe(false)
  expect(shell.test(...moduleIn("/fixture/storefront/src/styles/original/shell.css", E.main))).toBe(false)
})

it("never sends (main)-only modules to a chunk checkout or bare routes require", () => {
  const all = groups()
  // A module only (main) routes load, matched by any rule: only (main)-only groups may take it.
  const mainOnly = [
    moduleIn(SHELL_FILE, E.main, E.brand),
    moduleIn(BAG_FILE, E.main, lazy(E.main)),
    moduleIn("/fixture/storefront/src/lib/util/money.ts", E.store, E.cart),
    moduleIn("/fixture/storefront/src/lib/hooks/use-request-generation.ts", E.brand, E.cart),
    moduleIn("/fixture/storefront/src/modules/design/components/action-button.tsx", E.main, E.home),
  ]
  for (const [key, g] of groupsReachableOutsideMain(all)) {
    for (const args of mainOnly) {
      const test = typeof g.test === "function" ? g.test(...args) : g.test?.test?.(args[0].nameForCondition())
      expect([key, Boolean(test)]).toEqual([key, false])
    }
  }
})

it("keeps root-layout code in the chunk every route already loads", () => {
  const all = groups()
  expect(all.rootShell.name).toBe(all.catalogFramework.name)
  expect(all.rootShell.test(...moduleIn("/fixture/storefront/src/modules/layout/components/age-gate/index.tsx", E.root))).toBe(true)
  expect(all.rootShell.test(...moduleIn(SHELL_FILE, E.main))).toBe(false)
  // A primitive the root layout uses stays global; one only pages use does not.
  expect(all.catalogPrimitives.test(...moduleIn("/fixture/storefront/src/lib/hooks/use-age-ok.ts", E.root, E.main))).toBe(true)
  expect(all.catalogPrimitives.test(...moduleIn("/fixture/storefront/src/lib/hooks/use-age-ok.ts", E.main, E.checkout))).toBe(false)
  // Primitives the checkout or bare layouts render stay global like the root layout's.
  const link = "/fixture/storefront/src/modules/common/components/localized-client-link/index.tsx"
  expect(all.catalogPrimitives.test(...moduleIn(link, E.main, E.bareLayout))).toBe(true)
  expect(all.catalogPrimitives.test(...moduleIn(link, E.main, E.checkoutLayout))).toBe(true)
})

it("keeps one copy of what the error pages need, because they load with every page", () => {
  const all = groups()
  expect(all.rootShell.test(...moduleIn("/fixture/storefront/src/app/global-error.tsx", E.lastError))).toBe(true)
  expect(all.rootShell.test(...moduleIn("/fixture/storefront/src/modules/common/components/catalog-read-error/index.tsx", E.lastError, E.brandError))).toBe(true)
  // A route keeps the few lines of its own error page. Checkout and bare pages stay as they are.
  expect(all.rootShell.test(...moduleIn("/fixture/storefront/src/app/[countryCode]/(main)/brands/[slug]/error.tsx", E.brandError))).toBe(false)
  expect(all.catalogFramework.chunks(chunkOf(E.brandError))).toBe(true)
  expect(all.catalogFramework.chunks(chunkOf(E.unsubscribe))).toBe(false)
})

it("shares listing code only between the store, category and brand pages", () => {
  const { catalogBrowse: browse } = groups()
  expect(browse.enforce).toBe(true)
  for (const e of [E.store, E.category, E.brand]) expect(browse.chunks(chunkOf(e))).toBe(true)
  for (const e of [E.home, E.cart, E.main, ...NOT_MAIN]) expect(browse.chunks(chunkOf(e))).toBe(false)
  const card = "/fixture/storefront/src/modules/products/components/product-tile/index.tsx"
  expect(browse.test(...moduleIn(card, E.store, E.category, E.brand, E.home))).toBe(true)
  // Code only some listing pages use would make the others download it.
  expect(browse.test(...moduleIn(card, E.store, E.brand))).toBe(false)
  expect(browse.test(...moduleIn("/fixture/storefront/src/x.css", E.store, E.category, E.brand))).toBe(false)
})

it.each([{ isServer: true, dev: false }, { isServer: false, dev: true }])(
  "leaves server and development chunking alone: %j",
  (mode) => {
    const config = webpackConfig()
    loadConfig().webpack(config, mode)
    expect(config.optimization.splitChunks.cacheGroups.catalogShell).toBeUndefined()
    expect(config.optimization.splitChunks.cacheGroups.catalogBrowse).toBeUndefined()
  },
)
