import { expect, test, type Page } from "@playwright/test"
import { watchPage } from "../watch-page"

// On a touch screen the search had the cursor in its field only the first time on a page, and the delivery address never had it.
// With a mouse both always got it, but the first time on a page a moment late. These browsers open no keyboard. So the test looks
// at what an iPhone asks for before it opens one: the field has the cursor when the tap ends.

const FIELDS = [
  { name: "the search", field: "search-input", onNarrow: "tab-search", onWide: "nav-search-button" },
  { name: "the delivery address", field: "delivery-input", onNarrow: "delivery-pill", onWide: "delivery-pill" },
]
// The phones are as high as the page between the bars of Safari. On the last two the keyboard would cover the address, so it waits for
// a tap: Safari then moves the field above its keyboard.
const SCREENS = [
  { on: "a phone", viewport: { width: 390, height: 664 }, touch: true, covered: "" },
  { on: "a computer", viewport: { width: 1440, height: 900 }, touch: false, covered: "" },
  { on: "a phone held sideways", viewport: { width: 844, height: 340 }, touch: true, covered: "delivery-input" },
  { on: "a phone 320 px wide", viewport: { width: 320, height: 454 }, touch: true, covered: "delivery-input" },
]

/** Presses the button and tells what has the cursor right afterwards: a message is the next thing a browser gets to. */
async function press(page: Page, id: string, touch: boolean) {
  const button = page.getByTestId(id).filter({ visible: true })
  const after = await page.evaluateHandle(() => ({
    cursor: new Promise((tell) => addEventListener("click", () => {
      const { port1, port2 } = new MessageChannel()
      port1.onmessage = () => tell(document.activeElement?.getAttribute("data-testid"))
      port2.postMessage(null)
    }, { capture: true, once: true })),
  }))
  await (touch ? button.tap() : button.click())
  return after.evaluate(({ cursor }) => cursor)
}

// The other phone tests stand still. Here a sheet is on its way up when its field gets the cursor, as it is for nearly everybody.
test.use({ reducedMotion: "no-preference" })

let scriptErrors: string[] = []
test.beforeEach(async ({ page }, { project }) => {
  test.skip(!/^(iPhone 15|Chromium-375)-light$/.test(project.name), "once per browser: the sizes are set here")
  scriptErrors = await watchPage(page)
  // The shop loads the code of its overlays once the page is at rest, and this file after all of them. A tap that is faster gets the
  // cursor when the code is there.
  const loaded = page.waitForResponse(async (file) =>
    /\/_next\/static\/.+\.js/.test(file.url()) && (await file.text().catch(() => "")).includes("rf-first-visit-preload")
  )
  await page.goto("/us")
  await page.getByTestId("age-gate-confirm").click()
  await loaded
})
test.afterEach(() => { expect(scriptErrors, "script errors on the page").toEqual([]) })

for (const { on, viewport, touch, covered } of SCREENS) {
  test.describe(`on ${on}`, () => {
    test.use(touch ? { viewport } : { viewport, isMobile: false, hasTouch: false })

    for (const { name, field, onNarrow, onWide } of FIELDS) {
      const opener = viewport.width < 768 ? onNarrow : onWide
      const waits = field === covered
      test(`${name} ${waits ? "waits for a tap" : "can be typed into at once"}, every time it opens`, async ({ page }) => {
        const input = page.getByRole("dialog").getByTestId(field)
        for (const time of ["first", "second", "third"]) {
          const cursor = await press(page, opener, touch)
          await page.waitForTimeout(300)
          if (waits) {
            expect(cursor, `the cursor after the ${time} tap`).not.toBe(field)
            await expect(input, `a moment after the ${time} tap`).not.toBeFocused()
            await input.tap()
          } else {
            expect(cursor, `the cursor after the ${time} tap`).toBe(field)
            await expect(input, `a moment after the ${time} tap`).toBeFocused()
          }
          await page.keyboard.type("9")
          await expect(input).toHaveValue("9")
          await press(page, "overlay-close", touch)
          await expect(page.getByRole("dialog")).toHaveCount(0)
          await expect(page.getByTestId(opener).filter({ visible: true }), "closing gives the focus back").toBeFocused()
        }
      })
    }
  })
}
