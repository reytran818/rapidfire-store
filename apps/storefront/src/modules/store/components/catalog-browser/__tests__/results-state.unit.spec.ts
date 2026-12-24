import type { CatalogPage } from "@lib/util/catalog-page"
import { appendPage, resultsView } from "../results-state"

const page = (ids: string[], total = 10): CatalogPage =>
  ({ items: ids.map((id) => ({ id })), total, offset: 0, facets: {}, potencyAvailable: false, aiFeelings: false }) as unknown as CatalogPage

describe("resultsView", () => {
  it("matching filters: not loading, count known", () => {
    expect(resultsView("a=1", "a=1", null)).toEqual({ loading: false, unknown: false })
  })
  it("waiting for a new filter state: loading", () => {
    expect(resultsView("", "a=1", null)).toEqual({ loading: true, unknown: false })
  })
  it("a failed fetch for a new filter state is not loading, but the old count must not be shown as the new one", () => {
    expect(resultsView("", "a=1", "a=1")).toEqual({ loading: false, unknown: true })
  })
  it("a failed Load more on the current state keeps its count", () => {
    expect(resultsView("a=1", "a=1", "a=1")).toEqual({ loading: false, unknown: false })
  })
})

describe("appendPage", () => {
  it("adds the next page after the shown tiles and drops repeats", () => {
    const merged = appendPage(page(["a", "b"]), { ...page(["b", "c"], 11), offset: 2 })
    expect(merged.items.map((i) => i.id)).toEqual(["a", "b", "c"])
    expect(merged.total).toBe(11)
    expect(merged.offset).toBe(0)
  })
})
