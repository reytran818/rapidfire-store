const { test } = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")
const Module = require("node:module")
const ts = require("typescript")

function load(file, playwright) {
  const filename = path.join(__dirname, file)
  const loaded = new Module(filename, module)
  loaded.filename = filename
  loaded.paths = Module._nodeModulePaths(__dirname)
  if (playwright) loaded.require = (name) => name === "@playwright/test" ? playwright : module.require(name)
  loaded._compile(ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true },
  }).outputText, filename)
  return loaded.exports
}

// Only test configuration variables are supplied, never application or database variables.
process.env.LANE_STOREFRONT_PORT = "12031"
process.env.LANE_OUT = require("node:os").tmpdir()
const checks = load("checks.ts")

test("the matrix includes Chromium at 375 and short WebKit in both themes", () => {
  const { projects } = load("playwright.config.ts").default
  for (const colorScheme of ["light", "dark"]) {
    assert.ok(projects.some(({ use }) => use.browserName === "chromium" && use.viewport.width === 375 && use.colorScheme === colorScheme))
    assert.ok(projects.some(({ use }) => use.browserName === "webkit" && use.viewport.width <= 375 && use.viewport.height <= 667 && use.colorScheme === colorScheme))
    assert.ok(projects.some(({ use }) => use.viewport.width === 390 && use.colorScheme === colorScheme))
    assert.ok(projects.some(({ use }) => use.viewport.width === 1440 && use.colorScheme === colorScheme))
  }
  const layout = fs.readFileSync(path.join(__dirname, "layout.spec.ts"), "utf8")
  assert.doesNotMatch(layout, /setViewportSize/, "the layout run must preserve each project's viewport")
})

test("every required surface has a readiness assertion, including open sheets", () => {
  const states = checks.layoutStates("/us/products/fixture", "/us/order/fixture/confirmed")
  for (const [route, ready, open] of [
    ["/us/cart", "cart-container"],
    ["/us/deals", "deal-builder", "deal-toggle"],
    ["/us/order/fixture/confirmed", "order-complete-container"],
    ["/us", "product-modal", "product-link"],
  ]) assert.ok(states.some((state) => state.route === route && state.ready === ready && state.open === open))
  const layout = fs.readFileSync(path.join(__dirname, "layout.spec.ts"), "utf8")
  assert.match(layout, /layoutStates\(/)
  assert.match(layout, /checkLayoutState\(page, state/)
})

const rect = (top, bottom, left = 8, right = 367) => ({ top, bottom, left, right })
const geometry = () => ({
  bar: rect(530, 584), tabs: rect(592, 667, 0, 375), account: rect(592, 644, 300, 375),
  viewport: rect(0, 667, 0, 375), textFits: true, contentPadding: 137,
})

test("compact cart accepts visible separated bars and a scrolled visual viewport", () => {
  checks.assertCompactCartGeometry(geometry())
  const shifted = geometry()
  for (const key of ["bar", "tabs", "account", "viewport"]) {
    shifted[key].top += 100
    shifted[key].bottom += 100
  }
  checks.assertCompactCartGeometry(shifted)
})

for (const [name, mutate] of [
  ["mini-cart below viewport", (g) => { g.bar = rect(700, 754) }],
  ["mini-cart above viewport", (g) => { g.bar = rect(-10, 44) }],
  ["Account below viewport", (g) => { g.account = rect(650, 702) }],
  ["tabs below viewport", (g) => { g.tabs.bottom = 700 }],
  ["tabs above viewport", (g) => { g.tabs.top = -1 }],
  ["Account above viewport", (g) => { g.account = rect(-1, 51) }],
  ["mini-cart overlaps tabs", (g) => { g.bar = rect(550, 604) }],
  ["Account overlaps mini-cart", (g) => { g.account = rect(570, 622) }],
  ["keyboard shrinks visual viewport", (g) => { g.viewport.bottom = 400 }],
  ["insufficient reserved space", (g) => { g.contentPadding = 100 }],
]) test(`compact cart rejects ${name}`, () => {
  const value = geometry()
  mutate(value)
  assert.throws(() => checks.assertCompactCartGeometry(value), /expect\(/)
})


const purchaseControls = "[data-testid=\"add-product-button\"], [data-testid=\"stepper-quantity\"]"

function surfaceHarness(missing = [], requireOpen = false) {
  const events = []
  let opened = false
  const absent = new Set(missing)
  const realExpect = require("@playwright/test").expect
  const harness = load("checks.ts", {
    expect: (value) => value?.isLocator === true ? {
      toBeVisible: async () => {
        events.push(`visible:${value.id}`)
        assert.ok(!absent.has(value.id), `missing ${value.id}`)
      },
      toBeHidden: async () => { events.push(`hidden:${value.id}`) },
      toBeEnabled: async () => {
        events.push(`enabled:${value.id}`)
        assert.ok(!absent.has(value.id), `disabled ${value.id}`)
      },
      toHaveAttribute: async () => {},
      toHaveText: async () => { events.push(`text:${value.id}`) },
    } : value?.page ? { toHaveTitle: async () => {} } : realExpect(value),
  })
  const locator = (id) => ({
    isLocator: true, id,
    first() { return this },
    last() { return this },
    filter() { return this },
    getByTestId(child) { return locator(`${id}/${child}`) },
    getByRole(role, options) { return locator(`${id}/${role}:${options.name.source}`) },
    locator(child) { return locator(`${id}/${child}`) },
    click: async () => {
      opened = true
      events.push(`click:${id}`)
    },
  })
  const page = {
    page: true,
    goto: async (route) => {
      opened = false
      events.push(`goto:${route}`)
    },
    getByTestId: locator,
    locator: () => ({ all: async () => [] }),
    addScriptTag: async () => {},
    evaluate: async (fn) => {
      if (requireOpen) assert.equal(opened, true, "layout and axe must inspect the open sheet")
      if (String(fn).includes("axe.run")) {
        events.push("axe")
        return []
      }
      events.push("layout")
      return true
    },
  }
  return { harness, page, events, isOpen: () => opened }
}

const states = () => checks.layoutStates("/us/products/fixture", "/us/order/fixture/confirmed")

for (const ready of ["product-modal", "product-container"]) {
  for (const [shell, missing] of [
    ["loading", ["product-title", "product-options", purchaseControls]],
    ["unavailable", ["product-options", purchaseControls]],
    ["missing controls", [purchaseControls]],
  ]) test(`${ready} rejects ${shell} before layout and axe`, async () => {
    const { harness, page, events } = surfaceHarness(missing.map((id) => `${ready}/${ready === "product-container" && id === purchaseControls ? "../" : ""}${id}`))
    const state = states().find((state) => state.ready === ready)
    await assert.rejects(() => harness.checkLayoutState(page, state), /missing|disabled/)
    assert.ok(!events.includes("layout") && !events.includes("axe"))
  })
}

for (const [shell, missing] of [
  ["loading", ["deal-builder/deal-products"]],
  ["load error", ["deal-builder/deal-products"]],
  ["empty list", ["deal-builder/deal-products/deal-product"]],
  ["missing row controls", ["deal-builder/deal-products/deal-product/deal-product-add"]],
]) test(`deal builder rejects ${shell} before layout and axe`, async () => {
  const { harness, page, events } = surfaceHarness(missing)
  await assert.rejects(() => harness.checkLayoutState(page, states().find((state) => state.ready === "deal-builder")), /missing|disabled/)
  assert.ok(!events.includes("layout") && !events.includes("axe"))
})

test("surface checks inspect loaded content while each required sheet remains open", async () => {
  for (const state of states().filter((state) => state.open)) {
    const { harness, page, events, isOpen } = surfaceHarness([], true)
    await harness.checkLayoutState(page, state)
    assert.equal(isOpen(), true)
    const content = state.ready === "product-modal" ? `product-modal/${purchaseControls}` : "deal-builder/deal-products/deal-product/deal-product-add"
    assert.ok(events.indexOf(`visible:${content}`) < events.indexOf("layout"))
    assert.ok(events.indexOf(`visible:${content}`) >= 0)
    assert.ok(events.indexOf("layout") < events.indexOf("axe"))
  }
})

test("cart matrix retains empty state and populates through UI before checking a full cart", async () => {
  const carts = states().filter((state) => state.route === "/us/cart")
  assert.deepEqual(carts.map((state) => state.cart), ["empty", "populated"])
  const empty = surfaceHarness()
  await empty.harness.checkLayoutState(empty.page, carts[0])
  assert.ok(empty.events.includes("visible:cart-container/empty-cart-message"))
  assert.ok(!empty.events.some((event) => event.startsWith("click:")))
  const full = surfaceHarness()
  await full.harness.checkLayoutState(full.page, carts[1])
  const add = full.events.indexOf("click:product-container/../add-product-button")
  assert.ok(add >= 0 && add < full.events.indexOf("goto:/us/cart"))
  const quantity = full.events.indexOf("text:product-container/../stepper-quantity")
  const settled = full.events.indexOf('visible:product-container/../[role="group"][aria-label^="Quantity of "]:not([aria-busy="true"])')
  assert.ok(add < quantity && quantity < settled && settled < full.events.indexOf("goto:/us/cart"))
  for (const id of ["product-row", "cart-subtotal", "cart-total", "checkout-button"]) {
    assert.ok(full.events.includes(`visible:cart-container/${id}`))
  }
})

for (const id of ["product-row", "product-row/product-select-button", "product-row/button:^Remove .+ from bag$", "cart-subtotal", "cart-total", "checkout-button"]) {
  test(`populated cart rejects missing ${id} before layout and axe`, async () => {
    const { harness, page, events } = surfaceHarness([`cart-container/${id}`])
    const state = states().find((state) => state.cart === "populated")
    assert.ok(state, "matrix must include a populated cart")
    await assert.rejects(() => harness.checkLayoutState(page, state), /missing|disabled/)
    assert.ok(!events.includes("layout") && !events.includes("axe"))
  })
}

test("the page helper applies geometry rejection rather than visibility alone", async () => {
  const realExpect = require("@playwright/test").expect
  const harness = load("checks.ts", {
    expect: (value) => value?.locator === true ? { toBeVisible: async () => {} } : realExpect(value),
  })
  const value = geometry()
  const page = {
    getByTestId: () => ({ locator: true }),
    evaluate: async () => value,
  }
  await harness.checkCompactCart(page)
  value.bar = rect(700, 754)
  await assert.rejects(() => harness.checkCompactCart(page), /expect\(/)
})
