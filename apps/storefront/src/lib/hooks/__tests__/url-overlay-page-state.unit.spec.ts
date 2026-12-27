/** @jest-environment jsdom */
import { FILTER_PARAM, useUrlOverlay as urlOverlay } from "@lib/hooks/use-url-overlay"
import { emptyFilters, serializeFilters, SORT_OPTIONS, type Filters } from "@lib/util/catalog-filters"
import { commitFilters } from "@modules/store/components/catalog-browser/commit"

// QA 2026-12-08 (phone filters): the filter sheet is an overlay opened with a history push. Choosing filters and a
// sort inside it rewrites that pushed entry; "Show N results" then went BACK to the entry from before the sheet
// opened, so the URL reset to /us/store and every product showed. Closing must keep what changed while it was open.

jest.mock("react", () => ({ ...jest.requireActual("react"), useCallback: (fn: unknown) => fn, useMemo: (make: () => unknown) => make() }))

const overlay = urlOverlay()

const closeAndSettle = async (param: string) => {
  const before = window.location.href
  const popped = new Promise<void>((resolve) => window.addEventListener("popstate", () => resolve(), { once: true }))
  overlay.close(param)
  if (window.location.href === before) await popped
}

const back = () =>
  new Promise<void>((resolve) => {
    window.addEventListener("popstate", () => resolve(), { once: true })
    window.history.back()
  })
const forward = () =>
  new Promise<void>((resolve) => {
    window.addEventListener("popstate", () => resolve(), { once: true })
    window.history.forward()
  })

const search = () => new URL(window.location.href).searchParams

beforeEach(() => {
  window.history.replaceState(null, "", "/us/store")
})

// Every sort the sheet offers, alone and with each strain type and the stock switch.
const combos: Array<Partial<Filters>> = SORT_OPTIONS.flatMap((o) => [
  { sort: o.value },
  ...["indica", "sativa", "hybrid", "cbd"].map((strain) => ({ sort: o.value, strain: [strain] })),
  { sort: o.value, strain: ["indica", "hybrid"], inStock: true },
]).filter((patch) => Object.keys(patch).length > 1 || patch.sort !== "newest")

it.each(combos)("keeps filters and sort chosen inside the sheet when it closes (%o)", async (patch) => {
  overlay.open(FILTER_PARAM, "filter")
  const next: Filters = { ...emptyFilters(), ...patch }
  commitFilters("/us/store", next)
  await closeAndSettle(FILTER_PARAM)
  expect(search().has(FILTER_PARAM)).toBe(false)
  const expected = new URLSearchParams(serializeFilters(next))
  expected.forEach((value, key) => expect(search().getAll(key)).toContain(value))
  expect(window.location.search).not.toBe("")
})

it("keeps the shop Back marker through opening, filtering and replacing an overlay", async () => {
  history.replaceState({ rfShopBack: true }, "", "/us/brands/alien-labs")
  overlay.open(FILTER_PARAM, "filter")
  expect(history.state?.rfShopBack).toBe(true)
  commitFilters(location.pathname, { ...emptyFilters(), inStock: true })
  expect(history.state?.rfShopBack).toBe(true)
  overlay.open(FILTER_PARAM, "sort")
  await closeAndSettle(FILTER_PARAM)
  expect(history.state?.rfShopBack).toBe(true)
})

it("Back after closing returns to the unfiltered page and Forward restores the filtered one", async () => {
  overlay.open(FILTER_PARAM, "filter")
  commitFilters("/us/store", { ...emptyFilters(), strain: ["indica"] })
  await closeAndSettle(FILTER_PARAM)
  const filtered = window.location.search
  await back()
  expect(window.location.search).toBe("")
  await forward()
  expect(window.location.search).toBe(filtered)
})

it("closing an unchanged sheet still goes back, leaving no extra entry", async () => {
  overlay.open(FILTER_PARAM, "filter")
  await closeAndSettle(FILTER_PARAM)
  expect(window.location.search).toBe("")
})
