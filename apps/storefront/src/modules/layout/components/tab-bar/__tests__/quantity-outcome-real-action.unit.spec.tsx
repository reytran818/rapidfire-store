/** @jest-environment jsdom */
import { variantStockOf } from "@lib/data/bag-stock"
import { ShopperMessage } from "@lib/util/action-result"
import React, { act } from "react"
import { createRoot, Root } from "react-dom/client"

// Review cart-live-fixes-2, finding 2: the REAL quantity action (lib/data/cart setBagQuantity, its error wrapper and the
// medusaError mapping) and the REAL write queue and settlement, with only the backend SDK mocked. A lost backend answer
// must keep the optimistic count (the change may have committed) until a successful read decides; a definite refusal
// rolls back before the reconciliation read answers.

jest.mock("@lib/data/bag-stock", () => ({ variantStockOf: jest.fn() }))
jest.mock("@lib/config", () => ({
  sdk: { client: { fetch: jest.fn() }, store: { cart: { createLineItem: jest.fn(), updateLineItem: jest.fn(), deleteLineItem: jest.fn() } } },
}))
jest.mock("@lib/data/cookies", () => ({
  getCartId: async () => "cart_test",
  getAuthHeaders: async () => ({}),
  getCacheTag: async () => "carts",
  getCacheOptions: async () => ({}),
}))
jest.mock("@lib/data/regions", () => ({ getRegion: jest.fn() }))
jest.mock("@lib/data/locale-actions", () => ({ getLocale: jest.fn() }))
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
jest.mock("@lib/tracking/use-add-tracking", () => ({ useAddTracking: () => () => {} }))
jest.mock("@lib/motion/tokens", () => ({ haptic: () => {} }))
jest.mock("@lib/revalidation/route-refresh", () => ({ useRouteRefresh: () => () => {} }))
jest.mock("@lib/context/shell-context", () => ({ useShell: () => ({ ready: true }) }))
jest.mock("@modules/common/components/localized-client-link", () => ({
  __esModule: true,
  default: ({ href, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement>) => <a href={href} {...props} />,
}))

// eslint-disable-next-line import/first
import type { HttpTypes } from "@medusajs/types"
// eslint-disable-next-line import/first
import { sdk } from "@lib/config"
// eslint-disable-next-line import/first
import { cartSettlement } from "@lib/bag/queue"
// eslint-disable-next-line import/first
import { BagProvider, useBag } from "@lib/context/bag-context"
// eslint-disable-next-line import/first
import TabBar, { ANNOUNCE_DELAY_MS } from ".."

const cart = (quantity: number, updated_at = "2026-10-11T12:00:00Z") =>
  ({
    id: "cart_test",
    currency_code: "usd",
    total: quantity * 20,
    updated_at,
    items: [{ id: "item_test", product_id: "product_test", variant_id: "variant_test", title: "Test item", product_title: "Test item", unit_price: 20, quantity }],
  }) as unknown as HttpTypes.StoreCart

const deferred = <T,>() => {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((yes) => { resolve = yes })
  return { promise, resolve }
}

let bag: ReturnType<typeof useBag>
function Probe() {
  bag = useBag()
  return null
}
let root: Root
let host: HTMLDivElement
const render = (value: HttpTypes.StoreCart | null, stock?: Record<string, number | null>) =>
  act(() =>
    root.render(
      <BagProvider cart={value} stock={stock} orderMinimum={0} upsellCheap={[]} upsellFeatured={[]}>
        <Probe />
        <TabBar />
      </BagProvider>
    )
  )
const badge = () => host.querySelector<HTMLElement>('[data-testid="tab-bag-count"]')
const shown = () => (badge() && !badge()!.hidden ? badge()!.textContent : null)
const status = () => host.querySelector<HTMLElement>('nav [role="status"]')!.textContent
const settleAnnouncement = () => act(() => jest.advanceTimersByTime(ANNOUNCE_DELAY_MS))
const fetch = () => jest.mocked(sdk.client.fetch)
const flush = async () => { for (let i = 0; i < 30; i++) await Promise.resolve() }

beforeEach(() => {
  jest.useFakeTimers()
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  localStorage.clear()
  jest.resetAllMocks()
  toasts.length = 0
  cartSettlement.reset()
  host = document.createElement("div")
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  jest.useRealTimers()
})

it.each([
  { stock: 3, before: 1, target: 2, fresh: 3, writes: 0 },
  { stock: 3, before: 1, target: 2, fresh: 4, writes: 1 },
  { stock: 3, before: 1, target: 2, fresh: null, writes: 1 },
  { stock: 3, before: 1, target: 2, fresh: "offline", writes: 1 },
  { stock: 4, before: 1, target: 2, writes: 1 },
  { stock: null, before: 1, target: 2, writes: 1 },
  { stock: 2, before: 2, target: 1, writes: 1 },
])("counts a delayed bundle before changing $before to $target with hint $stock and live stock $fresh", async ({ stock, before, target, fresh, writes }) => {
  const read = jest.mocked(variantStockOf)
  if (typeof fresh === "string") read.mockRejectedValue(new Error("Offline"))
  else read.mockResolvedValue({ variant_test: fresh ?? null })
  const live = cart(before)
  fetch().mockImplementation(async () => ({ cart: live }))
  jest.mocked(sdk.store.cart.updateLineItem).mockImplementation(async () => {
    live.items![0].quantity = target
    return { cart: live }
  })
  render(cart(before), { variant_test: stock })
  const delay = deferred<void>()
  let bundle!: Promise<void>
  let change!: Promise<void>
  await act(async () => {
    bundle = cartSettlement.mutate(async () => {
      await delay.promise
      live.items!.push({
        ...live.items![0], id: "bundle_member", quantity: 2, metadata: { bundle: { instance_id: "bundle" } },
      })
    })
    await flush()
    change = bag.setQuantity("variant_test", target)
    await flush()
  })
  expect(bag.quantityOf("variant_test")).toBe(target)
  expect(sdk.store.cart.updateLineItem).not.toHaveBeenCalled()
  await act(async () => {
    delay.resolve()
    await Promise.all([bundle, change])
  })
  expect(read).toHaveBeenCalledTimes(fresh === undefined ? 0 : 1)
  if (fresh !== undefined) expect(read).toHaveBeenCalledWith("us", ["product_test"])
  expect(sdk.store.cart.updateLineItem).toHaveBeenCalledTimes(writes)
  expect(bag.quantityOf("variant_test")).toBe(writes ? target : before)
  expect(bag.liveCount).toBe((writes ? target : before) + 2)
})

it("keeps the count when the backend committed but its answer was lost, then settles from the next successful read", async () => {
  // 1: the action's own pre-write read; 2: the reconciliation read (fails); 3: the retry read shows the committed 2.
  fetch()
    .mockResolvedValueOnce({ cart: cart(1) })
    .mockRejectedValueOnce(new TypeError("fetch failed"))
    .mockResolvedValueOnce({ cart: cart(2, "2026-10-11T12:03:00Z") })
  // The backend applies the change but its answer never reaches the action.
  jest.mocked(sdk.store.cart.updateLineItem).mockRejectedValue(new TypeError("fetch failed"))
  render(cart(1))
  await act(async () => {
    await bag.setQuantity("variant_test", 2)
  })
  expect(sdk.store.cart.updateLineItem).toHaveBeenCalledTimes(1)
  // Unknown outcome: never rolled back to 1, money still updating.
  expect(bag.liveCount).toBe(2)
  expect(bag.quantityOf("variant_test")).toBe(2)
  expect(bag.totalsSettled).toBe(false)
  expect(shown()).toBe("2")
  settleAnnouncement()
  expect(status()).toBe("2 in cart")
  expect(toasts).toEqual(["We couldn’t confirm the change. Check your cart before trying again."])
  // The bag's retry tick reconciles through the real settlement queue.
  await act(async () => {
    jest.advanceTimersByTime(3_000)
    await flush()
  })
  expect(fetch()).toHaveBeenCalledTimes(3)
  expect(bag.totalsSettled).toBe(true)
  expect(bag.liveCount).toBe(2)
  settleAnnouncement()
  expect(status()).toBe("2 in cart")
})

it("rolls a 5xx-after-commit back only if the next successful read says nothing changed", async () => {
  fetch()
    .mockResolvedValueOnce({ cart: cart(1) })
    .mockResolvedValueOnce({ cart: cart(1, "2026-10-11T12:04:00Z") })
  jest.mocked(sdk.store.cart.updateLineItem).mockRejectedValue(Object.assign(new Error("Bad gateway"), { status: 502 }))
  render(cart(1))
  await act(async () => {
    await bag.setQuantity("variant_test", 2)
  })
  // The read decided: the server still holds 1.
  expect(bag.totalsSettled).toBe(true)
  expect(bag.liveCount).toBe(1)
})

it("rolls a definite refusal back before the reconciliation read answers", async () => {
  const read = deferred<{ cart: HttpTypes.StoreCart }>()
  fetch().mockResolvedValueOnce({ cart: cart(1) }).mockReturnValueOnce(read.promise as never)
  jest.mocked(sdk.store.cart.updateLineItem).mockRejectedValue(Object.assign(new ShopperMessage("Only 1 left"), { status: 400 }))
  render(cart(1))
  let call!: Promise<void>
  await act(async () => {
    call = bag.setQuantity("variant_test", 2)
    await flush()
  })
  expect(fetch()).toHaveBeenCalledTimes(2)
  expect(bag.liveCount).toBe(1)
  expect(bag.totalsSettled).toBe(false)
  expect(toasts).toEqual(["Only 1 left"])
  settleAnnouncement()
  expect(status()).toBe("1 in cart")
  await act(async () => {
    read.resolve({ cart: cart(1) })
    await call
  })
  expect(bag.totalsSettled).toBe(true)
  expect(bag.liveCount).toBe(1)
})

// Review cart-live-fixes-3: a later REFUSED action proves only that it changed nothing. It must not forget an earlier
// unknown write (the backend may hold it); the shown count goes back to that unresolved quantity until a read decides.
it.each([
  ["the committed 2", 2],
  ["the old 1", 1],
])("keeps an earlier unknown write through a later refusal, until a successful read says %s", async (_label, server) => {
  // 1: pre-write read of 1->2; 2: its reconciliation (fails); 3: pre-write read of 2->3 (fails: nothing sent);
  // 4: that call's reconciliation (fails); 5: the retry read decides.
  fetch()
    .mockResolvedValueOnce({ cart: cart(1) })
    .mockRejectedValueOnce(new TypeError("fetch failed"))
    .mockRejectedValueOnce(new TypeError("fetch failed"))
    .mockRejectedValueOnce(new TypeError("fetch failed"))
    .mockResolvedValueOnce({ cart: cart(server, "2026-10-11T12:05:00Z") })
  jest.mocked(sdk.store.cart.updateLineItem).mockRejectedValue(new TypeError("fetch failed"))
  render(cart(1))
  await act(async () => {
    await bag.setQuantity("variant_test", 2)
  })
  expect(bag.liveCount).toBe(2)
  await act(async () => {
    await bag.setQuantity("variant_test", 3)
  })
  // The second action sent no write: only the first one can have changed the cart.
  expect(sdk.store.cart.updateLineItem).toHaveBeenCalledTimes(1)
  expect(bag.liveCount).toBe(2)
  expect(bag.quantityOf("variant_test")).toBe(2)
  expect(bag.totalsSettled).toBe(false)
  expect(shown()).toBe("2")
  settleAnnouncement()
  expect(status()).toBe("2 in cart")
  await act(async () => {
    jest.advanceTimersByTime(3_000)
    await flush()
  })
  expect(bag.totalsSettled).toBe(true)
  expect(bag.liveCount).toBe(server)
  settleAnnouncement()
  expect(status()).toBe(`${server} in cart`)
})
