import assert from "node:assert/strict"
import fs from "node:fs/promises"
import path from "node:path"
import { createRequire } from "node:module"
import { chromium } from "playwright"

const require = createRequire(import.meta.url)
const [base, endpoint, output] = process.argv.slice(2)
if (!base || !endpoint || !output) throw new Error("Usage: node scripts/check-overlay-loading.mjs <storefront-url> <chrome-cdp-url> <scratch-output-directory>")
for (const value of [base, endpoint]) {
  assert(["127.0.0.1", "localhost", "[::1]"].includes(new URL(value).hostname), "Use private loopback services only")
}
await fs.mkdir(output, { recursive: true })
const browser = await chromium.connectOverCDP(endpoint)
const allErrors = []
try {
  for (const width of [375, 1440]) for (const theme of ["light", "dark"]) {
    const context = await browser.newContext({ viewport: { width, height: width === 375 ? 812 : 900 }, isMobile: width === 375, hasTouch: width === 375, deviceScaleFactor: 1, colorScheme: theme, serviceWorkers: "block" })
    try {
      // Exercise genuinely cold intent, without idle prefetch making the test pass by accident.
      await context.addInitScript(() => {
        window.requestIdleCallback = () => 1
        window.cancelIdleCallback = () => {}
      })
      await context.addCookies([{ name: "rf_age_ok", value: "1", url: base }])
      const page = await context.newPage()
      const errors = []
      page.on("pageerror", (error) => errors.push(`${page.url()}: ${error.message}`))
      const scripts = new Set()
      page.on("request", (request) => {
        if (request.resourceType() === "script" && new URL(request.url()).pathname.startsWith("/_next/static/")) scripts.add(request.url())
      })
      await page.goto(new URL("/us", base).href, { waitUntil: "networkidle", timeout: 120000 })
      const beforeToast = scripts.size
      // A DOM node can retain an older fiber; use the active tree after hydration.
      const toastProvider = await page.waitForFunction(() => {
        const node = document.querySelector("main")
        if (!node) return false
        const key = Object.keys(node).find((name) => name.startsWith("__reactFiber"))
        let root = key ? node[key] : null
        while (root?.return) root = root.return
        const pending = root?.stateNode?.current ? [root.stateNode.current] : []
        while (pending.length) {
          const fiber = pending.pop()
          const value = fiber.memoizedProps?.value
          if (Array.isArray(value?.toasts) && typeof value.show === "function") return value
          if (fiber.child) pending.push(fiber.child)
          if (fiber.sibling) pending.push(fiber.sibling)
        }
        return false
      })
      await toastProvider.evaluate((value) => value.show({ message: "Performance check", duration: 6000, action: { label: "Dismiss", onClick: () => {} } }))
      await toastProvider.dispose()
      await page.getByTestId("toast").waitFor({ state: "visible" })
      assert(scripts.size > beforeToast, "First toast retains queued state while its region loads")
      await page.getByTestId("toast").getByRole("button").last().click()
      await page.getByTestId("toast").waitFor({ state: "hidden" })
      const initialScripts = scripts.size
      const bagTrigger = page.getByTestId(width === 375 ? "tab-bag" : "nav-cart-link")
      if (width === 375) await bagTrigger.tap()
      else await bagTrigger.click()
      await page.getByTestId("bag-modal").waitFor({ state: "visible", timeout: 30000 })
      assert(scripts.size > initialScripts, "Bag implementation must load on cold intent")
      // Audit finished presentations, including a dialog that is still closing.
      const settle = async () => {
        await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
        await page.waitForFunction(() => document.getAnimations().every((animation) =>
          animation.effect?.getComputedTiming().iterations === Infinity || (!animation.pending && animation.playState !== "running")
        ))
      }
      const audit = async (name) => {
        await settle()
        await page.waitForFunction(() => [...document.querySelectorAll("[data-sheet]")].every((panel) => {
          const rect = panel.getBoundingClientRect()
          return rect.top >= -1 && rect.bottom <= innerHeight + 1 && rect.height > 0
        }))
        await page.addScriptTag({ path: require.resolve("axe-core/axe.min.js") })
        const violations = await page.evaluate(async () => (await window.axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] } })).violations.map((v) => ({ id: v.id, targets: v.nodes.map((node) => node.target) })))
        assert.deepEqual(violations, [], `${name}: axe violations`)
        await page.screenshot({ path: path.join(output, `${name}-${width}-${theme}.png`), timeout: 120000 })
      }
      await page.keyboard.press("Tab")
      assert(await page.evaluate(() => document.querySelector('[data-testid="bag-modal"]')?.closest('[role="dialog"]')?.contains(document.activeElement)), "Bag traps keyboard focus")
      await audit("bag")
      if (width === 375) {
        const handle = page.getByTestId("sheet-handle")
        await handle.tap()
        await page.waitForFunction(() => document.querySelector('[data-testid="bag-modal"]')?.getAttribute("data-snap") === "half")
        await page.waitForTimeout(400)
        await handle.tap()
        await page.waitForFunction(() => document.querySelector('[data-testid="bag-modal"]')?.getAttribute("data-snap") === "full")
        await page.waitForTimeout(400)
        const touch = async (type, y) => page.evaluate(({ type, y }) => {
          const panel = document.querySelector('[data-testid="bag-modal"]')
          const point = new Touch({ identifier: 1, target: panel, clientX: 180, clientY: y })
          panel.dispatchEvent(new TouchEvent(type, { bubbles: true, cancelable: true, touches: type === "touchcancel" ? [] : [point], changedTouches: [point] }))
        }, { type, y })
        await touch("touchstart", 300)
        await page.waitForTimeout(120)
        await touch("touchmove", 320)
        await page.waitForTimeout(120)
        await touch("touchmove", 370)
        assert(await page.getByTestId("bag-modal").evaluate((panel) => new DOMMatrixReadOnly(getComputedStyle(panel).transform).m42 > 10), "Cold sheet content retains touch dragging")
        await touch("touchcancel", 370)
        await page.waitForTimeout(400)
      }
      await page.keyboard.press("Escape")
      await page.getByTestId("bag-modal").waitFor({ state: "hidden" })
      await settle()
      await page.waitForURL((url) => !url.searchParams.has("bag"))
      await page.goForward()
      await page.waitForURL((url) => url.searchParams.get("bag") === "1")
      await page.getByTestId("bag-modal").waitFor({ state: "visible" }).catch(async (error) => {
        console.error("History failure state", JSON.stringify(await page.evaluate(() => {
          const main = document.querySelector("main")
          const key = Object.keys(main ?? {}).find((name) => name.startsWith("__reactFiber"))
          let root = key ? main[key] : null
          while (root?.return) root = root.return
          root = root?.stateNode?.current ?? root
          const pending = root ? [root] : []
          const overlays = []
          while (pending.length) {
            const fiber = pending.pop()
            const props = fiber.memoizedProps
            if (typeof props?.open === "boolean" || typeof props?.value?.openBag === "function") {
              overlays.push({ testId: props["data-testid"], open: props.open, bagOpen: props.value?.isOpen })
            }
            if (props?.value instanceof URLSearchParams) overlays.push({ bagQuery: props.value.get("bag") })
            if (fiber.child) pending.push(fiber.child)
            if (fiber.sibling) pending.push(fiber.sibling)
          }
          return { url: location.href, age: document.documentElement.dataset.ageGate, nextHistory: history.state?.__NA, overlays }
        })), errors)
        await page.screenshot({ path: path.join(output, `history-failure-${width}-${theme}.png`) })
        throw error
      })
      await page.keyboard.press("Escape")
      await page.getByTestId("bag-modal").waitFor({ state: "hidden" })
      await page.getByTestId(width === 375 ? "tab-search" : "nav-search-button").click()
      const input = page.locator('[data-testid="search-drawer"] input[type="search"]')
      await input.waitFor({ state: "visible" })
      await page.waitForFunction(() => document.activeElement?.getAttribute("type") === "search")
      await input.fill("flower")
      await page.waitForTimeout(1000)
      assert.equal(await input.inputValue(), "flower", "Query survives asynchronous panel loading")
      await audit("search-panel")
      await page.keyboard.press("Escape")
      await page.getByTestId("search-drawer").waitFor({ state: "hidden" })
      await page.getByTestId("product-title").first().locator("a").click()
      await page.getByTestId("product-modal").waitFor({ state: "visible" })
      await page.locator('[data-testid="product-modal"] [data-pdp-image]').waitFor()
      await audit("product-modal")
      await page.goBack()
      await page.getByTestId("product-modal").waitFor({ state: "hidden" })
      await page.goto(new URL("/us/store", base).href, { waitUntil: "networkidle", timeout: 120000 })
      if (width === 1440) {
        const beforeSort = scripts.size
        const sort = page.getByTestId("sort-select")
        await sort.focus()
        await sort.press("ArrowDown")
        await page.getByRole("listbox").waitFor({ state: "visible" })
        assert(scripts.size > beforeSort, "Sort menu implementation must load on cold intent")
        await audit("sort-menu")
        await page.getByRole("option", { name: "Name: A to Z", exact: true }).click()
        await page.waitForFunction(() => new URLSearchParams(location.search).get("sort") === "name")
        assert.equal(await page.getByTestId("sort-select").getAttribute("aria-label"), "Sort: Name: A to Z")
        await page.getByRole("listbox").waitFor({ state: "hidden" })
        await settle()
        await page.getByTestId("sort-select").press("ArrowDown")
        await page.getByRole("listbox").waitFor({ state: "visible" })
        await page.keyboard.press("Escape")
      } else {
        await page.getByTestId("open-filters").click()
        await page.getByRole("tab", { name: /^sort$/i }).click()
        await audit("sort-sheet")
        await page.getByRole("radio", { name: "Name: A to Z", exact: true }).check()
        await page.waitForFunction(() => new URLSearchParams(location.search).get("sort") === "name")
        await page.getByTestId("sheet-done").click()
        await page.getByTestId("filter-sheet").waitFor({ state: "hidden" })
        if (new URLSearchParams(new URL(page.url()).search).get("sort") !== "name") console.log("Existing history defect: closing the filter sheet restores the prior sort")
      }
      await page.goto(new URL("/us", base).href, { waitUntil: "networkidle", timeout: 120000 })
      await page.getByTestId("nav-menu-button").click()
      await page.getByTestId("nav-menu-popup").waitFor({ state: "visible" })
      await audit("menu")
      if (width === 375 && theme === "light") {
        await page.getByRole("radio", { name: "Dark", exact: true }).click()
        assert.equal(await page.locator("html").getAttribute("data-theme"), "dark")
        await audit("menu-saved-dark")
        await page.getByRole("radio", { name: "Light", exact: true }).click()
        assert.equal(await page.locator("html").getAttribute("data-theme"), "light")
        await page.getByRole("radio", { name: "Auto", exact: true }).click()
        assert.equal(await page.locator("html").getAttribute("data-theme"), null)
      }
      await page.keyboard.press("Escape")
      await page.getByTestId("nav-menu-popup").waitFor({ state: "hidden" })
      await page.getByTestId("delivery-pill").click()
      await page.getByTestId("delivery-input").waitFor({ state: "visible" })
      assert.equal(await page.getByTestId("delivery-input").inputValue(), "")
      assert.equal(await page.getByTestId("delivery-input").getAttribute("maxlength"), "120")
      await audit("delivery-panel")
      await page.keyboard.press("Escape")
      await page.getByTestId("delivery-input").waitFor({ state: "hidden" })
      if (width === 375 && theme === "light") {
        for (const [query, selector] of [
          ["product=rare-znackz", '[data-testid="product-modal"]'],
          ["bag=1", '[data-testid="bag-modal"]'],
          ["search=1", '[data-testid="search-drawer"] input[type="search"]'],
        ]) {
          await page.goto(new URL(`/us?${query}`, base).href, { waitUntil: "networkidle", timeout: 120000 })
          await page.locator(selector).waitFor({ state: "visible" })
          await page.keyboard.press("Escape")
          await page.locator(selector).waitFor({ state: "hidden" })
        }
      }
      await page.goto(new URL("/us/products/rare-znackz", base).href, { waitUntil: "networkidle", timeout: 120000 })
      const reviews = page.getByTestId("reviews")
      await reviews.scrollIntoViewIfNeeded()
      await reviews.getByRole("link", { name: "Sign in", exact: true }).waitFor({ state: "visible" })
      await audit("guest-reviews")
      await page.evaluate(() => {
        localStorage.setItem("rf:visits", "1")
        localStorage.removeItem("rf:install-dismissed")
        sessionStorage.removeItem("rf:visit-counted")
      })
      await page.goto(new URL("/us", base).href, { waitUntil: "networkidle", timeout: 120000 })
      const beforeInstall = scripts.size
      await page.evaluate(() => {
        const event = new Event("beforeinstallprompt", { cancelable: true })
        Object.assign(event, { prompt: async () => {}, userChoice: Promise.resolve({ outcome: "dismissed" }) })
        window.dispatchEvent(event)
      })
      await page.getByTestId("install-prompt").waitFor({ state: "visible", timeout: 15000 })
      assert(scripts.size > beforeInstall, "Install card UI loads only when eligible")
      await audit("install-card")
      await page.getByTestId("install-dismiss").click()
      await page.getByTestId("install-prompt").waitFor({ state: "hidden" })
      assert(await page.evaluate(() => Number(localStorage.getItem("rf:install-dismissed")) > 0), "Install dismissal remains remembered")
      allErrors.push(...errors)
      console.log(`${width} ${theme}: cold bag, forward/escape, search query, product/back, axe clean`)
    } finally {
      await context.close()
    }
  }
  assert.deepEqual(allErrors, [], "No browser exceptions")
} finally {
  await browser.close()
}
