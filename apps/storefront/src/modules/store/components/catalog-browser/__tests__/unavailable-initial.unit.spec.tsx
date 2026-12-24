/** @jest-environment jsdom */
import React, { act } from "react"
import { createRoot } from "react-dom/client"
import { emptyFilters } from "@lib/util/catalog-filters"
import type { CatalogItem } from "@lib/data/catalog"
import { unavailablePage, type CatalogPage } from "@lib/util/catalog-page"
import { CatalogResults, useCatalogResults } from "../use-catalog-results"

// Speed lane: when the server render could not read a listing (a slow or failing backend on a first visit), the page is
// still answered (never the error page) with an "unavailable" listing, and the browser loads the default view itself.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const fetchMock = jest.fn()
let value: CatalogResults
let root: ReturnType<typeof createRoot>
function Hook() {
  value = useCatalogResults({ countryCode: "us", scope: "category:flower", filters: emptyFilters(), initial: unavailablePage() })
  return null
}
const answer = (page: CatalogPage) => ({ ok: true, json: async () => page }) as Response
beforeEach(() => {
  jest.spyOn(Math, "random").mockReturnValue(0) // no spread: the first ask goes out at once
  fetchMock.mockReset()
  global.fetch = fetchMock
  root = createRoot(document.createElement("div"))
})
afterEach(() => {
  act(() => root.unmount())
  jest.useRealTimers()
  jest.restoreAllMocks()
})

it("asks /api/catalog for the default view at once and keeps the count unknown until it arrives", async () => {
  let resolve!: (r: Response) => void
  fetchMock.mockReturnValue(new Promise<Response>((r) => (resolve = r)))
  await act(async () => root.render(<Hook />))
  expect(fetchMock).toHaveBeenCalledTimes(1)
  expect(String(fetchMock.mock.calls[0][0])).toContain("scope=category%3Aflower")
  expect(String(fetchMock.mock.calls[0][0])).toContain("offset=0")
  expect(value.loading).toBe(true)
  expect(value.unknown).toBe(true)
  const page = { ...unavailablePage(), unavailable: undefined, items: [{ id: "a" } as CatalogItem], total: 1 }
  await act(async () => resolve(answer(page)))
  expect(value.items.map((i) => i.id)).toEqual(["a"])
  expect(value.unknown).toBe(false)
  expect(value.loading).toBe(false)
})

it("retries once on its own, then shows the retry, never a false empty listing, when the browser read fails too", async () => {
  jest.useFakeTimers()
  fetchMock.mockRejectedValueOnce(new Error("offline"))
  fetchMock.mockResolvedValueOnce({ ok: false, status: 503, headers: new Headers() } as Response)
  await act(async () => root.render(<Hook />))
  expect(fetchMock).toHaveBeenCalledTimes(1)
  expect(value.error).toBe(false)
  await act(async () => jest.advanceTimersByTime(2000))
  expect(fetchMock).toHaveBeenCalledTimes(2)
  await act(async () => jest.advanceTimersByTime(60_000))
  expect(fetchMock).toHaveBeenCalledTimes(2) // one automatic retry only
  expect(value.error).toBe(true)
  expect(value.unknown).toBe(true)
  fetchMock.mockResolvedValueOnce(answer({ ...unavailablePage(), unavailable: undefined, total: 0 }))
  await act(async () => value.retry())
  expect(fetchMock).toHaveBeenCalledTimes(3) // the shopper's own retry is immediate
  expect(value.error).toBe(false)
  expect(value.unknown).toBe(false)
})
