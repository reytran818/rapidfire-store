import React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import SearchPage from "../page"
import { smartSearchServer } from "@lib/data/smart-search-server"

jest.mock("@lib/data/smart-search-server", () => ({ smartSearchServer: jest.fn() }))
jest.mock("@modules/layout/components/search/hit-card", () => ({ __esModule: true, default: ({ hit }: { hit: { title: string } }) => <span>{hit.title}</span> }))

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

it("offers an editable current query and nearby browse recovery when empty", async () => {
  search.mockResolvedValue({ hits: [], total: 0 })
  const html = renderToStaticMarkup(await SearchPage(props("zzzzzzzz")))
  expect(html).toContain('value="zzzzzzzz"')
  expect(html).toContain('name="q"')
  expect(html).toContain('href="/us/store"')
  expect(html).toContain("Browse products")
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
  expect(html).toContain("unavailable")
  expect(html).not.toContain("0 results")
  expect(html).toContain('value="flower"')
})
