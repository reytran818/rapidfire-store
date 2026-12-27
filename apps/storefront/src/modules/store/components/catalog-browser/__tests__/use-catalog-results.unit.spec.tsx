/** @jest-environment jsdom */
import React, { act } from "react"
import { createRoot } from "react-dom/client"
import { emptyFilters } from "@lib/util/catalog-filters"
import type { CatalogItem } from "@lib/data/catalog"
import type { CatalogPage } from "@lib/util/catalog-page"
import { CatalogResults, useCatalogResults } from "../use-catalog-results"

;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true
const page = (ids: string[], offset = 0, total = 10): CatalogPage => ({
  items: ids.map((id) => ({ id }) as CatalogItem),
  offset,
  total,
  facets: {} as CatalogPage["facets"],
  potencyAvailable: false,
  aiFeelings: false,
})
const initial = page(["a", "b"])
const pending = () => {
  let resolve!: (p: CatalogPage) => void
  let reject!: () => void
  const promise = new Promise<Response>((yes, no) => {
    resolve = (p) => yes({ ok: true, json: async () => p } as Response)
    reject = () => no(new Error("offline"))
  })
  return { promise, resolve, reject }
}
const fetchMock = jest.fn()
let value: CatalogResults
let root: ReturnType<typeof createRoot>
const render = async (q = "", scope: "all" | "brand:alpha" = "all") => {
  // A stable component identity is necessary to exercise the mounted cache.
  await act(async () => root.render(<Hook q={q} scope={scope} />))
}
function Hook({ q, scope }: { q: string; scope: "all" | "brand:alpha" }) {
  value = useCatalogResults({
    countryCode: "us",
    scope,
    filters: { ...emptyFilters(), q },
    initial,
  })
  return null
}
const settle = async (p: ReturnType<typeof pending>, answer?: CatalogPage) =>
  act(async () => (answer ? p.resolve(answer) : p.reject()))
beforeEach(() => {
  jest.useFakeTimers().setSystemTime(1000)
  fetchMock.mockReset()
  global.fetch = fetchMock
  root = createRoot(document.createElement("div"))
})
afterEach(() => {
  act(() => root.unmount())
  jest.useRealTimers()
})

it("ignores a load-more answer after switching filters and reuses a fresh cached filter", async () => {
  await render()
  const more = pending(),
    filtered = pending()
  fetchMock
    .mockReturnValueOnce(more.promise)
    .mockReturnValueOnce(filtered.promise)
  act(() => value.loadMore())
  await render("other")
  await settle(filtered, page(["other"]))
  await settle(more, page(["late"], 2))
  expect(value.items.map((i) => i.id)).toEqual(["other"])
  await render()
  expect(value.items.map((i) => i.id)).toEqual(["a", "b"])
  expect(fetchMock).toHaveBeenCalledTimes(2)
})
it("retries a failed load-more at the same server offset, clears the error, and advances past duplicate rows", async () => {
  await render()
  const failed = pending(),
    retry = pending(),
    next = pending()
  fetchMock
    .mockReturnValueOnce(failed.promise)
    .mockReturnValueOnce(retry.promise)
    .mockReturnValueOnce(next.promise)
  act(() => value.loadMore())
  await settle(failed)
  expect(value.error).toBe(true)
  await act(async () => value.retry())
  expect(
    new URL(fetchMock.mock.calls[1][0], "http://localhost").searchParams.get(
      "offset"
    )
  ).toBe("2")
  await settle(retry, page(["b", "c"], 2))
  expect(value.error).toBe(false)
  act(() => value.loadMore())
  expect(
    new URL(fetchMock.mock.calls[2][0], "http://localhost").searchParams.get(
      "offset"
    )
  ).toBe("4")
  await settle(next, page(["d"], 4, 5))
  expect(value.items.map((i) => i.id)).toEqual(["a", "b", "c", "d"])
  expect(value.hasMore).toBe(false)
})
it("expires both the default and filtered price/stock cache after 15 seconds", async () => {
  const one = pending(),
    two = pending(),
    refreshed = pending()
  fetchMock
    .mockReturnValueOnce(one.promise)
    .mockReturnValueOnce(two.promise)
    .mockReturnValueOnce(refreshed.promise)
  await render("one")
  await settle(one, page(["one"]))
  jest.setSystemTime(17000)
  await render()
  expect(fetchMock).toHaveBeenCalledTimes(2)
  await settle(two, page(["new-default"]))
  await render("one")
  expect(fetchMock).toHaveBeenCalledTimes(3)
  await settle(refreshed, page(["new-one"]))
  expect(value.items[0].id).toBe("new-one")
})
it("suppresses old counts on failure of a new filter, and retries from offset zero", async () => {
  await render()
  const fail = pending(),
    retry = pending()
  fetchMock.mockReturnValueOnce(fail.promise).mockReturnValueOnce(retry.promise)
  expect(value.hasMore).toBe(true)
  await render("missing")
  expect(value.loading).toBe(true)
  expect(value.hasMore).toBe(false)
  await settle(fail)
  expect(value.unknown).toBe(true)
  expect(value.hasMore).toBe(false)
  await act(async () => value.retry())
  await settle(retry, page([], 0, 0))
  expect(value.unknown).toBe(false)
  expect(value.error).toBe(false)
  expect(value.page.total).toBe(0)
})
it("ignores rejected old load-more work while another filter is loading", async () => {
  await render()
  const old = pending(),
    current = pending()
  fetchMock
    .mockReturnValueOnce(old.promise)
    .mockReturnValueOnce(current.promise)
  act(() => value.loadMore())
  await render("new")
  await settle(old)
  expect(value.error).toBe(false)
  await settle(current, page(["new"]))
})
it("does not reuse cache entries across listing scopes", async () => {
  await render()
  const answer = pending()
  fetchMock.mockReturnValueOnce(answer.promise)
  await render("", "brand:alpha")
  expect(fetchMock).toHaveBeenCalledTimes(1)
  await settle(answer, page(["brand"]))
})

it("cancels load-more on unmount even when the current page came from the cache", async () => {
  await render()
  const more = pending()
  fetchMock.mockReturnValueOnce(more.promise)
  act(() => value.loadMore())
  const signal = fetchMock.mock.calls[0][1].signal as AbortSignal
  act(() => root.unmount())
  root = createRoot(document.createElement("div"))
  expect(signal.aborted).toBe(true)
  await settle(more, page(["late"], 2))
})

it("does not renew old tile prices when a later page is appended", async () => {
  await render()
  const more = pending(),
    other = pending(),
    refreshed = pending()
  fetchMock
    .mockReturnValueOnce(more.promise)
    .mockReturnValueOnce(other.promise)
    .mockReturnValueOnce(refreshed.promise)
  jest.setSystemTime(15000)
  act(() => value.loadMore())
  await settle(more, page(["c", "d"], 2))
  await render("other")
  await settle(other, page(["other"]))
  jest.setSystemTime(17000)
  await render()
  expect(fetchMock).toHaveBeenCalledTimes(3)
  await settle(refreshed, page(["fresh-default"]))
  expect(value.items[0].id).toBe("fresh-default")
})

it.each(["refresh first", "append first"])(
  "blocks load-more during an expired same-filter refresh (%s)",
  async (order) => {
    const first = pending(), other = pending(), refresh = pending(), more = pending()
    const ids = Array.from({ length: 48 }, (_, i) => `a-${i}`)
    fetchMock.mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(other.promise)
      .mockReturnValueOnce(refresh.promise)
      .mockReturnValueOnce(more.promise)
    await render("A")
    await settle(first, page(ids, 0, 60))
    jest.setSystemTime(17000)
    await render("B")
    await render("A")
    const refreshing = value.loading
    act(() => value.loadMore())
    const callsDuringRefresh = fetchMock.mock.calls.length
    const fresh = page(ids, 0, 60)
    fresh.items = fresh.items.map((item) => ({ ...item, title: "Refreshed tile" }))
    if (order === "refresh first") {
      await settle(refresh, fresh)
      await settle(more, page(["next"], 48, 60))
    } else {
      await settle(more, page(["next"], 48, 60))
      await settle(refresh, fresh)
    }
    await settle(other, page(["obsolete-B"]))
    expect(value.items).toEqual(fresh.items)
    expect(refreshing).toBe(true)
    expect(callsDuringRefresh).toBe(3)
    expect(value.loading).toBe(false)
    // Once the refresh finishes, pagination uses the refreshed base and server cursor.
    fetchMock.mockReturnValueOnce(Promise.resolve({ ok: true, json: async () => page(["next"], 48, 60) }))
    await act(async () => value.loadMore())
    expect(value.items).toEqual([...fresh.items, ...page(["next"]).items])
    expect(new URL(fetchMock.mock.calls[3][0], "http://localhost").searchParams.get("offset")).toBe("48")
  }
)

it("refuses an append captured from a first page that has since been replaced", async () => {
  const first = pending(), refresh = pending(), more = pending()
  fetchMock.mockReturnValueOnce(first.promise).mockReturnValueOnce(refresh.promise).mockReturnValueOnce(more.promise)
  await render("A")
  await settle(first, page(["old"], 0, 60))
  const oldLoadMore = value.loadMore
  await act(async () => value.retry())
  await settle(refresh, page(["fresh"], 0, 60))
  act(() => oldLoadMore())
  await settle(more, page(["next"], 1, 60))
  expect(value.items.map((item) => item.id)).toEqual(["fresh"])
})
