/** @jest-environment jsdom */
import { BAG_PARAM, PRODUCT_PARAM, useUrlOverlay as urlOverlay } from "@lib/hooks/use-url-overlay"

// Owner direction 2026-12-04 (cart): after adding several products one after another (each opened from the sheet of
// the one before, through "Customers also bought"), closing the product view must close it, never reveal the previous
// product's view. One overlay is one history entry: opening another product while one is open replaces it.

jest.mock("react", () => ({ ...jest.requireActual("react"), useCallback: (fn: unknown) => fn, useMemo: (make: () => unknown) => make() }))

// The hook only memoises two functions (useCallback and useMemo are mocked above), so it can be called outside a component here.
const overlay = urlOverlay()
const product = () => new URL(window.location.href).searchParams.get(PRODUCT_PARAM)

// jsdom's history.back() is asynchronous and fires popstate; wait for it.
const back = () =>
  new Promise<void>((resolve) => {
    window.addEventListener("popstate", () => resolve(), { once: true })
    window.history.back()
  })

const closeAndSettle = async (param: string) => {
  const before = window.location.href
  // Listen first: a close that goes back settles on popstate, which jsdom fires asynchronously (later under load).
  const popped = new Promise<void>((resolve) => window.addEventListener("popstate", () => resolve(), { once: true }))
  overlay.close(param)
  // A replace changes the address at once; a back has not changed it yet, so wait for its popstate (no timer race).
  if (window.location.href === before) await popped
  return before
}

beforeEach(async () => {
  window.history.replaceState(null, "", "/us/store")
})

it("replaces the open product when another product is opened, so closing returns to the page", async () => {
  overlay.open(PRODUCT_PARAM, "product-a")
  const opened = window.history.length
  overlay.open(PRODUCT_PARAM, "product-b")
  overlay.open(PRODUCT_PARAM, "product-c")
  expect(product()).toBe("product-c")
  // One history entry for the whole chain of products.
  expect(window.history.length).toBe(opened)
  await closeAndSettle(PRODUCT_PARAM)
  expect(product()).toBeNull()
  expect(window.location.pathname).toBe("/us/store")
})

it("the browser Back button also leaves every product view at once", async () => {
  overlay.open(PRODUCT_PARAM, "product-a")
  overlay.open(PRODUCT_PARAM, "product-b")
  await back()
  expect(product()).toBeNull()
})

it("reopening the same product adds no history entry", () => {
  overlay.open(PRODUCT_PARAM, "product-a")
  // Measured after the first open: an earlier test's Back leaves forward entries that the first push drops.
  const opened = window.history.length
  overlay.open(PRODUCT_PARAM, "product-a")
  expect(window.history.length).toBe(opened)
})

it("still swaps the product for the cart with a replace", async () => {
  overlay.open(PRODUCT_PARAM, "product-a")
  const opened = window.history.length
  overlay.open(BAG_PARAM, "1")
  expect(window.history.length).toBe(opened)
  expect(product()).toBeNull()
  await closeAndSettle(BAG_PARAM)
  expect(new URL(window.location.href).searchParams.get(BAG_PARAM)).toBeNull()
})
