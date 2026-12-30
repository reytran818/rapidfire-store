/** @jest-environment jsdom */
import React, { act } from "react"
import { createRoot, Root } from "react-dom/client"

// QA F8 (2026-12-30): the very first add of a visit makes the cart, and the browser learns the cart only from the answer. A page
// left before that answer (a reload 2.5 s after the press on a slow phone) showed an empty cart and the add was gone without
// a word. While that first add is saved the page asks before it is left and leaves a note in the tab's memory; the next page
// says plainly that the add could not be confirmed when its cart is empty.
// REAL quantity action, REAL write queue and settlement; only the backend SDK and cookies are mocked.

// The cart cookie the server actions read (jest.mock factories may only reach `mock`-prefixed variables).
const mockCookie: { id: string | undefined } = { id: "cart_a" }
jest.mock("server-only", () => ({}), { virtual: true })
jest.mock("@lib/config", () => ({
  sdk: { client: { fetch: jest.fn() }, store: { cart: { create: jest.fn(), createLineItem: jest.fn(), updateLineItem: jest.fn(), deleteLineItem: jest.fn() } } },
}))
jest.mock("@lib/data/cookies", () => ({
  getCartId: async () => mockCookie.id,
  setCartId: async (id: string) => { mockCookie.id = id },
  getAuthHeaders: async () => ({}),
  getCacheTag: async () => "carts",
  getCacheOptions: async () => ({}),
}))
jest.mock("@lib/data/regions", () => ({ getRegion: async () => ({ id: "reg_us" }) }))
jest.mock("@lib/data/locale-actions", () => ({ getLocale: async () => null }))
jest.mock("@lib/data/affiliate", () => ({ syncCartReferral: jest.fn() }))
jest.mock("@lib/util/shopper-ip", () => ({ withShopperIp: (action: () => Promise<unknown>) => action() }))
jest.mock("next/cache", () => ({ revalidateTag: jest.fn() }))
jest.mock("next/navigation", () => ({
  useParams: () => ({ countryCode: "us" }),
  usePathname: () => "/us/store",
  useRouter: () => ({ refresh() {} }),
  redirect: jest.fn(),
  unstable_rethrow: () => undefined,
}))
jest.mock("@lib/hooks/use-url-search", () => ({ useStaticSearchParams: () => new URLSearchParams() }))
jest.mock("@lib/hooks/measure-height", () => ({ useMeasuredHeight: () => () => {} }))
jest.mock("@lib/hooks/use-url-overlay", () => ({
  BAG_PARAM: "bag",
  SEARCH_PARAM: "search",
  useUrlOverlay: () => ({ open() {}, close() {} }),
}))
jest.mock("@lib/hooks/use-age-ok", () => ({ useAgeOk: () => true }))
const toasts: string[] = []
let mockToastReady = true
const mockShow = ({ message }: { message: string }) => toasts.push(message)
const mockNoop = { show: () => 0 }
const mockReal = { show: mockShow }
jest.mock("@lib/context/toast-context", () => ({ useToast: () => (mockToastReady ? mockReal : mockNoop) }))
const mockAdded = jest.fn()
jest.mock("@lib/tracking/use-add-tracking", () => ({ useAddTracking: () => mockAdded }))
jest.mock("@lib/motion/tokens", () => ({ haptic: () => {} }))
jest.mock("@lib/revalidation/route-refresh", () => ({ useRouteRefresh: () => () => {} }))

// eslint-disable-next-line import/first
import type { HttpTypes } from "@medusajs/types"
// eslint-disable-next-line import/first
import { sdk } from "@lib/config"
// eslint-disable-next-line import/first
import { cartSettlement } from "@lib/bag/queue"
// eslint-disable-next-line import/first
import { BagProvider, useBag } from "@lib/context/bag-context"
// eslint-disable-next-line import/first
import { LOST_ADD_MESSAGE } from "@lib/bag/unsaved-add"

const deferred = <T,>() => {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((yes) => { resolve = yes })
  return { promise, resolve }
}
// The backend: how many of the item the cart holds, null when there is no cart.
let held: number | null
const stored = () =>
  held === null ? null : ({
    id: "cart_a", region_id: "reg_us", currency_code: "usd", total: held * 20, updated_at: "2026-12-25T12:00:00Z",
    items: held === 0 ? [] : [{ id: "item_a", product_id: "product_test", variant_id: "variant_test", title: "Test item", unit_price: 20, quantity: held }],
  }) as unknown as HttpTypes.StoreCart

let bag: ReturnType<typeof useBag>
function Probe() {
  bag = useBag()
  return null
}
let root: Root
const render = (cart: HttpTypes.StoreCart | null, ready: boolean) =>
  act(() => root.render(<BagProvider cart={cart} ready={ready} orderMinimum={0} upsellCheap={[]} upsellFeatured={[]}><Probe /></BagProvider>))
const settle = () => act(async () => { for (let i = 0; i < 200; i++) await Promise.resolve() })
const refusal = () => Object.assign(new Error("Not enough stock"), { status: 400 })
const add = (quantity = 1) => act(() => { void bag.add("variant_test", quantity) })
const shown = () => bag.quantityOf("variant_test")

beforeEach(() => {
  jest.useFakeTimers()
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  localStorage.clear()
  jest.resetAllMocks()
  toasts.length = 0
  mockCookie.id = "cart_a"
  cartSettlement.reset()
  const { cart } = sdk.store
  jest.mocked(sdk.client.fetch).mockImplementation(async () => ({ cart: stored() }))
  jest.mocked(cart.create).mockImplementation(async () => { held = 0; return { cart: stored()! } })
  jest.mocked(cart.createLineItem).mockImplementation(async (_, line) => { held = (held ?? 0) + line.quantity; return { cart: stored()! } })
  jest.mocked(cart.updateLineItem).mockImplementation(async (_, __, line) => { held = line.quantity!; return { cart: stored()! } })
  jest.mocked(cart.deleteLineItem).mockImplementation(async () => { held = 0; return {} as never })
  root = createRoot(document.createElement("div"))
})
afterEach(() => {
  act(() => root.unmount())
  jest.useRealTimers()
})

it("puts an add on top of what the cart holds when the page does not know the cart yet", async () => {
  held = 2
  render(null, false)
  add()
  expect(shown()).toBe(1) // at once
  await settle()
  expect(held).toBe(3)
  expect([shown(), bag.totalsSettled]).toEqual([3, true])
  expect(mockAdded.mock.calls).toEqual([["variant_test", 1]])
})


const note = () => sessionStorage.getItem("rf-add")
const leaving = () => {
  const event = new Event("beforeunload", { cancelable: true })
  window.dispatchEvent(event)
  return event.defaultPrevented
}

beforeEach(() => { sessionStorage.clear(); mockToastReady = true })

it("asks before the page is left, and keeps a note, only while the first add is still being saved", async () => {
  held = null
  const gate = deferred<void>()
  jest.mocked(sdk.client.fetch).mockImplementation(async () => ({ cart: stored() }))
  jest.mocked(sdk.store.cart.create).mockImplementation(async () => { await gate.promise; held = 0; return { cart: stored()! } })
  mockCookie.id = undefined
  render(null, true)
  expect([note(), leaving()]).toEqual([null, false])
  add()
  await settle()
  expect(note()).not.toBeNull()
  expect(leaving()).toBe(true)
  gate.resolve()
  await settle()
  expect([held, note(), leaving()]).toEqual([1, null, false])
})

it("asks nothing for a change to a cart the browser already knows", async () => {
  held = 1
  const gate = deferred<void>()
  jest.mocked(sdk.store.cart.updateLineItem).mockImplementation(async (_, __, line) => { await gate.promise; held = line.quantity!; return { cart: stored()! } })
  render(stored(), true)
  act(() => { void bag.setQuantity("variant_test", 2) })
  await settle()
  expect([note(), leaving()]).toEqual([null, false])
  gate.resolve()
  await settle()
})

it("clears the note when the first add is refused", async () => {
  held = null
  mockCookie.id = undefined
  jest.mocked(sdk.store.cart.create).mockImplementation(async () => { held = 0; return { cart: stored()! } })
  jest.mocked(sdk.store.cart.createLineItem).mockRejectedValue(refusal())
  render(null, true)
  add()
  await settle()
  expect([note(), leaving()]).toEqual([null, false])
})

describe("the page that comes after a page left during the first add", () => {
  it("says plainly that the add could not be confirmed when the cart is empty", async () => {
    sessionStorage.setItem("rf-add", String(Date.now()))
    render(null, true)
    await settle()
    expect(toasts).toEqual([LOST_ADD_MESSAGE])
    expect(note()).toBeNull()
  })

  it("keeps the note while the toast context is still a no-op during hydration, then shows it", async () => {
    sessionStorage.setItem("rf-add", String(Date.now()))
    mockToastReady = false
    render(null, true)
    await settle()
    expect(toasts).toEqual([])
    expect(note()).not.toBeNull()
    mockToastReady = true
    render(null, true)
    await settle()
    expect(toasts).toEqual([LOST_ADD_MESSAGE])
    expect(note()).toBeNull()
  })

  it("waits for the shell's answer before it judges", async () => {
    sessionStorage.setItem("rf-add", String(Date.now()))
    render(null, false)
    await settle()
    expect(toasts).toEqual([])
    render(null, true)
    await settle()
    expect(toasts).toEqual([LOST_ADD_MESSAGE])
  })

  it("says nothing when the cart holds the add", async () => {
    held = 1
    sessionStorage.setItem("rf-add", String(Date.now()))
    render(stored(), true)
    await settle()
    expect(toasts).toEqual([])
    expect(note()).toBeNull()
  })

  it("does not judge a first add of this very page that is still on its way when the shell answers", async () => {
    held = null
    mockCookie.id = undefined
    const gate = deferred<void>()
    jest.mocked(sdk.store.cart.create).mockImplementation(async () => { await gate.promise; held = 0; return { cart: stored()! } })
    render(null, false)
    add()
    await settle()
    render(null, true)
    await settle()
    expect(toasts).toEqual([])
    gate.resolve()
    await settle()
    expect([held, toasts, note()]).toEqual([1, [], null])
  })
})
