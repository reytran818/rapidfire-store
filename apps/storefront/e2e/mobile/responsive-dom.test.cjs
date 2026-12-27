const { test, before, after } = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")
const Module = require("node:module")
const ts = require("typescript")
const React = require("react")
const { renderToStaticMarkup } = require("react-dom/server")
const { chromium } = require("@playwright/test")

// Render the production component trees. Stub data and unrelated presentation,
// retaining ProductDetail, AddToBagButton, Item, CartItemSelect and DeleteButton.
const source = path.resolve(__dirname, "../../src")
const h = React.createElement
let quantity = 0
const clx = (...values) => values.flatMap((value) => typeof value === "string" ? value :
  Object.entries(value || {}).filter(([, enabled]) => enabled).map(([key]) => key)).join(" ")
const element = (tag) => ({ children, ...props }) => h(tag, props, children)
const empty = () => null
// Every other module of the shop: its components show nothing, its functions give nothing.
const nothing = new Proxy({ __esModule: true, default: empty }, { get: (known, name) => name in known ? known[name] : empty })
const stubs = {
  "next/dynamic": { __esModule: true, default: () => empty },
  "next/navigation": { useParams: () => ({ countryCode: "us" }) },
  "@lib/context/bag-context": { useBag: () => ({
    quantityOf: () => quantity,
    ordinaryLimit: (_id, stock) => stock ?? Infinity,
    isBusy: () => false,
  }) },
  "@lib/util/format-price": { formatPrice: () => "$10.00" },
  "@lib/util/bundle-line": { bundleOf: () => null },
  "@lib/data/recently-viewed": { recordRecentlyViewed: empty },
  "@lib/tracking/track": { track: empty },
  "@lib/bag/actions": {},
  "@lib/revalidation/route-refresh": { useRouteRefresh: () => empty },
  "@modules/cart/components/cart-updating": { useCartUpdating: () => ({ begin: empty, end: empty }) },
  "@medusajs/icons": { Spinner: empty, Trash: empty },
  "@modules/common/components/ui": {
    clx, Text: element("p"), IconBadge: element("div"),
    Table: { Row: element("tr"), Cell: element("td") },
  },
  "@modules/design": { PlusIcon: empty },
  "@modules/design/components/badge": { __esModule: true, default: empty, productBadges: () => [] },
}
const realComponents = new Set([
  "@modules/products/components/product-detail", "@modules/bag/components/add-to-bag-button",
  "@modules/cart/components/item", "@modules/cart/components/cart-item-select",
  "@modules/common/components/delete-button", "@modules/layout/components/measured-block",
])
function load(filename) {
  const loaded = new Module(filename, module)
  loaded.filename = filename
  loaded.paths = Module._nodeModulePaths(__dirname)
  loaded.require = (name) => {
    if (name === "react") return { ...React, useLayoutEffect: React.useEffect }
    if (stubs[name]) return stubs[name]
    if (realComponents.has(name)) return load(path.join(source, name.replace("@modules/", "modules/"), "index.tsx"))
    if (name.startsWith("@modules/") || (name.startsWith("./") && filename.endsWith(".tsx"))) return nothing
    if (name.startsWith("@lib/")) return load(path.join(source, `${name.slice(1)}.ts`))
    return require(name)
  }
  loaded._compile(ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  }).outputText, filename)
  return loaded.exports
}
stubs["@modules/design"].Stepper = load(path.join(source, "modules/design/components/stepper.tsx")).default
const checks = load(path.join(__dirname, "checks.ts"))
const ProductDetail = load(path.join(source, "modules/products/components/product-detail/index.tsx")).default
const Item = load(path.join(source, "modules/cart/components/item/index.tsx")).default
const product = {
  id: "fixture", title: "Catalog fixture", currency: "usd", images: [], brands: [], effects: [],
  terpenes: [], flavors: [], stats: [], lab: {},
  variants: [{ id: "size", title: "Size", label: "Size", price: 10, purchasable: true, stock: 10 }],
}
const item = { id: "line", product_title: "Catalog fixture", title: "Catalog fixture", quantity: 1 }

// Without the lane's Chrome (npm run verify) the tests are skipped, but the components above still have to load: this file
// had not loaded since 2026-12-02, and nobody noticed because nothing ran it.
const skip = process.env.LANE_CHROME_PORT ? false : "needs the lane's Chrome (LANE_CHROME_PORT)"
let browser
before(async () => {
  if (skip) return
  // Only the lane's existing Chrome is used; these tests never start services or read env files.
  const port = Number(process.env.LANE_CHROME_PORT)
  assert.ok(Number.isInteger(port) && port >= 12000 && port <= 12999, "Supply the lane Chrome debugging port")
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`)
})
after(async () => { await browser?.close() })

async function fixture(width, run) {
  const context = await browser.newContext({ viewport: { width, height: 900 } })
  const page = await context.newPage()
  try {
    await run(page)
  } finally {
    await context.close()
  }
}
function productMarkup(mode, count = 0) {
  quantity = count
  const detail = h(ProductDetail, { product, mode })
  return mode === "page" ? h("div", { className: "content-container" }, detail) :
    h("div", { "data-testid": "product-modal", role: "dialog", "aria-label": "Product" }, detail)
}
function cartMarkup() {
  return h("div", { "data-testid": "cart-container" },
    h("table", null, h("tbody", null, h(Item, { item, currencyCode: "usd" }))),
    h("p", { "data-testid": "cart-subtotal" }, "$10.00"),
    h("p", { "data-testid": "cart-total", "data-value": "10" }, "$10.00"),
    h("a", { "data-testid": "checkout-button", href: "/us/checkout" }, "Checkout"))
}
async function show(page, markup) {
  // The responsive visibility rules use the production breakpoint configuration.
  const screens = require("../../tailwind.config.js").theme.extend.screens
  await page.setContent(`<!doctype html><html lang="en"><head><title>Responsive regression</title>
    <style>input,select,textarea{font-size:16px}.hidden{display:none}
    @media(min-width:${screens.small}){.small\\:block{display:block}.small\\:hidden{display:none}}
    @media(min-width:${screens.desktop}){.desktop\\:hidden{display:none}.desktop\\:table-cell{display:table-cell}}</style>
    </head><body><a data-testid="nav-store-link" href="/us">Menu</a><main>${renderToStaticMarkup(markup)}</main></body></html>`)
}

// No theme here: the page below has no colours, only the rules that show and hide.
for (const width of [375, 1440]) {
  for (const mode of ["page", "modal"]) for (const count of [0, 1]) {
    test(`product ${mode} readiness accepts the rendered ${count ? "stepper" : "add control"} at ${width}`, { skip }, async () => {
      await fixture(width, async (page) => {
        await show(page, productMarkup(mode, count))
        const ready = mode === "page" ? "product-container" : "product-modal"
        // Stop after readiness: this regression concerns selectors, not fixture styling or axe.
        const sentinel = new Error("readiness complete")
        const proxy = new Proxy(page, { get(target, key) {
          if (key === "goto") return async () => {}
          if (key === "locator") return () => { throw sentinel }
          return typeof target[key] === "function" ? target[key].bind(target) : target[key]
        } })
        await assert.rejects(checks.checkLayoutState(proxy, { route: "/us/products/fixture", ready }), (error) => error === sentinel)
      })
    })
  }
  test(`populated cart uses visible responsive controls and the real delete button at ${width}`, { skip }, async () => {
    await fixture(width, async (page) => {
      let added = false
      const sentinel = new Error("cart controls complete")
      const proxy = new Proxy(page, { get(target, key) {
        if (key === "goto") return async (route) => {
          if (route.includes("/products/")) {
            await show(page, productMarkup("page"))
            await page.exposeFunction("fixtureAdd", async () => {
              added = true
              await show(page, productMarkup("page", 1))
            })
            await page.getByTestId("add-product-button").evaluateAll((buttons) => buttons.forEach((button) => {
              button.addEventListener("click", () => window.fixtureAdd())
            }))
          } else {
            assert.ok(added, "the visible product control must be clicked before cart navigation")
            await show(page, cartMarkup())
            // The narrow and the wide layout bring their own controls, and one of the two is always hidden.
            for (const id of ["product-select-button", "product-delete-button"]) assert.equal(await page.getByTestId(id).count(), 2)
          }
        }
        if (key === "locator") return () => { throw sentinel }
        return typeof target[key] === "function" ? target[key].bind(target) : target[key]
      } })
      await assert.rejects(checks.checkLayoutState(proxy, {
        route: "/us/cart", ready: "cart-container", cart: "populated", product: "/us/products/fixture",
      }), (error) => error === sentinel)
    })
  })
}
