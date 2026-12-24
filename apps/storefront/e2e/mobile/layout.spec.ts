import { expect, test } from "@playwright/test"
import fs from "node:fs"
import path from "node:path"
import { checkLayoutState, checkTouchViewport, layoutStates } from "./checks"

test("phone pages and focused inputs stay within the viewport", async ({ page }, info) => {
  await page.goto("/us")
  await page.getByTestId("age-gate-confirm").click()
  const viewport = await page.locator("meta[name='viewport']").getAttribute("content")
  expect(viewport).toContain("viewport-fit=cover")
  expect(viewport).not.toMatch(/user-scalable\s*=\s*(?:no|0)|maximum-scale\s*=\s*1(?:[,;]|$)/)
  const product = await page.getByTestId("product-link").first().getAttribute("href")
  expect(product).toBeTruthy()

  const confirmation = process.env.MOBILE_CONFIRMATION_PATH
  if (!confirmation || !/^\/us\/order\/[^/?#]+\/confirmed$/.test(confirmation)) {
    throw new Error("MOBILE_CONFIRMATION_PATH must name an isolated synthetic order confirmation")
  }
  const width = page.viewportSize()!.width
  const shots = path.join(process.env.LANE_OUT!, "shots")
  fs.mkdirSync(shots, { recursive: true })
  for (const [index, state] of Array.from(layoutStates(product!, confirmation).entries())) {
    await checkLayoutState(page, state)
    for (const count of await page.getByTestId("menu-section-link").all()) {
      const box = await count.boundingBox()
      expect(box).not.toBeNull()
      expect(box!.x + box!.width).toBeLessThanOrEqual(width)
    }
    await page.screenshot({ path: path.join(shots, `${info.project.name}-surface-${index}.png`) })
  }
  await page.goto("/us")
  const header = await page.getByTestId("site-header").boundingBox()
  await page.evaluate(() => {
    document.documentElement.style.scrollBehavior = "auto"
    scrollTo(0, 500)
  })
  await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(300)
  await expect.poll(async () => (await page.getByTestId("site-header").boundingBox())?.y).toBe(header!.y)
  await expect(page.getByTestId("delivery-pill")).toBeInViewport()
  await expect(page.getByTestId("nav-store-link")).toBeInViewport()
  await page.getByTestId("delivery-pill").click()
  await expect(page.getByTestId("delivery-input")).toBeVisible()
  await checkTouchViewport(page)
})
