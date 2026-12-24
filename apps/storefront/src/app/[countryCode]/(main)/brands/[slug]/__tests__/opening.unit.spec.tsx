import React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import BrandPage from "../page"
import { getCatalogSummary } from "@lib/data/catalog"
import { queryListingPage, scopedCatalog } from "@lib/data/catalog-query"

const pending = new Promise<never>(() => {})
jest.mock("@lib/data/catalog", () => ({
  getCatalogMeta: jest.fn(async () => ({ brandNames: { brand: "Brand" } })),
  getCatalogSummary: jest.fn(),
}))
jest.mock("@lib/data/catalog-query", () => {
  const queryListingPage = jest.fn()
  return {
    queryListingPage, scopedCatalog: jest.fn(), listingRobots: jest.fn(async () => ({})),
    listingForPage: (cc: string, scope: string) => queryListingPage(cc, scope, {}),
  }
})
jest.mock("@modules/store/components/catalog-browser", () => ({
  __esModule: true, default: ({ initial }: { initial: { total: number } }) => <div data-testid="listing">{initial.total} results</div>,
}))
jest.mock("@modules/skeletons/templates/skeleton-listing", () => ({ __esModule: true, default: () => null }))
jest.mock("@modules/brands/components/brand-avatar", () => ({ __esModule: true, default: () => null }))
jest.mock("next/navigation", () => ({ notFound: () => { throw new Error("404") } }))

const props = (slug = "brand") => ({ params: Promise.resolve({ countryCode: "us", slug }) })
const page = { items: [], total: 3 }

beforeEach(() => {
  jest.mocked(getCatalogSummary).mockReset().mockResolvedValue({ brands: [{ slug: "brand", count: 99, available: 3 }], categories: [], feelings: [], rails: [] })
  jest.mocked(queryListingPage).mockReset().mockResolvedValue(page as never)
  jest.mocked(scopedCatalog).mockReset().mockResolvedValue([{ category: { handle: "flower", name: "Flower" } }] as never)
})

// A turn of the event loop lets already-completed reads settle, without resolving the delayed request.
const withoutWaiting = <T,>(value: Promise<T>) => Promise.race([
  value,
  new Promise<null>((resolve) => setImmediate(() => resolve(null))),
])

async function resolveTree(node: React.ReactNode): Promise<React.ReactNode> {
  if (Array.isArray(node)) return Promise.all(node.map(resolveTree))
  if (!React.isValidElement<{ children?: React.ReactNode }>(node)) return node
  if (typeof node.type === "function") return resolveTree(await (node.type as (props: object) => React.ReactNode | Promise<React.ReactNode>)(node.props))
  const children = await resolveTree(node.props.children)
  return React.cloneElement(node, {}, ...(Array.isArray(children) ? children : [children]))
}

it("renders the brand opening while listing and summary are both pending", async () => {
  jest.mocked(queryListingPage).mockReturnValue(pending)
  jest.mocked(scopedCatalog).mockReturnValue(pending)
  jest.mocked(getCatalogSummary).mockReturnValue(pending)
  const result = await withoutWaiting(BrandPage(props()))
  expect(result).not.toBeNull()
  expect(result!.props["data-testid"]).toBe("brand-page")
})

it("renders the completed listing and its count while summary is delayed", async () => {
  jest.mocked(getCatalogSummary).mockReturnValue(pending)
  const result = await withoutWaiting(BrandPage(props()).then(resolveTree))
  expect(result).not.toBeNull()
  const html = renderToStaticMarkup(result)
  expect(html).toContain("3 products on the menu")
  expect(html).toContain("3 results")
  expect(html).not.toContain("99 products")
})

it.each(["429 Too Many Requests", "Request timed out"])("keeps the opening and completed listing when summary rejects: %s", async (message) => {
  jest.mocked(getCatalogSummary).mockRejectedValue(new Error(message))
  const html = renderToStaticMarkup(await resolveTree(await BrandPage(props())))
  expect(html).toContain("Brand</h1>")
  expect(html).toContain("3 products on the menu")
  expect(html).toContain("3 results")
})

it("keeps an unknown brand a not-found result when summary is unavailable", async () => {
  jest.mocked(getCatalogSummary).mockReturnValue(pending)
  jest.mocked(queryListingPage).mockResolvedValue({ ...page, total: 0 } as never)
  jest.mocked(scopedCatalog).mockResolvedValue([])
  const result = withoutWaiting(BrandPage(props("missing")).then(resolveTree))
  await expect(result).rejects.toThrow("404")
})

it("rejects a malformed brand before starting catalog reads", async () => {
  await expect(BrandPage(props("bad/slug"))).rejects.toThrow("404")
  expect(queryListingPage).not.toHaveBeenCalled()
})
