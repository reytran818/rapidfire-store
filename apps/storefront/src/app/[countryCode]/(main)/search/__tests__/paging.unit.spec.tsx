import { renderToStaticMarkup } from "react-dom/server"
import SearchPage from "../page"
import { smartSearchServer } from "@lib/data/smart-search-server"

jest.mock("@lib/data/smart-search-server", () => ({ smartSearchServer: jest.fn() }))
jest.mock("@modules/products/hooks/use-open-product", () => ({ useOpenProduct: () => jest.fn() }))
jest.mock("@modules/common/components/localized-client-link", () => "a")
jest.mock("@modules/products/components/product-photo", () => () => null)

const search = smartSearchServer as jest.Mock
const props = (q: string, page?: string) => ({ params: Promise.resolve({ countryCode: "us" }), searchParams: Promise.resolve({ q, page }) })
beforeEach(() => search.mockReset())

it("shows the current range and preserves the query in page links", async () => {
  search.mockResolvedValue({ hits: Array.from({ length: 48 }, (_, i) => ({ id: String(i), title: "Product" })), total: 109 })
  const html = renderToStaticMarkup(await SearchPage(props("flower & brand", "2")))
  expect(search).toHaveBeenCalledWith("flower & brand", { limit: 48, offset: 48 })
  expect(html).toContain("49–96 of 109 results")
  expect(html).toContain("q=flower%20%26%20brand&amp;page=3")
  expect(html).toContain("q=flower%20%26%20brand&amp;page=1")
})

it.each([
  [null, "Unavailable"],
  [12.5, "Sold out"],
])("distinguishes a missing price from no stock when in_stock is false and price is %s", async (price, label) => {
  search.mockResolvedValue({
    hits: [{ id: "1", title: "Product", in_stock: false, price_from: price, price_to: price }],
    total: 1,
  })
  const html = renderToStaticMarkup(await SearchPage(props("product")))
  expect(html).toContain(`>${label}</button>`)
  expect(html).toMatch(/<button [^>]*disabled=""/)
})

it.each([
  [30, 70, "From $30"],
  [70, 70, "$70"],
  [12.5, 12.5, "$12.50"],
])("shows one price and a plus for matching sizes from %s to %s", async (low, high, label) => {
  search.mockResolvedValue({
    hits: [{ id: "1", title: "Product", in_stock: true, price_from: low, price_to: high }],
    total: 1,
  })
  const html = renderToStaticMarkup(await SearchPage(props("product")))
  expect(html).toContain(`aria-label="${label}, choose size for Product"`)
  // The visible words are the start of the name, on one line with the plus; "From" is the small part.
  const button = html.match(/<button[^>]*choose size for Product[^>]*>.*?<\/button>/)![0]
  expect(button.replace(/<[^>]+>/g, "")).toBe(label)
  expect(button.includes('<span class="text-tile-meta">From</span>')).toBe(label.startsWith("From"))
  expect(button).toContain('<svg width="20" height="20"')
  expect(html).toContain('class="ml-auto shrink-0"><path d="M12 5v14M5 12h14"')
})

it("offers an editable current query and nearby browse recovery when empty", async () => {
  search.mockResolvedValue({ hits: [], total: 0 })
  const html = renderToStaticMarkup(await SearchPage(props("zzzzzzzz")))
  expect(html).toContain('value="zzzzzzzz"')
  expect(html).toContain('name="q"')
  expect(html).toContain('href="/us/store"')
  expect(html).toContain("Name or brand. Search products")
  expect(html).toContain("Try one word like “flower” or just the brand.")
  expect(html).not.toContain("No match.")
  expect(html).toContain("Browse all")
  expect(html).not.toContain("Next page")
})

it.each(["-2", "oops", "1.5", "Infinity"])("uses the first page for an invalid page (%s)", async (page) => {
  search.mockResolvedValue({ hits: [], total: 0 })
  await SearchPage(props("flower", page))
  expect(search).toHaveBeenCalledWith("flower", { limit: 48, offset: 0 })
})

it("keeps an unavailable search distinct from no results and retains the query", async () => {
  search.mockRejectedValue(new Error("unavailable"))
  const html = renderToStaticMarkup(await SearchPage(props("flower")))
  expect(html).toContain("Search didn’t load. Select Search to retry.")
  expect(html).not.toContain("0 results")
  expect(html).toContain('value="flower"')
})
