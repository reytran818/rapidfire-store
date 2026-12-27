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

test("the first field test runs once in each browser", () => {
  const { projects } = load("playwright.config.ts").default
  // It picks its projects by name. A new name would skip it in that browser, and the run would stay green.
  const [, names] = fs.readFileSync(path.join(__dirname, "first-field.spec.ts"), "utf8").match(/!\/(.+)\/\.test\(project\.name\)/)
  const runs = projects.filter(({ name, testMatch }) => new RegExp(names).test(name) && !testMatch)
  assert.deepEqual(runs.map(({ use }) => use.browserName).sort(), ["chromium", "webkit"])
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

const rect = (top, bottom, left, right) => ({ top, bottom, left, right })
const geometry = () => ({
  bar: rect(610, 667, 0, 375), tabs: [0, 1, 2, 3].map((n) => rect(611, 667, n * 93.75, (n + 1) * 93.75)),
  viewport: rect(0, 667, 0, 375), textFits: true, contentPadding: 73,
})

test("the tab bar check accepts four tabs at the bottom and a scrolled visual viewport", () => {
  checks.assertTabBarGeometry(geometry())
  const shifted = geometry()
  for (const box of [shifted.bar, shifted.viewport, ...shifted.tabs]) {
    box.top += 100
    box.bottom += 100
  }
  checks.assertTabBarGeometry(shifted)
})

for (const [name, mutate] of [
  ["a bar below the viewport", (g) => { g.bar.bottom = 700 }],
  ["a bar above the viewport", (g) => { g.bar.top = -1 }],
  ["a tab below the viewport", (g) => { g.tabs[3].bottom = 702 }],
  ["a tab outside the bar", (g) => { g.tabs[2].top = 600 }],
  ["a tab past the right edge", (g) => { g.tabs[3].right = 380 }],
  ["a missing tab", (g) => { g.tabs.pop() }],
  ["overlapping tabs", (g) => { g.tabs[2].left = 180 }],
  ["a tab too narrow to touch", (g) => { g.tabs[1].right = g.tabs[1].left + 40 }],
  ["a tab too low to touch", (g) => { g.tabs[2].top = 630 }],
  ["a cut label", (g) => { g.textFits = false }],
  ["a keyboard over the bar", (g) => { g.viewport.bottom = 400 }],
  ["page content behind the bar", (g) => { g.contentPadding = 40 }],
]) test(`the tab bar check rejects ${name}`, () => {
  const value = geometry()
  mutate(value)
  assert.throws(() => checks.assertTabBarGeometry(value), /expect\(/)
})

test("a page is opened again only when another navigation interrupted it", async () => {
  const opens = async (errors) => {
    const seen = []
    const page = {
      addInitScript: async () => {}, on: () => {}, waitForLoadState: async () => {},
      goto: async (route, options) => {
        assert.deepEqual([route, options], ["/us", { waitUntil: "commit" }])
        seen.push(route)
        const message = errors.shift()
        if (message) throw new Error(message)
        return "response"
      },
    }
    await load("../watch-page.ts").watchPage(page)
    return { result: await page.goto("/us", { waitUntil: "commit" }).catch((error) => error.message), count: seen.length }
  }
  const interrupted = "page.goto: Navigation to \"/us\" is interrupted by another navigation to \"/us?\""
  assert.deepEqual(await opens([]), { result: "response", count: 1 })
  assert.deepEqual(await opens([interrupted]), { result: "response", count: 2 })
  assert.deepEqual(await opens([interrupted, interrupted, interrupted]), { result: interrupted, count: 3 })
  assert.deepEqual(await opens(["page.goto: net::ERR_CONNECTION_REFUSED"]), { result: "page.goto: net::ERR_CONNECTION_REFUSED", count: 1 })
})

test("a script error fails a test, but not a request or a file Safari cut off because the page was left", async () => {
  const listeners = {}, reports = {}
  let start
  await load("../watch-page.ts").watchPage({ goto: async () => {}, addInitScript: async (fn) => { start = fn }, on: (name, fn) => { reports[name] = fn } })
  let now = 1000
  const looks = [], clock = performance.now
  let heading
  const stubs = {
    document: {
      createElement: () => ({}), addEventListener() {}, head: { append() {} }, body: { innerText: "" },
      querySelector: (selector) => heading && selector.includes(heading.surface) ? { textContent: heading.text } : null,
    },
    addEventListener: (name, fn) => { (listeners[name] ??= []).push(fn) },
    HTMLLinkElement: class {}, HTMLScriptElement: class {},
  }
  const later = globalThis.setTimeout
  Object.assign(globalThis, stubs, { setTimeout: (fn) => { looks.push(fn) } })
  performance.now = () => now
  try {
    start()
    const ignored = (name, error) => {
      let prevented = false
      for (const fn of listeners[name]) fn({ error, reason: error, preventDefault: () => { prevented = true } })
      return prevented
    }
    const seen = (message) => ["error", "unhandledrejection"].map((name) => ignored(name, new TypeError(message)))
    const link = Object.assign(new HTMLLinkElement(), { href: "/layout.css" })
    const file = () => ignored("unhandledrejection", Object.defineProperty(new Event("error"), "target", { value: link }))
    assert.deepEqual(seen("Load failed"), [false, false], "a failed request on a page that stays")
    assert.throws(file, /not loaded: \/layout\.css/, "a file missing on a page that stays")
    listeners.beforeunload[0]()
    assert.deepEqual(seen("Load failed"), [true, true], "a request cut off by leaving")
    assert.equal(file(), true, "a file cut off by leaving")
    assert.deepEqual(seen("undefined is not a function"), [false, false], "a mistake while leaving")
    // The part of the page that failed has the shop's error page in its place: it must not be on the screen.
    assert.equal(looks.length, 1)
    assert.doesNotThrow(looks[0], "an empty error page")
    for (const [surface, text] of [
      ["catalog-read-error", "Deals didn’t load"],
      ["server-error-page", "This page didn’t load"],
    ]) {
      heading = { surface, text }
      document.body.innerText = ""
      assert.doesNotThrow(looks[0], "a hidden error page")
      document.body.innerText = `${text}\nTry again`
      assert.throws(looks[0], { message: `a visitor who leaves the page reads: ${text}` })
    }
    heading = undefined
    document.body.innerText = "Application error: a client-side exception has occurred while loading shop"
    assert.throws(looks[0], /a visitor who leaves the page reads: Application error/)
    document.body.innerText = "This product didn’t load"
    assert.doesNotThrow(looks[0], "words of the shop itself")
    now += 5000
    assert.deepEqual(seen("Load failed"), [false, false], "a page that is still there after 5 seconds was not left")
  } finally {
    for (const name of Object.keys(stubs)) delete globalThis[name]
    globalThis.setTimeout = later
    performance.now = clock
  }
  assert.equal(typeof reports.pageerror, "function")
})

const purchaseControls = "[data-testid=\"add-product-button\"], [data-testid=\"stepper-quantity\"]"

function surfaceHarness(missing = [], requireOpen = false) {
  const events = []
  let opened = false
  const absent = new Set(missing)
  const realExpect = require("@playwright/test").expect
  // React puts its props on a link when its script has arrived: here from the second look on.
  let looks = 0
  const poll = (read) => ({ toBe: async (wanted) => { while ((await read()) !== wanted) assert.ok(looks < 9, "never awake") } })
  const harness = load("checks.ts", {
    expect: Object.assign((value) => value?.isLocator === true ? {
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
    } : value?.page ? { toHaveTitle: async () => {} } : realExpect(value), { poll }),
  })
  const locator = (id) => ({
    isLocator: true, id,
    first() { return this },
    last() { return this },
    filter() { return this },
    getByTestId(child) { return locator(`${id}/${child}`) },
    getByRole(role, options) { return locator(`${id}/${role}:${options.name.source}`) },
    locator(child) { return locator(`${id}/${child}`) },
    evaluate: async (fn) => {
      const awake = fn(++looks > 1 ? { "__reactProps$1": {} } : {})
      if (awake) events.push(`awake:${id}`)
      return awake
    },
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
    viewportSize: () => ({ width: 390, height: 844 }),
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
  ["missing row controls", ["deal-builder/deal-products/deal-product/stepper-increase"]],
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
    assert.equal(events.indexOf(`click:${state.open}`), events.indexOf(`awake:${state.open}`) + 1)
    const content = state.ready === "product-modal" ? `product-modal/${purchaseControls}` : "deal-builder/deal-products/deal-product/stepper-increase"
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

for (const id of ["product-row", "product-row/product-select-button", "product-row/button:^Remove .+ from cart$", "cart-subtotal", "cart-total", "checkout-button"]) {
  test(`populated cart rejects missing ${id} before layout and axe`, async () => {
    const { harness, page, events } = surfaceHarness([`cart-container/${id}`])
    const state = states().find((state) => state.cart === "populated")
    assert.ok(state, "matrix must include a populated cart")
    await assert.rejects(() => harness.checkLayoutState(page, state), /missing|disabled/)
    assert.ok(!events.includes("layout") && !events.includes("axe"))
  })
}

test("fields need text of 16 px up to the desktop width, where the shop uses smaller text", async () => {
  const field = { isVisible: async () => true, focus: async () => {}, blur: async () => {}, evaluate: async () => 13 }
  const page = (width) => ({
    viewportSize: () => ({ width, height: 800 }),
    locator: () => ({ all: async () => [field] }),
    evaluate: async (fn) => (String(fn).includes("scale") ? 1 : true),
  })
  for (const width of [375, 1023]) await assert.rejects(() => checks.checkTouchViewport(page(width)), /toBeGreaterThanOrEqual/)
  await checks.checkTouchViewport(page(1024))
})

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
  await harness.checkTabBar(page)
  value.bar.bottom = 700
  await assert.rejects(() => harness.checkTabBar(page), /expect\(/)
})
