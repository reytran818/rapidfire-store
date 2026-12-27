/** @jest-environment jsdom */
import React, { act } from "react"
import { createRoot, Root } from "react-dom/client"
import TabBar from ".."

let pathname = "/us"
let params = new URLSearchParams()
let shell = { ready: true }
let bag = { liveCount: 0, bump: 0, isOpen: false, openBag: jest.fn() }
const open = jest.fn()

jest.mock("next/navigation", () => ({ usePathname: () => pathname }))
jest.mock("@lib/hooks/use-url-search", () => ({ useStaticSearchParams: () => params }))
jest.mock("@lib/hooks/measure-height", () => ({ useMeasuredHeight: () => () => {} }))
jest.mock("@lib/context/bag-context", () => ({ useBag: () => bag }))
jest.mock("@lib/context/shell-context", () => ({ useShell: () => shell }))
jest.mock("@lib/hooks/use-url-overlay", () => ({ SEARCH_PARAM: "search", useUrlOverlay: () => ({ open }) }))
jest.mock("@modules/common/components/localized-client-link", () => ({
  __esModule: true,
  default: ({ href, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement>) => <a href={href} {...props} />,
}))

let root: Root
let host: HTMLDivElement
const render = () => {
  act(() => root.render(<TabBar />))
  return host
}
const tab = (id: string) => host.querySelector<HTMLElement>(`[data-testid="tab-${id}"]`)!
const badge = () => host.querySelector<HTMLElement>('[data-testid="tab-bag-count"]')

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  host = document.createElement("div")
  document.body.appendChild(host)
  root = createRoot(host)
  pathname = "/us"
  params = new URLSearchParams()
  shell = { ready: true }
  bag = { liveCount: 0, bump: 0, isOpen: false, openBag: jest.fn() }
  open.mockReset()
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

it("has exactly four destinations in order: Shop, Search, Cart, Account", () => {
  render()
  const labels = Array.from(host.querySelectorAll("li")).map((li) => li.querySelector("[data-tab-label]")?.textContent?.trim())
  expect(labels).toEqual(["Shop", "Search", "Cart", "Account"])
  expect(tab("sale")).toBeNull()
  expect(host.querySelector("nav")?.getAttribute("aria-label")).toBe("Primary")
})

it("shows the hydrated shell cart count on the Cart tab and names it", () => {
  bag = { ...bag, liveCount: 3 }
  render()
  expect(badge()?.textContent).toBe("3")
  expect(badge()?.hidden).toBe(false)
  expect(tab("bag").getAttribute("aria-label")).toBe("Cart, 3 items")
})

it("never guesses a count before the shell has answered (no badge, no number in the name)", () => {
  shell = { ready: false }
  bag = { ...bag, liveCount: 2 }
  render()
  expect(badge()?.hidden ?? true).toBe(true)
  expect(tab("bag").getAttribute("aria-label")).toBe("Cart")
  expect(host.textContent).not.toContain("2")
})

it("hides the badge for an empty cart and says one item in the singular", () => {
  render()
  expect(badge()?.hidden ?? true).toBe(true)
  expect(tab("bag").getAttribute("aria-label")).toBe("Cart, 0 items")
  bag = { ...bag, liveCount: 1 }
  render()
  expect(tab("bag").getAttribute("aria-label")).toBe("Cart, 1 item")
})

it("caps a large count at 99+", () => {
  bag = { ...bag, liveCount: 140 }
  render()
  expect(badge()?.textContent).toBe("99+")
  expect(tab("bag").getAttribute("aria-label")).toBe("Cart, 140 items")
})

it("opens the cart sheet and the search sheet as dialogs", () => {
  render()
  act(() => tab("bag").click())
  expect(bag.openBag).toHaveBeenCalled()
  act(() => tab("search").click())
  expect(open).toHaveBeenCalledWith("search", "1")
  expect(tab("search").getAttribute("aria-haspopup")).toBe("dialog")
})

it("marks the active destination with aria-current or aria-expanded", () => {
  pathname = "/us/account/orders"
  render()
  expect(tab("account").getAttribute("aria-current")).toBe("page")
  expect(tab("shop").getAttribute("aria-current")).toBeNull()
  params = new URLSearchParams("search=1")
  render()
  expect(tab("search").getAttribute("aria-expanded")).toBe("true")
})

it("marks Cart as the current page on the cart page, and keeps its drawer closed until it is opened", () => {
  pathname = "/us/cart"
  render()
  expect(tab("bag").getAttribute("aria-current")).toBe("page")
  expect(tab("bag").getAttribute("aria-expanded")).toBe("false")
  expect(tab("shop").getAttribute("aria-current")).toBeNull()
  expect(host.querySelector<HTMLElement>(".rf-tab-indicator")?.style.transform).toBe("translateX(200%)")

  bag = { ...bag, isOpen: true }
  render()
  expect(tab("bag").getAttribute("aria-current")).toBeNull()
  expect(tab("bag").getAttribute("aria-expanded")).toBe("true")

  bag = { ...bag, isOpen: false }
  pathname = "/us/store"
  render()
  expect(tab("bag").getAttribute("aria-current")).toBeNull()
  expect(tab("shop").getAttribute("aria-current")).toBe("page")
})

describe("labels at enlarged text", () => {
  // At 375 px with 200% text the 12 px label became 24 px and "Account" (about 100 px) overflowed its 94 px tab and was
  // clipped at the screen edge. Each tab is a size container and its label is capped by the tab's own width, so a
  // label shrinks only when it would not fit; icons and the 44 px targets keep their size.
  it("bounds every label by its tab's width, never the icon", () => {
    render()
    for (const id of ["shop", "search", "bag", "account"]) {
      const el = tab(id)
      expect(el.parentElement!.className).toContain("[container-type:inline-size]")
      const label = el.querySelector<HTMLElement>("[data-tab-label]")!
      const cap = /\[font-size:min\(var\(--rf-fs-micro\),(\d+)cqi\)\]/.exec(label.className)
      expect(cap).not.toBeNull()
      // Measured in Chrome: "Account" in Clash Grotesk 500 is 3.80 x its font size, plus 7 x 1.2 px tracking at 200%
      // text. The narrowest tab is 80 px (320 px screen) with 0.25rem padding a side (16 px at 200%), so the cap must leave
      // the word on one line.
      const narrowest = 80
      expect((3.8 * (Number(cap![1]) / 100) * narrowest) + 7 * 1.2).toBeLessThanOrEqual(narrowest - 16 - 2)
      expect(el.querySelector("svg")!.getAttribute("width")).toBe("24")
      expect(el.className).toContain("min-h-tabbar")
    }
  })
})

describe("cart tab name and visible text (WCAG 2.5.3)", () => {
  // axe label-content-name-mismatch: the badge number is visible text, and it came before the word "Cart" in the DOM, so
  // the visible text read "3 Cart" while the name is "Cart, 3 items". The label comes first in the DOM (the icon is
  // still drawn above it), so the visible text is "Cart 3", which the name contains.
  it("puts the label before the badge in document order", () => {
    bag = { ...bag, liveCount: 3 }
    render()
    const el = tab("bag")
    const visible = Array.from(el.querySelectorAll("[data-tab-label], [data-testid=tab-bag-count]")).map((n) => n.textContent)
    expect(visible).toEqual(["Cart", "3"])
    const name = el.getAttribute("aria-label")!.toLowerCase().replace(/[^\w\s]/g, "")
    expect(name).toContain(visible.join(" ").toLowerCase())
    expect(el.querySelector("[data-tab-label]")!.className).toContain("order-last")
  })
})
