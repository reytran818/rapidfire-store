import { guardAdNavigation, isAdSafeDocument } from "../sensitive"
import type { CatalogItem } from "../../data/catalog"
import { replaceCatalogFilterUrl } from "../../util/catalog-filters"
import LocalizedClientLink from "../../../modules/common/components/localized-client-link"
import ShopByFeeling from "../../../modules/home/components/shop-by-feeling"

jest.mock("@lib/hooks/use-age-ok", () => ({ useAgeOk: () => false }))
jest.mock("next/navigation", () => ({ useParams: () => ({ countryCode: "us" }) }))

function browser(search = "") {
  const listeners: Record<string, (event: MouseEvent) => void> = {}
  const location = { href: `https://example.com/us/store${search}`, pathname: "/us/store", search, assign: jest.fn(), replace: jest.fn() }
  const history = { pushState: jest.fn(), replaceState: jest.fn() }
  const win = { location, history, addEventListener: jest.fn((type, fn) => { listeners[type] = fn }) }
  return { win: win as unknown as Window, location, history, listeners }
}

it.each(["pushState", "replaceState"] as const)("guards %s before exposing any unsafe URL to loaded ads", (method) => {
  for (const target of ["?feeling=relaxed", "/us/store?feeling=happy", "?q=private", "/us/account", "?unknown=value"]) {
    const { win, location, history } = browser()
    const original = history[method]
    guardAdNavigation(win)
    win.history[method](null, "", target)
    expect(original).not.toHaveBeenCalled()
    expect(method === "replaceState" ? location.replace : location.assign).toHaveBeenCalledWith(new URL(target, location.href).href)
  }
})

it("preserves safe history and feeling changes on documents already excluding ads", () => {
  for (const [search, target] of [["", "?sort=price_asc"], ["?feeling=relaxed", "?feeling=happy"]]) {
    const { win, history, location } = browser(search)
    const original = history.replaceState
    guardAdNavigation(win)
    win.history.replaceState(null, "", target)
    expect(original).toHaveBeenCalledWith(null, "", target)
    expect(location.replace).not.toHaveBeenCalled()
  }
})

it("captures client links into unsafe state before client navigation", () => {
  const { win, location, listeners } = browser()
  guardAdNavigation(win)
  const event = { target: { closest: () => ({ href: "https://example.com/us/store?feeling=relaxed", target: "", hasAttribute: () => false }) }, button: 0, preventDefault: jest.fn(), stopImmediatePropagation: jest.fn() }
  listeners.click(event as unknown as MouseEvent)
  expect(event.preventDefault).toHaveBeenCalled()
  expect(event.stopImmediatePropagation).toHaveBeenCalled()
  expect(location.assign).toHaveBeenCalledWith("https://example.com/us/store?feeling=relaxed")
})

it("renders home feeling links as localized native document links", () => {
  const section = ShopByFeeling({ items: [{ id: "p", feelings: ["relaxed"] } as unknown as CatalogItem] })!
  const list = section.props.children[2]
  const link = list.props.children[0].props.children
  expect(link.props.fullNavigation).toBe(true)
  const rendered = LocalizedClientLink(link.props)
  expect(rendered.type).toBe("a")
  expect(rendered.props.href).toBe("/us/store?feeling=relaxed")
})

it.each(["pushState", "replaceState"] as const)("separates unsafe history from a clean document before ads can load via %s", (method) => {
  const { win, location, history } = browser("?feeling=relaxed")
  const original = history[method]
  guardAdNavigation(win)
  win.history[method](null, "", "/us/store")
  expect(original).not.toHaveBeenCalled()
  expect(method === "replaceState" ? location.replace : location.assign).toHaveBeenCalledWith("https://example.com/us/store")
})

it("enters feeling chip state with a full navigation before the tracking engine has started", () => {
  const { win, location, history } = browser()
  replaceCatalogFilterUrl(win, "/us/store?feeling=relaxed")
  expect(history.replaceState).not.toHaveBeenCalled()
  expect(location.replace).toHaveBeenCalledWith("https://example.com/us/store?feeling=relaxed")
})

it("keeps ordinary filters and changes inside an ad-free feeling document on the client", () => {
  for (const [search, target] of [["", "/us/store?sort=price_asc"], ["?feeling=relaxed", "/us/store?feeling=happy"]]) {
    const { win, history, location } = browser(search)
    replaceCatalogFilterUrl(win, target)
    expect(history.replaceState).toHaveBeenCalledWith(null, "", target)
    expect(location.replace).not.toHaveBeenCalled()
  }
})

it.each(["https://example.com/us/store?feeling=relaxed", "https://example.com/us/account", null])("never loads ads in a document originally opened at %s even after its URL becomes clean", (initialUrl) => {
  const { win } = browser()
  Object.assign(win, { performance: { getEntriesByType: () => initialUrl ? [{ name: initialUrl }] : [] } })
  expect(isAdSafeDocument(win)).toBe(false)
})

it("permits ads in a document originally opened at a clean address", () => {
  const { win } = browser()
  Object.assign(win, { performance: { getEntriesByType: () => [{ name: "https://example.com/us/store" }] } })
  expect(isAdSafeDocument(win)).toBe(true)
})

it.each([
  ["https://example.com/us/store?feeling=relaxed", false],
  ["https://example.com/us/store?q=private", false],
  ["https://example.com/us/account", false],
  ["https://example.com/us/store?utm_source=example", true],
  ["https://example.com/us/store", true],
  ["", true],
])("protects an unsafe referrer from ad libraries on a clean document: %s", (referrer, allowed) => {
  const { win } = browser()
  Object.assign(win, {
    performance: { getEntriesByType: () => [{ name: "https://example.com/us/store" }] },
    document: { referrer },
  })
  expect(isAdSafeDocument(win)).toBe(allowed)
})
