/** @jest-environment jsdom */
import React, { act } from "react"
import { createRoot, Root } from "react-dom/client"

// QA 2026-12-25: a customer with 2 of a product in the cart opens its page and presses "Add" before the page knows the
// cart (a slow phone, or the press the head script kept for a button without its script). Counted from 0 that press set
// the cart to 1. It must come on top of what the cart holds.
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
jest.mock("@lib/context/toast-context", () => ({ useToast: () => ({ show: ({ message }: { message: string }) => toasts.push(message) }) }))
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
/** Long enough for the cart to be read again after a failed read. */
const later = () => act(async () => { await jest.advanceTimersByTimeAsync(10_000) })
const refusal = () => Object.assign(new Error("Not enough stock"), { status: 400 })
/** The cart is read before the add, by the action itself and after it. */
const reads = (...answers: ("ok" | "offline" | Promise<void>)[]) => answers.forEach((answer) =>
  jest.mocked(sdk.client.fetch).mockImplementationOnce(async () => {
    if (answer === "offline") throw new Error("offline")
    if (answer !== "ok") await answer
    return { cart: stored() }
  }))
const add = (quantity = 1) => act(() => { void bag.add("variant_test", quantity) })
const written = () => [sdk.store.cart.createLineItem, sdk.store.cart.updateLineItem, sdk.store.cart.deleteLineItem].reduce((sum, call) => sum + jest.mocked(call).mock.calls.length, 0)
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

const stockMessage = "There’s less in stock than you selected. Reduce the quantity or remove an item."

it("lets the backend accept an early add above an old hint after counting existing units", async () => {
  held = 2
  render(null, false)
  await act(async () => { await bag.add("variant_test", 1, { stock: 2 }) })
  expect([written(), shown(), bag.totalsSettled]).toEqual([1, 3, true])
  expect(toasts).toEqual([])
})

function addLiveBundle() {
  const live = stored()!
  live.items!.push({ ...live.items![0], id: "bundle", quantity: 1, metadata: { bundle: { instance_id: "bundle" } } })
  jest.mocked(sdk.client.fetch).mockImplementation(async (url) => url === "/store/products"
    ? { products: [{ variants: [{ id: "variant_test", manage_inventory: true, inventory_quantity: 2 }] }] }
    : { cart: live })
}

it.each([true, false])("the action sees a bundle added after the press (early %s)", async (early) => {
  held = 1
  render(early ? null : stored(), !early)
  if (early) reads("ok")
  addLiveBundle()
  await act(async () => { await bag.add("variant_test", 1, { stock: 2 }) })
  expect([written(), shown(), bag.totalsSettled]).toEqual([0, 1, true])
  expect(toasts).toEqual([stockMessage])
})

it("uses stock from a second early press when combining taps", async () => {
  held = 1
  addLiveBundle()
  render(null, false)
  add()
  act(() => { void bag.add("variant_test", 1, { stock: 2 }) })
  await settle()
  expect([written(), shown()]).toEqual([0, 1])
  expect(toasts).toEqual([stockMessage])
})

it("keeps the catalog limit when a minus leaves one early add", async () => {
  held = 2
  addLiveBundle()
  render(null, false)
  act(() => { void bag.add("variant_test", 2, { stock: 2 }) })
  add(-1)
  await settle()
  expect([written(), shown()]).toEqual([0, 2])
  expect(toasts).toEqual([stockMessage])
})

it("allows a reduction still above stock and an increase with unknown stock", async () => {
  held = 3
  render(stored(), true)
  await act(async () => { await bag.add("variant_test", -1, { stock: 1 }) })
  expect(held).toBe(2)
  add()
  await settle()
  expect([held, shown(), written()]).toEqual([3, 3, 2])
  expect(toasts).toEqual([])
})

it("counts every press made before the cart is known, also one that takes the add back", async () => {
  held = 2
  render(null, false)
  add()
  add()
  add()
  await settle()
  expect([held, shown(), bag.totalsSettled]).toEqual([5, 5, true])

  act(() => { void bag.setQuantity("variant_test", 4) }) // known now: an ordinary change
  await settle()
  expect([held, shown(), bag.totalsSettled]).toEqual([4, 4, true])
})

it("leaves the cart as it was when the only add is taken back, and offers no Undo for it", async () => {
  held = 2
  render(null, false)
  add()
  add(-1)
  await settle()
  expect([held, shown(), bag.totalsSettled]).toEqual([2, 2, true])
  expect(written()).toBe(0)
  expect(toasts).toEqual([])
})

it("does not lose an add when the cart holds exactly as many as were pressed", async () => {
  held = 1
  render(null, false)
  const other = deferred<void>()
  void cartSettlement.mutate(() => other.promise) // another change goes first
  add()
  render(stored(), true) // the shell's answer, read before the add
  other.resolve()
  await settle()
  expect([held, shown(), bag.totalsSettled]).toEqual([2, 2, true])
})

it("starts a cart when there is none, and keeps it when the shell's earlier answer says there is none", async () => {
  held = null
  mockCookie.id = undefined
  render(null, false)
  add()
  await settle()
  render(null, true)
  await settle()
  expect([held, shown(), bag.totalsSettled]).toEqual([1, 1, true])
})

it("goes back when the shop refuses the add, and counts from the cart after that", async () => {
  held = 2
  render(null, false)
  jest.mocked(sdk.store.cart.updateLineItem).mockRejectedValueOnce(refusal())
  add()
  await settle()
  expect([held, shown(), bag.totalsSettled]).toEqual([2, 2, true])
  expect(toasts).toHaveLength(1)
  add()
  await settle()
  expect([held, shown(), bag.totalsSettled]).toEqual([3, 3, true])
})

it("sends a press made right after a refusal, also when it equals what the cart holds", async () => {
  held = 1
  render(null, false)
  const read = deferred<void>()
  jest.mocked(sdk.store.cart.updateLineItem).mockRejectedValueOnce(refusal())
  reads("ok", "ok", read.promise)
  add()
  await settle() // refused, and the read after it is still on its way
  add()
  read.resolve()
  await settle()
  expect([held, shown(), bag.totalsSettled]).toEqual([2, 2, true])
})

it.each([[4, 4], [1, 1]])("knows the new number when the read after the add fails: %i is asked for next", async (next, expected) => {
  held = 2
  render(null, false)
  reads("ok", "ok", "offline")
  add()
  await settle()
  expect([held, shown(), bag.totalsSettled]).toEqual([3, 3, false])
  act(() => { void bag.setQuantity("variant_test", next) })
  await later()
  expect([held, shown(), bag.totalsSettled]).toEqual([expected, expected, true])
})

it.each([["had arrived", 3], ["had not arrived", 2]])("shows the whole number when the answer to an add is lost, and counts on from there: the add %s", async (_, after) => {
  held = 2
  render(null, false)
  jest.mocked(sdk.store.cart.updateLineItem).mockImplementationOnce(async () => { held = after; throw new Error("socket hang up") })
  reads("ok", "ok", "offline")
  add()
  await settle()
  expect(toasts).toHaveLength(1)
  expect([held, shown()]).toEqual([after, 3])
  add() // the customer presses again
  await later()
  expect([held, shown(), bag.totalsSettled]).toEqual([4, 4, true])
  expect(mockAdded.mock.calls).toEqual([["variant_test", 1]]) // not the whole cart
})

it("sends nothing when it cannot read the cart, so the customer can just press again", async () => {
  held = 2
  render(null, false)
  reads("offline", "offline")
  add()
  await settle()
  expect([held, shown(), written()]).toEqual([2, 0, 0])
  expect(toasts).toEqual(["We couldn’t confirm the change. Check your cart before trying again."])
  add()
  await later()
  expect([held, shown(), bag.totalsSettled]).toEqual([3, 3, true])
})

// The buttons were drawn with "1"; the cart has just been read, and "3" is not on the screen yet.
it.each([["+", 1, 4], ["-", -1, 2], ["- pressed twice", -2, 1]])("counts a %s from the right number in the moment the number changes", async (_, press, expected) => {
  held = 2
  render(null, false)
  jest.mocked(sdk.store.cart.updateLineItem).mockImplementationOnce(async (__, ___, line) => {
    expect(shown()).toBe(1)
    void bag.add("variant_test", press)
    held = line.quantity!
    return { cart: stored()! }
  })
  add()
  await settle()
  expect([held, shown(), bag.totalsSettled]).toEqual([expected, expected, true])
})

it("sends nothing when the browser got another cart right after this one was read", async () => {
  held = 2
  render(null, false)
  jest.mocked(sdk.client.fetch).mockImplementationOnce(async () => { mockCookie.id = "cart_b"; return { cart: stored() } })
  add()
  await settle()
  expect(written()).toBe(0)
  expect(toasts).toHaveLength(1)
})

it("counts from the cart after an add that was refused, made again and taken back", async () => {
  held = 2
  render(null, false)
  const read = deferred<void>()
  jest.mocked(sdk.store.cart.updateLineItem).mockRejectedValueOnce(refusal())
  reads("ok", "ok", read.promise)
  add()
  await settle()
  add()
  add(-1)
  read.resolve()
  await settle()
  expect([held, shown(), bag.totalsSettled]).toEqual([2, 2, true])
  add()
  await settle()
  expect([held, shown(), bag.totalsSettled]).toEqual([3, 3, true])
})

it("sends a press that takes back a change whose answer was lost", async () => {
  held = 2
  render(stored(), true)
  jest.mocked(sdk.store.cart.updateLineItem).mockImplementationOnce(async (_, __, line) => { held = line.quantity!; throw new Error("socket hang up") })
  reads("ok", "offline")
  add()
  await settle()
  expect([held, shown()]).toEqual([3, 3])
  add(-1)
  await later()
  expect([held, shown(), bag.totalsSettled]).toEqual([2, 2, true])
  expect(mockAdded).not.toHaveBeenCalled() // the add was never counted either
})
