/** @jest-environment jsdom */
import React, { act } from "react"
import { createRoot, Root } from "react-dom/client"
import type { HttpTypes } from "@medusajs/types"

// Review cart-live-fixes, finding 1: a refused add must not stay counted or announced when the reconciliation read that
// follows it also fails. These tests use the REAL cart write queue and settlement (lib/bag/queue), with only the server
// actions mocked, beside the real TabBar and header button.

jest.mock("next/navigation", () => ({
  useParams: () => ({ countryCode: "us" }),
  usePathname: () => "/us/store",
  useRouter: () => ({ refresh() {} }),
}))
jest.mock("@lib/data/cart", () => ({ setBagQuantity: jest.fn(), retrieveSettledCart: jest.fn() }))
jest.mock("@lib/hooks/use-url-search", () => ({ useStaticSearchParams: () => new URLSearchParams() }))
jest.mock("@lib/hooks/measure-height", () => ({ useMeasuredHeight: () => () => {} }))
jest.mock("@lib/hooks/use-url-overlay", () => ({
  BAG_PARAM: "bag",
  SEARCH_PARAM: "search",
  useUrlOverlay: () => ({ open() {}, close() {} }),
}))
jest.mock("@lib/hooks/use-age-ok", () => ({ useAgeOk: () => true }))
jest.mock("@lib/context/toast-context", () => ({ useToast: () => ({ show() {} }) }))
jest.mock("@lib/tracking/use-add-tracking", () => ({ useAddTracking: () => () => {} }))
jest.mock("@lib/motion/tokens", () => ({ haptic: () => {} }))
jest.mock("@lib/revalidation/route-refresh", () => ({ useRouteRefresh: () => () => {} }))
jest.mock("@lib/context/shell-context", () => ({ useShell: () => ({ ready: true }) }))
jest.mock("@modules/common/components/localized-client-link", () => ({
  __esModule: true,
  default: ({ href, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement>) => <a href={href} {...props} />,
}))

// eslint-disable-next-line import/first
import { setBagQuantity, retrieveSettledCart } from "@lib/data/cart"
// eslint-disable-next-line import/first
import { cartSettlement } from "@lib/bag/queue"
// eslint-disable-next-line import/first
import { BagProvider, useBag } from "@lib/context/bag-context"
// eslint-disable-next-line import/first
import TabBar, { ANNOUNCE_DELAY_MS } from ".."
// eslint-disable-next-line import/first
import BagButton from "@modules/layout/components/bag-button"

const cart = (quantity: number, total = quantity * 20, updated_at = "2026-10-11T12:00:00Z") =>
  ({
    id: "cart_test",
    currency_code: "usd",
    total,
    updated_at,
    items: [{ id: "item_test", variant_id: "variant_test", title: "Test item", product_title: "Test item", unit_price: 20, quantity }],
  }) as unknown as HttpTypes.StoreCart

let bag: ReturnType<typeof useBag>
function Probe() {
  bag = useBag()
  return null
}

let root: Root
let host: HTMLDivElement
const render = (value: HttpTypes.StoreCart | null) =>
  act(() =>
    root.render(
      <BagProvider cart={value} orderMinimum={0} upsellCheap={[]} upsellFeatured={[]}>
        <Probe />
        <BagButton />
        <TabBar />
      </BagProvider>
    )
  )
const badge = () => host.querySelector<HTMLElement>('[data-testid="tab-bag-count"]')
const shown = () => (badge() && !badge()!.hidden ? badge()!.textContent : null)
const status = () => host.querySelector<HTMLElement>('nav [role="status"]')!.textContent
const header = () => host.querySelector<HTMLElement>('[data-testid="nav-cart-count"]')!
const headerShown = () => (header().className.includes("hidden") ? null : header().textContent)
const settleAnnouncement = () => act(() => jest.advanceTimersByTime(ANNOUNCE_DELAY_MS))

beforeEach(() => {
  jest.useFakeTimers()
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  localStorage.clear()
  jest.resetAllMocks()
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

it("rolls a refused add back even when the reconciliation read fails, and never announces it", async () => {
  jest.mocked(setBagQuantity).mockResolvedValue({ ok: false, outcome: "refused", message: "Only one left" })
  jest.mocked(retrieveSettledCart).mockRejectedValueOnce(new Error("Offline")).mockResolvedValueOnce(cart(1))
  render(cart(1))
  expect(bag.liveCount).toBe(1)
  await act(async () => {
    await bag.setQuantity("variant_test", 2)
  })
  // The refusal is known; the money is not reconciled yet.
  expect(cartSettlement.getSnapshot().unresolved).toBe(true)
  expect(bag.totalsSettled).toBe(false)
  expect(bag.liveCount).toBe(1)
  expect(bag.quantityOf("variant_test")).toBe(1)
  expect(shown()).toBe("1")
  expect(headerShown()).toBe("1")
  settleAnnouncement()
  expect(status()).toBe("1 in cart")
  // An authoritative read settles the totals; the count does not move.
  await act(async () => {
    await cartSettlement.reconcile()
  })
  expect(bag.totalsSettled).toBe(true)
  expect(bag.liveCount).toBe(1)
  settleAnnouncement()
  expect(status()).toBe("1 in cart")
})

it("keeps an earlier successful change when a later refusal is followed by a failed read", async () => {
  jest.mocked(setBagQuantity)
    .mockResolvedValueOnce({ ok: true })
    .mockResolvedValueOnce({ ok: false, outcome: "refused", message: "Only two left" })
  // The read after the first success settles at 2; the read after the refusal fails.
  jest.mocked(retrieveSettledCart)
    .mockResolvedValueOnce(cart(2, 40, "2026-10-11T12:01:00Z"))
    .mockRejectedValueOnce(new Error("Offline"))
  render(cart(1))
  await act(async () => {
    await bag.setQuantity("variant_test", 2)
  })
  expect(bag.liveCount).toBe(2)
  await act(async () => {
    await bag.setQuantity("variant_test", 3)
  })
  expect(bag.totalsSettled).toBe(false)
  expect(bag.liveCount).toBe(2)
  expect(shown()).toBe("2")
  settleAnnouncement()
  expect(status()).toBe("2 in cart")
})

const deferred = <T,>() => {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

// Review cart-live-fixes-2, finding 1: the rollback must not wait for the reconciliation read.
it("rolls a refusal back at once while the reconciliation read is still pending, and announces the rolled-back count", async () => {
  const read = deferred<HttpTypes.StoreCart>()
  jest.mocked(setBagQuantity).mockResolvedValue({ ok: false, outcome: "refused", message: "Only one left" })
  jest.mocked(retrieveSettledCart).mockReturnValueOnce(read.promise)
  render(cart(1))
  let done = false
  let call!: Promise<void>
  await act(async () => {
    call = bag.setQuantity("variant_test", 2).then(() => { done = true })
    for (let i = 0; i < 20; i++) await Promise.resolve()
  })
  // The read has not answered: the caller is still waiting, the money is unresolved, but the count is already back.
  expect(retrieveSettledCart).toHaveBeenCalledTimes(1)
  expect(done).toBe(false)
  expect(bag.totalsSettled).toBe(false)
  expect(bag.liveCount).toBe(1)
  expect(bag.quantityOf("variant_test")).toBe(1)
  expect(shown()).toBe("1")
  expect(headerShown()).toBe("1")
  settleAnnouncement()
  expect(status()).toBe("1 in cart")
  // Releasing the read settles the money; nothing else moves.
  await act(async () => {
    read.resolve(cart(1))
    await call
  })
  expect(done).toBe(true)
  expect(bag.totalsSettled).toBe(true)
  expect(bag.liveCount).toBe(1)
  settleAnnouncement()
  expect(status()).toBe("1 in cart")
})

it("rolls back at once and never blocks when the first read hangs and every replacement read fails", async () => {
  const never = new Promise<HttpTypes.StoreCart>(() => undefined)
  jest.mocked(setBagQuantity).mockResolvedValue({ ok: false, outcome: "refused", message: "Only one left" })
  jest.mocked(retrieveSettledCart).mockReturnValueOnce(never).mockRejectedValue(new Error("Offline"))
  render(cart(1))
  let done = false
  await act(async () => {
    void bag.setQuantity("variant_test", 2).then(() => { done = true })
    for (let i = 0; i < 20; i++) await Promise.resolve()
  })
  expect(bag.liveCount).toBe(1)
  expect(shown()).toBe("1")
  settleAnnouncement()
  expect(status()).toBe("1 in cart")
  // Retry ticks run; replacement reads fail. The caller is released and the variant is no longer busy.
  for (let t = 0; t < 12 && !done; t++) {
    await act(async () => {
      jest.advanceTimersByTime(3_000)
      for (let i = 0; i < 20; i++) await Promise.resolve()
    })
  }
  expect(done).toBe(true)
  expect(bag.isBusy("variant_test")).toBe(false)
  expect(bag.liveCount).toBe(1)
  expect(bag.totalsSettled).toBe(false)
  // A newer tap is sent (writes stay serialized behind the released caller).
  jest.mocked(setBagQuantity).mockResolvedValue({ ok: true })
  jest.mocked(retrieveSettledCart).mockResolvedValue(cart(0, 0, "2026-10-11T12:05:00Z"))
  await act(async () => {
    await bag.setQuantity("variant_test", 0)
  })
  expect(setBagQuantity).toHaveBeenLastCalledWith(expect.objectContaining({ variantId: "variant_test", quantity: 0 }))
})

// Review cart-live-fixes-2, finding 2: an unknown outcome keeps the optimistic count until a real read decides.
it("keeps the optimistic count for an unknown outcome and settles it from the next successful read", async () => {
  jest.mocked(setBagQuantity).mockResolvedValue({ ok: false, outcome: "unknown", message: "We could not update your cart. Please try again." })
  jest.mocked(retrieveSettledCart).mockRejectedValueOnce(new Error("Offline")).mockResolvedValueOnce(cart(2, 40, "2026-10-11T12:02:00Z"))
  render(cart(1))
  await act(async () => {
    await bag.setQuantity("variant_test", 2)
  })
  expect(bag.liveCount).toBe(2)
  expect(bag.totalsSettled).toBe(false)
  settleAnnouncement()
  expect(status()).toBe("2 in cart")
  await act(async () => {
    await cartSettlement.reconcile()
  })
  expect(bag.totalsSettled).toBe(true)
  expect(bag.liveCount).toBe(2)
})

it("shows the sent quantity, not the last confirmed one, when a later change has an unknown outcome", async () => {
  jest.mocked(setBagQuantity)
    .mockResolvedValueOnce({ ok: true })
    .mockResolvedValueOnce({ ok: false, outcome: "unknown", message: "We could not update your cart. Please try again." })
  jest.mocked(retrieveSettledCart)
    .mockResolvedValueOnce(cart(2, 40, "2026-10-11T12:01:00Z"))
    .mockRejectedValueOnce(new Error("Offline"))
  render(cart(1))
  await act(async () => {
    await bag.setQuantity("variant_test", 2)
  })
  await act(async () => {
    await bag.setQuantity("variant_test", 3)
  })
  expect(bag.liveCount).toBe(3)
  expect(bag.totalsSettled).toBe(false)
  settleAnnouncement()
  expect(status()).toBe("3 in cart")
})
