/** @jest-environment jsdom */
import React, { act } from "react"
import { createRoot } from "react-dom/client"
import type { CatalogPage } from "@lib/util/catalog-page"
import type { CatalogResults } from "../use-catalog-results"
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true
let result: CatalogResults
jest.mock("../use-catalog-results", () => ({ useCatalogResults: () => result }))
jest.mock("next/navigation", () => ({ usePathname: () => "/us/store" }))
jest.mock("@lib/hooks/use-url-search", () => ({
  useStaticSearchParams: () =>
    new URLSearchParams("q=missing&filters=1&brand=alpha"),
}))
jest.mock("@lib/hooks/use-url-overlay", () => ({
  FILTER_PARAM: "filters",
  useUrlOverlay: () => ({ open: jest.fn(), close: jest.fn() }),
}))
jest.mock("@lib/performance/overlay-loaders", () => ({
  filterSheet: { load: jest.fn(), warm: jest.fn() },
}))
jest.mock(
  "next/dynamic",
  () => () =>
    function MockSheet({ count }: { count: number | null }) {
      return (
        <span data-testid="sheet-count">
          {count === null ? "unknown" : count}
        </span>
      )
    },
)
jest.mock(
  "@modules/common/components/overlay",
  () =>
    function MockOverlay({ children }: { children: React.ReactNode }) {
      return <div>{children}</div>
    },
)
jest.mock(
  "@modules/products/components/product-tile",
  () =>
    function MockTile() {
      return <span>Previous tile</span>
    },
)
jest.mock("../filter-groups", () => () => null)
jest.mock("../tier-sections", () => () => null)
jest.mock("../sort-select", () => () => null)
jest.mock("../commit", () => ({ commitFilters: jest.fn() }))
import { commitFilters } from "../commit"
import CatalogBrowser from "../index"

it.each([0, 20])(
  "suppresses an old total of %i and empty state after failure, while retaining readable previous tiles and an error",
  (total) => {
    const page: CatalogPage = {
      items: [],
      total,
      offset: 0,
      facets: {} as CatalogPage["facets"],
      potencyAvailable: false,
      aiFeelings: false,
    }
    result = {
      page,
      items: [{ id: "previous-tile" } as CatalogPage["items"][number]],
      loading: false,
      unknown: true,
      loadingMore: false,
      error: true,
      hasMore: true,
      loadMore: jest.fn(),
      retry: jest.fn(),
    }
    const host = document.createElement("div")
    const root = createRoot(host)
    act(() =>
      root.render(
        <CatalogBrowser
          initial={page}
          countryCode="us"
          scope="all"
          facets={[]}
        />,
      ),
    )
    const html = host.innerHTML
    expect(host.querySelector('[role="alert"] p')?.classList.contains("text-danger")).toBe(true)
    act(() => root.unmount())
    expect(html).not.toContain('data-testid="result-count"')
    expect(html).not.toContain('data-testid="empty-state"')
    expect(html).not.toContain('data-testid="show-more"')
    expect(html).toContain('data-testid="sheet-count">unknown')
    expect(html).toContain("Previous tile")
    expect(html.indexOf('role="alert"')).toBeLessThan(html.indexOf("Previous tile"))
    expect(html).toContain("We could not load these products.")
    expect(html).not.toContain("opacity-50")
    expect(html).toContain("Try again")
  },
)

it.each(["button", "keyboard"])("searches by %s without discarding the selected facets", (method) => {
  jest.clearAllMocks()
  jest.useFakeTimers()
  const page: CatalogPage = {
    items: [],
    total: 0,
    offset: 0,
    facets: {} as CatalogPage["facets"],
    potencyAvailable: false,
    aiFeelings: false,
  }
  result = {
    page,
    items: [],
    loading: false,
    unknown: false,
    loadingMore: false,
    error: false,
    hasMore: false,
    loadMore: jest.fn(),
    retry: jest.fn(),
  }
  const host = document.createElement("div")
  document.body.appendChild(host)
  const root = createRoot(host)
  try {
    act(() =>
      root.render(
        <CatalogBrowser
          initial={page}
          countryCode="us"
          scope="all"
          facets={[]}
          searchable
        />,
      ),
    )
    const button = host.querySelector<HTMLButtonElement>(
      '[data-testid="catalog-search-submit"]',
    )
    expect(button).not.toBeNull()
    if (method === "keyboard") {
      const form = host.querySelector('form[role="search"]')
      expect(form).not.toBeNull()
      act(() => form!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })))
    } else {
      act(() => button!.click())
    }
    act(() => jest.advanceTimersByTime(200))
    expect(commitFilters).toHaveBeenCalledWith(
      "/us/store",
      expect.objectContaining({ q: "missing", brand: ["alpha"] }),
    )
  } finally {
    act(() => root.unmount())
    host.remove()
    jest.useRealTimers()
  }
})
