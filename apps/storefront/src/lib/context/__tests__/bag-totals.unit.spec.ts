/** @jest-environment jsdom */

import React, { act } from "react"
import { createRoot, Root } from "react-dom/client"
import type { HttpTypes } from "@medusajs/types"
import { BagProvider, useBag } from "../bag-context"
import { placeOrder, retrieveSettledCart, setBagQuantity, submitCheckout } from "@lib/data/cart"
import * as actions from "@lib/bag/actions"
import { cartSettlement } from "@lib/bag/actions"
import { readBagSnapshot, writeBagSnapshot } from "@lib/bag/snapshot"
import MobileCheckoutBar from "@modules/bag/components/mobile-checkout-bar"

const refresh = jest.fn()
const overlay = { open: jest.fn(), close: jest.fn() }
const search = new URLSearchParams()
let countryCode = "us"
const mockToast = { show: jest.fn(), dismiss: jest.fn() }
jest.mock("@lib/context/toast-context", () => ({ useToast: () => mockToast }))
jest.mock("next/navigation", () => ({
  useParams: () => ({ countryCode }),
  useRouter: () => ({ refresh }),
  useSearchParams: () => search,
  usePathname: () => "/us",
  unstable_rethrow: (error: Error) => { if (error.message === "NEXT_REDIRECT") throw error },
}))
jest.mock("@lib/data/cart", () => ({
  setBagQuantity: jest.fn(), retrieveSettledCart: jest.fn(), applyPromotions: jest.fn(),
  setPaymentMethodPricing: jest.fn(), saveCheckout: jest.fn(), submitCheckout: jest.fn(),
  updateLineItem: jest.fn(), deleteLineItem: jest.fn(), placeOrder: jest.fn(),
}))
jest.mock("@lib/data/delivery", () => ({ selectDeliveryWindow: jest.fn() }))
jest.mock("@lib/data/customer", () => ({ transferCart: jest.fn() }))
jest.mock("@lib/data/affiliate", () => ({ syncCartReferral: jest.fn(), applyReferralCode: jest.fn() }))
jest.mock("@lib/data/personalization", () => ({ reorderAction: jest.fn() }))
jest.mock("@lib/data/deals", () => ({ removeBundleFromBag: jest.fn(), addBundleToBag: jest.fn() }))
jest.mock("@lib/data/loyalty", () => ({ applyCartStoreCredit: jest.fn(), removeCartStoreCredit: jest.fn(), getCartStoreCredit: jest.fn() }))
jest.mock("@lib/hooks/use-url-overlay", () => ({
  BAG_PARAM: "bag", ADDRESS_PARAM: "address", FILTER_PARAM: "filters",
  MENU_PARAM: "menu", PRODUCT_PARAM: "product", SEARCH_PARAM: "search",
  useUrlOverlay: () => overlay,
}))
jest.mock("@lib/hooks/use-age-ok", () => ({ useAgeOk: () => true }))
jest.mock("@lib/motion/tokens", () => ({ haptic: jest.fn(), prefersReducedMotion: () => true }))
jest.mock("@lib/tracking/use-add-tracking", () => ({ useAddTracking: () => jest.fn() }))
jest.mock("@modules/design", () => ({ BagIcon: () => null }))

const cart = (quantity: number, total: number, second = 1) => ({
  id: "cart_test", currency_code: "usd", total,
  updated_at: `2026-10-11T00:00:0${second}.000Z`,
  items: [{ id: "item_test", variant_id: "variant_test", title: "Test item", unit_price: 20, quantity }],
}) as HttpTypes.StoreCart

let bag: ReturnType<typeof useBag>
function Probe() {
  bag = useBag()
  return React.createElement(MobileCheckoutBar)
}
let root: Root
let host: HTMLDivElement
const render = async (serverCart: HttpTypes.StoreCart | null) => {
  const props = {
    cart: serverCart, orderMinimum: 0, upsellFeatured: [], upsellCheap: [], children: null,
  }
  await act(async () => root.render(React.createElement(BagProvider, props, React.createElement(Probe))))
}
const text = () => host.textContent
const expectUpdating = () => {
  expect(bag.totalsSettled).toBe(false)
  expect(text()).toContain("Updating")
  expect(text()).not.toContain("$")
}

beforeEach(() => {
  countryCode = "us"
  jest.useFakeTimers()
  localStorage.clear()
  jest.resetAllMocks()
  cartSettlement.reset()
  jest.mocked(retrieveSettledCart).mockImplementation(() => new Promise(() => {}))
  jest.mocked(placeOrder).mockResolvedValue({ ok: false, outcome: "refused", message: "" })
  jest.mocked(submitCheckout).mockResolvedValue({ ok: true })
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  host = document.createElement("div")
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  jest.useRealTimers()
})

const deferred = <T>() => {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

it("does not settle from a refreshed prop, even when its quantities match", async () => {
  const read = deferred<HttpTypes.StoreCart | null>()
  jest.mocked(retrieveSettledCart).mockReturnValue(read.promise)
  jest.mocked(setBagQuantity).mockResolvedValue({ ok: true })
  await render(cart(1, 17.99))
  let request!: Promise<void>
  await act(async () => { request = bag.setQuantity("variant_test", 2) })
  expectUpdating()
  await render(cart(2, 17.99, 2))
  expectUpdating()
  await act(async () => { read.resolve(cart(2, 30.49, 3)); await request })
  expect(bag.totalsSettled).toBe(true)
  expect(text()).toContain("$30.49")
  await render(cart(1, 17.99))
  expect(text()).toContain("$30.49")
  expect(bag.count).toBe(2)
})

it("shows the total when the cart ends on another number than was asked for, because another tab changed it", async () => {
  jest.mocked(setBagQuantity).mockResolvedValue({ ok: true })
  jest.mocked(retrieveSettledCart).mockResolvedValue(cart(3, 47.99, 3))
  await render(cart(1, 17.99))
  await act(async () => { await bag.setQuantity("variant_test", 5) })
  expect(bag.quantityOf("variant_test")).toBe(3)
  expect(bag.totalsSettled).toBe(true)
  expect(text()).toContain("$47.99")
})

it("reconciles partial success followed by rejection without losing the confirmed quantity", async () => {
  const first = deferred<{ ok: true }>()
  const rejectedRead = deferred<HttpTypes.StoreCart | null>()
  jest.mocked(setBagQuantity).mockReturnValueOnce(first.promise).mockResolvedValueOnce({ ok: false, outcome: "refused", message: "Quantity unavailable" })
  jest.mocked(retrieveSettledCart).mockResolvedValueOnce(cart(2, 30.49, 2)).mockReturnValueOnce(rejectedRead.promise)
  await render(cart(1, 17.99))
  let request!: Promise<void>
  await act(async () => {
    request = bag.setQuantity("variant_test", 2)
    void bag.setQuantity("variant_test", 3)
    first.resolve({ ok: true })
  })
  expectUpdating()
  await act(async () => { rejectedRead.resolve(cart(2, 30.49, 2)); await request })
  expect(bag.count).toBe(2)
  expect(bag.quantityOf("variant_test")).toBe(2)
  expect(bag.totalsSettled).toBe(true)
  expect(text()).toContain("$30.49")
})

it("reconciles a lost response that followed a successful server mutation", async () => {
  const read = deferred<HttpTypes.StoreCart | null>()
  jest.mocked(setBagQuantity).mockRejectedValue(new Error("Lost response"))
  jest.mocked(retrieveSettledCart).mockReturnValue(read.promise)
  await render(cart(1, 17.99))
  let request!: Promise<void>
  await act(async () => { request = bag.setQuantity("variant_test", 2) })
  expectUpdating()
  await act(async () => { read.resolve(cart(2, 30.49, 2)); await request })
  expect(bag.count).toBe(2)
  expect(bag.totalsSettled).toBe(true)
  expect(text()).toContain("$30.49")
})

it("hides stale counts and totals after rejection until a read succeeds", async () => {
  jest.mocked(setBagQuantity).mockResolvedValue({ ok: false, outcome: "refused", message: "Unavailable" })
  jest.mocked(retrieveSettledCart).mockRejectedValueOnce(new Error("Offline")).mockResolvedValueOnce(cart(1, 17.99))
  await render(cart(1, 17.99))
  await act(async () => { await bag.setQuantity("variant_test", 2) })
  expectUpdating()
  expect(text()).not.toMatch(/\d items?/)
  // The refusal rolls the displayed quantity back at once; only the money waits for the read.
  expect(bag.liveCount).toBe(1)
  expect(bag.quantityOf("variant_test")).toBe(1)
  await act(async () => { await cartSettlement.reconcile() })
  expect(bag.liveCount).toBe(1)
  expect(bag.count).toBe(1)
  expect(bag.totalsSettled).toBe(true)
})

const cartWriters: Array<[string, () => Promise<unknown>]> = [
  ["cart transfer", () => actions.transferCart()],
  ["referral promotion", () => actions.syncCartReferral()],
  ["typed referral promotion", () => actions.applyReferralCode(null, new FormData())],
  ["reorder", () => actions.reorderAction("order_test")],
  ["credit repair", () => actions.getCartStoreCredit("cart_test")],
  ["promotion add", () => actions.applyPromotions(["TEST"])],
  ["promotion remove", () => actions.applyPromotions([])],
  ["bundle remove", () => actions.removeBundleFromBag("bundle_test")],
  ["bundle add", () => actions.addBundleToBag({ countryCode: "us", dealId: "deal_test", variationIndex: 0, selections: [] })],
  ["credit apply", () => actions.applyCartStoreCredit("cart_test", null)],
  ["credit remove", () => actions.removeCartStoreCredit("cart_test")],
  ["payment method", () => actions.setPaymentMethodPricing("cart_test", "pp_example")],
  ["legacy quantity", () => actions.updateLineItem({ lineId: "item_test", quantity: 2 })],
  ["legacy remove", () => actions.deleteLineItem("item_test")],
  ["checkout details", () => actions.saveCheckout({ cartId: "cart_test", fields: {} }, jest.fn())],
  ["checkout", () => actions.submitCheckout({ cartId: "cart_test", fields: {}, shownTotal: 17.99, shownGoods: "" }, jest.fn())],
  ["delivery window", () => actions.selectDeliveryWindow("2026-12-27T18:00:00.000Z")],
  ["completion", () => actions.placeOrder("cart_test")],
]

it.each(cartWriters)("guards %s even when quantities did not change and the bag is closed", async (_name, mutate) => {
  const read = deferred<HttpTypes.StoreCart | null>()
  jest.mocked(retrieveSettledCart).mockReturnValue(read.promise)
  await render(cart(1, 17.99))
  let request!: Promise<unknown>
  await act(async () => { request = mutate() })
  bag.closeBag()
  expectUpdating()
  expect(text()).not.toContain("1 item")
  await render(cart(1, 17.99, 2))
  expectUpdating()
  await act(async () => { read.resolve(cart(1, 12.49, 3)); await request })
  expect(bag.totalsSettled).toBe(true)
  expect(text()).toContain("$12.49")
})

it.each(cartWriters)("reconciles a rejected or lost %s response before settling money", async (_name, mutate) => {
  for (const writerModule of ["@lib/data/cart", "@lib/data/delivery", "@lib/data/customer", "@lib/data/affiliate", "@lib/data/personalization", "@lib/data/deals", "@lib/data/loyalty"]) {
    for (const writer of Object.values(jest.requireMock(writerModule))) {
      if (jest.isMockFunction(writer) && writer !== retrieveSettledCart) writer.mockRejectedValueOnce(new Error("Lost response"))
    }
  }
  const read = deferred<HttpTypes.StoreCart | null>()
  jest.mocked(retrieveSettledCart).mockReturnValue(read.promise)
  await render(cart(1, 17.99))
  let request!: Promise<unknown>
  await act(async () => { request = mutate().catch(() => undefined) })
  bag.closeBag()
  expectUpdating()
  await render(cart(1, 17.99, 2))
  expectUpdating()
  await act(async () => { read.resolve(cart(1, 12.49, 3)); await request })
  expect(bag.totalsSettled).toBe(true)
  expect(text()).toContain("$12.49")
})

it.each([
  ["completion", () => actions.placeOrder("cart_test")],
  ["checkout", () => actions.submitCheckout({ cartId: "cart_test", fields: {}, shownTotal: 17.99, shownGoods: "" }, jest.fn())],
])("forgets the cart once a %s made it an order, and does not read it once more", async (_name, order) => {
  // The way to the page of the order. Next runs one server action at a time, so a read that follows would hold that page back.
  const placed = new Error("NEXT_REDIRECT")
  jest.mocked(placeOrder).mockRejectedValue(placed)
  jest.mocked(submitCheckout).mockRejectedValue(placed)
  writeBagSnapshot(cart(1, 17.99))
  await expect(order()).rejects.toBe(placed)
  expect(retrieveSettledCart).not.toHaveBeenCalled()
  expect(readBagSnapshot()).toBeNull()
  expect(cartSettlement.getSnapshot()).toMatchObject({ active: 0, unresolved: false, cart: undefined })
})

it("hides the old amount while a newer stored snapshot supplies the quantities", async () => {
  writeBagSnapshot(cart(3, 45.49, 3))
  await render(cart(1, 17.99))
  expectUpdating()
  await render(cart(3, 45.49, 3))
  expect(bag.totalsSettled).toBe(true)
  expect(text()).toContain("$45.49")
})

it("does not restore a different cart's snapshot", async () => {
  writeBagSnapshot({ ...cart(3, 45.49, 3), id: "cart_other" })
  await render(cart(1, 17.99))
  expect(bag.totalsSettled).toBe(true)
  expect(text()).toContain("$17.99")
})

it("does not let an older reconciliation response settle a newer mutation", async () => {
  const oldRead = deferred<HttpTypes.StoreCart | null>()
  const newRead = deferred<HttpTypes.StoreCart | null>()
  jest.mocked(setBagQuantity).mockResolvedValue({ ok: true })
  jest.mocked(retrieveSettledCart).mockReturnValueOnce(oldRead.promise).mockReturnValueOnce(newRead.promise)
  await render(cart(1, 17.99))
  let first!: Promise<void>
  let second!: Promise<unknown>
  await act(async () => { first = bag.setQuantity("variant_test", 2) })
  await act(async () => { second = actions.applyPromotions(["TEST"]) })
  await act(async () => { oldRead.resolve(cart(2, 30.49, 2)); await first })
  expectUpdating()
  await act(async () => { newRead.resolve(cart(2, 25.49, 3)); await second })
  expect(bag.count).toBe(2)
  expect(text()).toContain("$25.49")
})

it("settles concurrent variant changes from one final server cart", async () => {
  const initial = cart(1, 35.99)
  initial.items!.push({ ...initial.items![0], id: "item_second", variant_id: "variant_second" })
  const finalCart = cart(2, 65.99, 3)
  finalCart.items!.push({ ...initial.items![1], quantity: 2 })
  jest.mocked(setBagQuantity).mockResolvedValue({ ok: true })
  jest.mocked(retrieveSettledCart).mockResolvedValue(finalCart)
  await render(initial)
  await act(async () => { await Promise.all([bag.setQuantity("variant_test", 2), bag.setQuantity("variant_second", 2)]) })
  expect(bag.count).toBe(4)
  expect(bag.totalsSettled).toBe(true)
  expect(text()).toContain("$65.99")
})

it("uses the new line id for Undo after removing a line", async () => {
  jest.mocked(setBagQuantity).mockResolvedValue({ ok: true })
  const empty = { ...cart(0, 0, 2), items: [] }
  const restoredCart = cart(1, 17.99, 3)
  restoredCart.items![0].id = "item_readded"
  jest.mocked(retrieveSettledCart).mockResolvedValueOnce(empty).mockResolvedValueOnce(restoredCart)
  await render(cart(1, 17.99))
  await act(async () => { await bag.setQuantity("variant_test", 0) })
  expect(bag.count).toBe(0)
  await act(async () => { await bag.setQuantity("variant_test", 1) })
  expect(jest.mocked(setBagQuantity).mock.calls[1][0].lineId).toBeNull()
  expect(bag.count).toBe(1)
  expect(text()).toContain("$17.99")
})


it.each(["success", "refusal", "rejection"])("releases variant busy after country replacement invalidates a deferred %s", async outcome => {
  const old = deferred<Awaited<ReturnType<typeof setBagQuantity>>>()
  jest.mocked(setBagQuantity).mockReturnValueOnce(old.promise)
  jest.mocked(retrieveSettledCart).mockResolvedValue(cart(2, 30.49, 2))
  await render(cart(1, 17.99))
  let request!: Promise<void>
  await act(async () => { request = bag.setQuantity("variant_test", 2) })
  expect(bag.isBusy("variant_test")).toBe(true)
  countryCode = "ca"
  await render(cart(1, 17.99))
  await act(async () => {
    if (outcome === "rejection") old.reject(new Error("obsolete transport"))
    else old.resolve(outcome === "success" ? { ok: true } : { ok: false, outcome: "refused", message: "Obsolete refusal." })
    await request
  })
  expect(bag.isBusy("variant_test")).toBe(false)
  expect(bag.busy).toBe(false)
  expect(mockToast.show).not.toHaveBeenCalled()
})
