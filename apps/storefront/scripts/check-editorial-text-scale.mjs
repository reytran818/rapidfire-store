import assert from "node:assert/strict"
import { chromium } from "playwright"

const [base, endpoint] = process.argv.slice(2)
assert(base && endpoint, "Usage: node scripts/check-editorial-text-scale.mjs <storefront-url> <chrome-cdp-url>")
for (const value of [base, endpoint]) {
  const url = new URL(value)
  assert(url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname), "Use private loopback services only")
}

const origin = new URL(base).origin
const browser = await chromium.connectOverCDP(endpoint)
const context = await browser.newContext({
  viewport: { width: 320, height: 812 },
  deviceScaleFactor: 1,
  isMobile: true,
  hasTouch: true,
  colorScheme: "light",
  reducedMotion: "reduce",
  serviceWorkers: "block",
})

try {
  await context.route("**/*", (route) => {
    const request = route.request()
    if (new URL(request.url()).origin !== origin || !["GET", "HEAD"].includes(request.method())) {
      return route.abort("blockedbyclient")
    }
    return route.continue()
  })
  await context.addCookies([{ name: "rf_age_ok", value: "1", url: origin }])
  const page = await context.newPage()
  const failures = []

  async function open(path) {
    const response = await page.goto(new URL(path, origin).href, { waitUntil: "domcontentloaded", timeout: 120000 })
    assert(response?.ok(), `Could not open ${path}`)
  }

  async function check(label, locator) {
    await locator.waitFor()
    await page.evaluate(() => {
      document.documentElement.style.fontSize = "200%"
    })
    await page.evaluate(() => document.fonts.ready)
    const geometry = await locator.evaluate((node) => {
      const rect = node.getBoundingClientRect()
      const root = document.documentElement
      const section = node.closest("section")
      return rect.left >= 0 && rect.right <= root.clientWidth && root.scrollWidth <= root.clientWidth &&
        (!section || section.scrollWidth <= section.clientWidth)
    })
    if (!geometry) failures.push(label)
  }

  await open("/us")
  const shop = page.getByRole("link", { name: "See the menu", exact: true }).first()
  await check("home action", shop)
  await shop.focus()
  assert(await shop.evaluate((element) => document.activeElement === element), "The home action must remain focusable")
  await check("home brand directory link", page.getByTestId("brand-strip").getByRole("link", { name: "All brands", exact: true }))
  for (const railLink of await page.getByTestId("menu-section-link").all()) {
    await check("home catalog rail link", railLink)
  }

  await open("/us/brands")
  const logoTile = page.getByTestId("brand-tile").filter({ has: page.locator("img") }).first()
  const brandPath = await logoTile.getAttribute("href", { timeout: 30000 })
  assert(brandPath?.startsWith("/us/brands/"), "A real catalog brand with a mapped logo is required")
  await open(brandPath)
  const heading = page.getByRole("heading", { level: 1 })
  const identity = page.locator("section[aria-labelledby=brand-name]").locator("img")
  await check("brand detail identity", identity)
  await check("brand detail heading", heading)
  // The mark may overlap the banner, but never rise above its top edge into the announcement or header.
  const overlap = await page.evaluate(() => {
    const banner = document.querySelector("[data-brand-banner]")?.getBoundingClientRect()
    const mark = document.querySelector("section[aria-labelledby=brand-name] > div")?.getBoundingClientRect()
    return banner && mark ? { bannerTop: banner.top, bannerBottom: banner.bottom, markTop: mark.top } : null
  })
  assert(overlap, "The brand banner and identity mark must render")
  if (overlap.markTop < overlap.bannerTop) failures.push(`brand detail identity rises ${overlap.bannerTop - overlap.markTop}px above the banner`)

  // Brand Wall at 1440 x 900: the A-Z directory starts inside the first desktop view. Only the first two tiles (the
  // first phone row, DECISIONS.md 2026-12-03) may load their logo eagerly; every later grid logo stays lazy.
  await page.setViewportSize({ width: 1440, height: 900 })
  await open("/us/brands")
  await page.evaluate(() => document.fonts.ready)
  const wall = await page.evaluate(() => ({
    directoryTop: document.querySelector("nav[aria-label='Jump to letter']")?.getBoundingClientRect().top ?? Infinity,
    eagerLater: Array.from(document.querySelectorAll("[data-testid=brand-tile]"))
      .slice(2)
      .flatMap((tile) => Array.from(tile.querySelectorAll("img")))
      .filter((img) => img.loading !== "lazy").length,
  }))
  if (!(wall.directoryTop < 900)) failures.push(`brand wall directory starts at ${wall.directoryTop}px, below the first 900px view`)
  if (wall.eagerLater > 0) failures.push(`${wall.eagerLater} brand wall logos after the first two tiles are not lazy`)

  assert.deepEqual(failures, [], "Editorial content must fit at 320 px and 200% text")
  console.log("Home action, brand and rail links, and brand detail identity fit at 320 px and 200% text; the identity stays below the banner top; the Brand Wall directory starts in the first 1440 x 900 view and only the first two tile logos load eagerly.")
} finally {
  await context.close()
  await browser.close()
}
