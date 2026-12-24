import React from "react"
import { JSDOM } from "jsdom"
import { renderToStaticMarkup } from "react-dom/server"

const catalog = jest.fn()
const contact = jest.fn()
const affiliate = jest.fn()
const tracking = jest.fn()
jest.mock("@lib/data/catalog", () => ({
  getCatalogMeta: () => catalog(),
}))
jest.mock("@lib/data/affiliate-config", () => ({ getPublicAffiliateConfig: () => affiliate() }))
jest.mock("@lib/tracking/config", () => ({
  getTrackingConfig: () => tracking(),
  showsPrivacyChoice: (config: { enabled: boolean }) => config.enabled,
}))
jest.mock("@lib/content/contact", () => ({ parseContact: () => contact() }))
jest.mock("@modules/tracking/privacy-choices", () => function MockPrivacyChoices() { return <button>Privacy choices</button> })
jest.mock("@modules/common/components/localized-client-link", () => ({
  __esModule: true,
  default: function MockLocalizedLink({ children, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement>) {
    return <a {...props}>{children}</a>
  },
}))
// The static render only needs the logo image's place in the markup.
jest.mock("next/image", () => ({
  __esModule: true,
  default: function MockImage({ alt }: { alt: string }) { return <span data-mock-image="">{alt}</span> },
}))
import Footer, { LEGAL_PAGES } from "../index"

beforeEach(() => {
  catalog.mockResolvedValue({ categories: [{ id: "flower", name: "Flower", handle: "flower" }] })
  contact.mockReturnValue({ channels: [], hours: null })
  affiliate.mockResolvedValue(null)
  tracking.mockReturnValue({ enabled: false })
})

it("keeps legal links, existing shopping paths and the required warning in the footer", async () => {
  const html = renderToStaticMarkup(await Footer())
  for (const page of LEGAL_PAGES) expect(html).toContain(`href="/legal/${page.slug}"`)
  for (const href of ["/help", "/about", "/store", "/brands", "/categories/flower", "/account", "/account/orders", "/cart"]) {
    expect(html).toContain(`href="${href}"`)
  }
  expect(html).toContain(">Cart</a>")
  expect(html).toContain("For adults 21 and older only.")
  expect(html).toContain("License no. pending")
  expect(html).toMatch(/<nav aria-label="Shop"[\s\S]*href="\/store"[\s\S]*<nav aria-label="Account"[\s\S]*href="\/account"[\s\S]*<nav aria-label="Help and legal"[\s\S]*href="\/help"/)
  expect(html).not.toContain("Become an affiliate")
  expect(html).not.toContain("Privacy choices")
})

it("retains the existing conditional affiliate links and privacy control", async () => {
  affiliate.mockResolvedValue({ accept_applications: true })
  tracking.mockReturnValue({ enabled: true })
  const html = renderToStaticMarkup(await Footer())
  expect(html).toContain('href="/affiliates"')
  expect(html).toContain('href="/affiliates/terms"')
  expect(html).toContain("Privacy choices")
})

describe("footer sunset art", () => {
  it("is decorative, marked as the footer accent, and comes before every link and the compliance text", async () => {
    const html = renderToStaticMarkup(await Footer())
    const start = html.indexOf('data-rf-accent="footer"')
    expect(start).toBeGreaterThan(-1)
    expect(html.slice(Math.max(0, start - 200), start + 200)).toMatch(/<div class="rf-sunset"[^>]*aria-hidden="true"/)
    // The art closes before the link area opens: no link, nav, heading or warning sits inside it.
    const end = html.indexOf('<div class="content-container')
    expect(end).toBeGreaterThan(start)
    const art = html.slice(start, end)
    expect(art).not.toMatch(/<a |<nav|<h2|<button|<p[ >]/)
    expect(art).not.toMatch(/adults|License|FDA/)
    expect(html.indexOf("For adults 21 and older only.")).toBeGreaterThan(end)
    // No raster image and no script element inside the art (its one inline initializer is pinned by the art tests).
    expect(art).not.toMatch(/<img|<image|<script/)
    // The only references allowed are local SVG fragments (the 3D mark reuses its own symbol), and each must resolve inside the art.
    const refs = Array.from(art.matchAll(/href="([^"]*)"/g)).map((m) => m[1])
    for (const ref of refs) {
      expect(ref).toMatch(/^#[\w-]+$/)
      expect(art).toContain(`id="${ref.slice(1)}"`)
    }
    expect(art).not.toMatch(/url\((?!#[\w-]+\))/)
  })

  it("carries at most six accents: bolts, leaves and one unlit pre-roll", async () => {
    const html = renderToStaticMarkup(await Footer())
    const kinds = Array.from(html.matchAll(/class="rf-sunset-accent" data-kind="(\w+)"/g)).map((m) => m[1])
    expect(kinds.length).toBeLessThanOrEqual(6)
    expect(kinds.filter((k) => k === "bolt").length).toBeGreaterThanOrEqual(2)
    expect(kinds.filter((k) => k === "bolt").length).toBeLessThanOrEqual(4)
    expect(kinds).toContain("leaf")
    expect(kinds).toContain("preroll")
    expect(html).not.toMatch(/flame|ember|smoke/i)
  })
})

const footerDocument = async () => new JSDOM(renderToStaticMarkup(await Footer())).window.document
const linksWithin = (element: Element | null) => Array.from(element?.querySelectorAll("a") ?? [])
  .map((link) => [link.textContent, link.getAttribute("href")])

it("separates browse, catalog categories and strain filters in reading order", async () => {
  catalog.mockResolvedValue({ categories: [
    { id: "vapes", name: "Vapes", handle: "vapes" },
    { id: "flower", name: "Flower", handle: "flower" },
    { id: "child", name: "Cartridges", handle: "cartridges", parentId: "vapes" },
    { id: "long", name: "Accessories and replacement parts", handle: "accessories" },
  ] })
  const document = await footerDocument()
  const shop = document.querySelector('nav[aria-label="Shop"]')!
  const lists = Array.from(shop.querySelectorAll("ul"))
  expect(lists).toHaveLength(3)
  expect(lists.map((list) => document.getElementById(list.getAttribute("aria-labelledby")!)?.textContent))
    .toEqual(["Shop", "Categories", "Shop by strain"])
  expect(linksWithin(lists[0])).toEqual([["All products", "/store"], ["Brands", "/brands"]])
  expect(linksWithin(lists[1])).toEqual([
    ["Vapes", "/categories/vapes"],
    ["Flower", "/categories/flower"],
    ["Accessories and replacement parts", "/categories/accessories"],
  ])
  expect(linksWithin(lists[2])).toEqual([
    ["Indica", "/store?strain=indica"], ["Sativa", "/store?strain=sativa"],
    ["Hybrid", "/store?strain=hybrid"], ["CBD", "/store?strain=cbd"],
  ])
})

it.each(["empty", "unavailable"])("keeps browse and strain navigation when the catalog is %s", async (state) => {
  if (state === "empty") catalog.mockResolvedValue({ categories: [] })
  else catalog.mockRejectedValue(new Error("Catalog unavailable"))
  const document = await footerDocument()
  expect(Array.from(document.querySelectorAll("h2, h3")).map((heading) => heading.textContent))
    .toEqual(["Shop", "Shop by strain", "Account", "Help"])
  expect(document.querySelector('a[href="/store"]')).not.toBeNull()
  expect(document.querySelector('a[href="/store?strain=cbd"]')).not.toBeNull()
})

it("keeps the exact destination inventory and full warning with all optional links enabled", async () => {
  affiliate.mockResolvedValue({ accept_applications: true })
  tracking.mockReturnValue({ enabled: true })
  contact.mockReturnValue({
    channels: [{ id: "support", label: "Support", display: "example.com", href: "https://example.com" }],
    hours: "Monday to Friday",
  })
  const document = await footerDocument()
  const hrefs = Array.from(document.querySelectorAll("a")).map((link) => link.getAttribute("href"))
  expect(hrefs).toEqual([
    "/", "/store", "/brands", "/categories/flower",
    "/store?strain=indica", "/store?strain=sativa", "/store?strain=hybrid", "/store?strain=cbd",
    "/account", "/account/orders", "/cart", "/affiliates", "/help", "/about",
    ...LEGAL_PAGES.map((page) => `/legal/${page.slug}`), "/affiliates/terms", "https://example.com",
  ])
  const warning = Array.from(document.querySelectorAll("p")).find((p) => p.textContent?.startsWith("For adults"))!
  expect(warning.textContent).toBe("For adults 21 and older only. Keep out of reach of children and pets. Do not drive or operate machinery after use. Cannabis has not been evaluated by the FDA.")
  const external = document.querySelector('a[href="https://example.com"]')!
  expect(external.getAttribute("target")).toBe("_blank")
  expect(external.getAttribute("rel")).toBe("noopener noreferrer")
  expect(document.querySelector('[data-testid="footer-contact"]')?.textContent).toContain("Monday to Friday")
  expect(document.querySelector("button")?.textContent).toBe("Privacy choices")
})
