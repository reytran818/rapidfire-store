import React from "react"
import { renderToStaticMarkup } from "react-dom/server"
const listHomeCatalog = jest.fn()
jest.mock("@lib/data/deals-public", () => ({ listDeals: async () => [] }))
const listCategoriesWithCounts = jest.fn()
const listCatalog = jest.fn((..._a: unknown[]) => {
  throw new Error("Full catalog crawl forbidden")
})
jest.mock("@lib/data/catalog", () => ({
  listCatalog: (...a: unknown[]) => listCatalog(...a),
  listHomeCatalog: (...a: unknown[]) => listHomeCatalog(...a),
  listCategoriesWithCounts: () => listCategoriesWithCounts(),
}))
jest.mock("@modules/common/components/localized-client-link", () => {
  return function MockLocalizedClientLink({ children, href }: { children: React.ReactNode; href: string }) {
    return <a href={href}>{children}</a>
  }
})
jest.mock("@modules/personal/home-rails", () => ({
  GuestForYou: () => <div data-testid="guest-rail" />,
  HomeRails: () => <div data-testid="personal-rails" />,
}))
jest.mock("@modules/personal/recently-viewed-section", () => () => null)
jest.mock("../personal-rails", () => jest.requireActual("../personal-rails-content"))
jest.mock(
  "@modules/home/components/shop-by-feeling",
  () =>
    function MockFeelings({ summary }: { summary: unknown[] }) {
      return <div data-testid="feelings">{JSON.stringify(summary)}</div>
    }
)
jest.mock(
  "@modules/home/components/brand-strip",
  () =>
    function MockBrands({ summary }: { summary: unknown[] }) {
      return <div data-testid="brands">{JSON.stringify(summary)}</div>
    }
)
jest.mock("@modules/home/components/home-hero", () => () => null)
jest.mock(
  "@modules/products/components/menu-section",
  () =>
    function MockSection({
      title,
      subtitle,
      count,
      items,
    }: {
      title: string
      subtitle: string
      count: number
      items: { id: string }[]
    }) {
      return (
        <div data-testid="rail" title={title} data-subtitle={subtitle}>
          {count}:{items.map((i) => i.id).join(",")}
        </div>
      )
    }
)
import Menu from "../menu"

beforeEach(() => {
  listCategoriesWithCounts.mockResolvedValue([
    { id: "cat", handle: "flower", name: "Flower", count: 500 },
  ])
  listHomeCatalog.mockResolvedValue({
    items: [{ id: "tile", soldOut: false }],
    summary: {
      rails: [
        { key: "sale", count: 90, ids: ["tile"] },
        { key: "category:flower", count: 500, ids: ["tile"] },
      ],
      feelings: [{ value: "relaxed", count: 300, ai: false }],
      brands: [{ slug: "alpha", count: 400, available: 350 }],
    },
  })
})

it("renders exact aggregate counts and only selected rail tiles without a full catalog read", async () => {
  const html = renderToStaticMarkup(await Menu({ countryCode: "us" }))
  expect(listHomeCatalog).toHaveBeenCalledWith("us")
  expect(listCatalog).not.toHaveBeenCalled()
  expect(html).toContain('title="Sale" data-subtitle="Pick a size to check its price."')
  expect(html).toContain('title="Flower" data-subtitle="Start with a strain, then compare weights."')
  expect(html).toContain("90:tile")
  expect(html).toContain("500:tile")
  expect(html).toContain("300")
  expect(html).toContain("350")
})

it("places discovery and the brand wall before collections, with personal rails below them", async () => {
  const html = renderToStaticMarkup(await Menu({ countryCode: "us" }))
  const position = (id: string) => html.indexOf(`data-testid="${id}"`)
  expect(position("feelings")).toBeLessThan(position("brands"))
  expect(position("why-rapid-fire")).toBeGreaterThan(position("brands"))
  expect(position("why-rapid-fire")).toBeLessThan(position("rail"))
  expect(html.lastIndexOf('data-testid="rail"')).toBeLessThan(position("personal-rails"))
  expect(position("personal-rails")).toBeLessThan(position("guest-rail"))
})

it("links to available formats in catalog order even when a format has no home rail", async () => {
  listCategoriesWithCounts.mockResolvedValue([
    { id: "vapes", handle: "vapes", name: "Vapes", count: 2 },
    { id: "empty", handle: "edibles", name: "Edibles", count: 0 },
    { id: "flower", handle: "flower", name: "Flower", count: 500 },
  ])
  const html = renderToStaticMarkup(await Menu({ countryCode: "us" }))
  const navigation = html.match(/<nav aria-label="Product categories">.*?<\/nav>/)?.[0] ?? ""

  expect(html).toContain("What are you looking for?")
  expect(navigation).toContain('href="/categories/flower"')
  expect(navigation).toContain('href="/categories/vapes"')
  expect(navigation).not.toContain('href="/categories/edibles"')
  expect(navigation.indexOf("/categories/flower")).toBeLessThan(
    navigation.indexOf("/categories/vapes")
  )
})

it("omits the format index when no categories are available", async () => {
  listCategoriesWithCounts.mockResolvedValue([])
  const html = renderToStaticMarkup(await Menu({ countryCode: "us" }))
  expect(html).not.toContain('aria-label="Product categories"')
  expect(html).not.toContain("What are you looking for?")
})
