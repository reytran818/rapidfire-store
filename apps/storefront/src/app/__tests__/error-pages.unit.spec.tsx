/** @jest-environment jsdom */
import fs from "node:fs"
import path from "node:path"
import React, { act } from "react"
import { createRoot } from "react-dom/client"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// Safari ends the answers that still run when a page is left, and the error page of the part that was on its way took the
// screen until the next page was there (lib/util/cut-off.ts). Every error page of the shop keeps to the rule, a new one too.
const APP = path.join(process.cwd(), "src/app")
const filesIn = (dir: string): string[] => fs.readdirSync(path.join(APP, dir), { withFileTypes: true }).flatMap((entry) =>
  entry.isDirectory() ? filesIn(path.join(dir, entry.name)) : [path.join(dir, entry.name)])
const PAGES = filesIn("").filter((file) => /(^|\/)(global-)?error\.tsx$/.test(file))
const LAST = "global-error.tsx"
const reported = jest.fn()

function show(file: string, error: Error) {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const Page = require(path.join(APP, file)).default as React.ComponentType<{ error: Error }>
  const host = file === LAST ? document : document.createElement("div")
  const root = createRoot(host)
  act(() => root.render(<Page error={error} />))
  return { host, leave: () => act(() => root.unmount()) }
}

beforeEach(() => {
  reported.mockClear()
  localStorage.clear()
  ;(globalThis as { reportError?: unknown }).reportError = reported
})

it("finds the shop's error pages", () => {
  expect(PAGES).toContain(LAST)
  expect(PAGES.length).toBeGreaterThan(5)
})

it.each(PAGES)("%s is empty first when the answer was cut off", (file) => {
  const { host, leave } = show(file, new TypeError("Load failed"))
  const quiet = host.querySelector(".rf-cut-off")
  // All its words are in the part that the stylesheet hides.
  expect(quiet?.textContent).toMatch(/could not be loaded/)
  expect((host === document ? document.body : host).textContent).toBe(quiet!.textContent)
  leave()
})

it.each(PAGES)("%s shows any other error at once, and Try again loads the page anew", (file) => {
  const { host, leave } = show(file, new Error("a mistake of the shop"))
  expect(host.querySelector(".rf-cut-off")).toBeNull()
  expect((host === document ? document.body : host).textContent).toMatch(/could not be loaded/)
  const again = Array.from(host.querySelectorAll("a")).find((a) => a.textContent === "Try again")
  expect(again?.getAttribute("href")).toBe("")
  leave()
})

describe("the last error page", () => {
  it("leads back to the shop, keeps the saved theme and does not hold the page still", () => {
    localStorage.setItem("rf_theme", "dark")
    const { leave } = show(LAST, new Error("a mistake of the shop"))
    expect(document.querySelector('a[href="/us/store"]')?.textContent).toBe("Shop all")
    expect(document.documentElement.dataset).toMatchObject({ theme: "dark", ageGate: "exempt" })
    expect(document.title).toBe("Not available right now | Rapid Fire")
    leave()
  })

  // React only tells the console about an error that has an error page: the error beacon would never hear of it.
  it("reports a mistake of the shop, not an answer that was cut off", () => {
    const mistake = new Error("a mistake of the shop")
    show(LAST, mistake).leave()
    expect(reported.mock.calls).toEqual([[mistake]])
    show(LAST, new TypeError("Load failed")).leave()
    expect(reported).toHaveBeenCalledTimes(1)
  })
})
