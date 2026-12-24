/** @jest-environment jsdom */
import React, { act } from "react"
import { createRoot, Root } from "react-dom/client"

// Review cart-live-fixes-4: every optimistic, pending, confirmed and unresolved quantity belongs to ONE cart. When the
// shell supplies another cart (a new session) without remounting the bag, the old cart's state is discarded and its
// late answers are ignored; the first cart created by an add (no cart before) is the same bag, not a replacement.
// REAL quantity action, REAL write queue and settlement; only the backend SDK and cookies are mocked.

// The cart cookie the server actions read (jest.mock factories may only reach `mock`-prefixed variables).
const mockCookie: { id: string | undefined } = { id: "cart_a" }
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
import { readBagSnapshot } from "@lib/bag/snapshot"
// eslint-disable-next-line import/first
import TabBar, { ANNOUNCE_DELAY_MS } from ".."

const cart = (id: string, quantity: number, updated_at = "2026-10-11T12:00:00Z") =>
  ({
    id,
    currency_code: "usd",
    total: quantity * 20,
    updated_at,
    items: [{ id: `item_${id}`, variant_id: "variant_test", title: "Test item", product_title: "Test item", unit_price: 20, quantity }],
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
const render = (value: HttpTypes.StoreCart | null) =>
  act(() =>
    root.render(
      <BagProvider cart={value} orderMinimum={0} upsellCheap={[]} upsellFeatured={[]}>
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
  mockCookie.id = "cart_a"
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

it("discards cart A's unresolved quantity when the shell supplies cart B: a refusal in B shows B's real count", async () => {
  // A: 1 -> 7, the write's answer is lost and its reconciliation read fails (7 stays unresolved).
  fetch()
    .mockResolvedValueOnce({ cart: cart("cart_a", 1) })
    .mockRejectedValueOnce(new TypeError("fetch failed"))
  jest.mocked(sdk.store.cart.updateLineItem).mockRejectedValue(new TypeError("fetch failed"))
  render(cart("cart_a", 1))
  await act(async () => {
    await bag.setQuantity("variant_test", 7)
  })
  expect(bag.liveCount).toBe(7)
  expect(bag.totalsSettled).toBe(false)

  // A new session: the shell supplies cart B (same variant at 1) without remounting the bag.
  mockCookie.id = "cart_b"
  render(cart("cart_b", 1))
  expect(bag.cart?.id).toBe("cart_b")
  expect(bag.liveCount).toBe(1)
  expect(bag.quantityOf("variant_test")).toBe(1)
  expect(shown()).toBe("1")

  // B: 1 -> 2; the action's own pre-write read fails, so nothing is sent and the action answers "refused".
  fetch()
    .mockRejectedValueOnce(new TypeError("fetch failed"))
    .mockRejectedValueOnce(new TypeError("fetch failed"))
  await act(async () => {
    await bag.setQuantity("variant_test", 2)
  })
  expect(sdk.store.cart.updateLineItem).toHaveBeenCalledTimes(1)
  // B's real count, never A's lost 7.
  expect(bag.liveCount).toBe(1)
  expect(bag.quantityOf("variant_test")).toBe(1)
  expect(shown()).toBe("1")
  settleAnnouncement()
  expect(status()).toBe("1 in cart")
})

it("ignores a late WRITE answer for cart A after cart B is active, and still sends B's change", async () => {
  const lateWrite = deferred<unknown>()
  // A: the pre-write read answers, then the write hangs. B: its pre-write read and its reconciliation read.
  fetch()
    .mockResolvedValueOnce({ cart: cart("cart_a", 1) })
    .mockResolvedValueOnce({ cart: cart("cart_b", 1) })
    .mockResolvedValueOnce({ cart: cart("cart_b", 2, "2026-10-11T12:06:00Z") })
  jest.mocked(sdk.store.cart.updateLineItem)
    .mockReturnValueOnce(lateWrite.promise as never)
    .mockResolvedValueOnce({ cart: cart("cart_b", 2) } as never)
  render(cart("cart_a", 1))
  let aCall!: Promise<void>
  await act(async () => {
    aCall = bag.setQuantity("variant_test", 7)
    await flush()
  })
  expect(sdk.store.cart.updateLineItem).toHaveBeenCalledTimes(1)
  expect(bag.isBusy("variant_test")).toBe(true)

  mockCookie.id = "cart_b"
  render(cart("cart_b", 1))
  expect(bag.liveCount).toBe(1)
  // A's write lock does not belong to cart B.
  expect(bag.isBusy("variant_test")).toBe(false)

  // B: 1 -> 2 is sent at once (not held behind A's hanging write), and its read confirms 2.
  await act(async () => {
    await bag.setQuantity("variant_test", 2)
  })
  expect(sdk.store.cart.updateLineItem).toHaveBeenCalledTimes(2)
  expect(jest.mocked(sdk.store.cart.updateLineItem).mock.calls[1].slice(0, 2)).toEqual(["cart_b", "item_cart_b"])
  expect(bag.cart?.id).toBe("cart_b")
  expect(bag.liveCount).toBe(2)

  // Now A's write answers (success for 7). It may not touch cart B's quantity, lock, money state or announcements.
  await act(async () => {
    lateWrite.resolve({ cart: cart("cart_a", 7) })
    await aCall
    await flush()
  })
  expect(bag.cart?.id).toBe("cart_b")
  expect(bag.liveCount).toBe(2)
  expect(bag.quantityOf("variant_test")).toBe(2)
  expect(bag.isBusy("variant_test")).toBe(false)
  expect(bag.totalsSettled).toBe(true)
  expect(toasts).toEqual([])
  settleAnnouncement()
  expect(status()).toBe("2 in cart")
})

it("ignores a late READ of cart A (its reconciliation) after cart B is active", async () => {
  const lateRead = deferred<{ cart: HttpTypes.StoreCart }>()
  fetch()
    .mockResolvedValueOnce({ cart: cart("cart_a", 1) })
    .mockReturnValueOnce(lateRead.promise as never)
    .mockResolvedValueOnce({ cart: cart("cart_b", 1) })
    .mockResolvedValueOnce({ cart: cart("cart_b", 2, "2026-10-11T12:06:00Z") })
  jest.mocked(sdk.store.cart.updateLineItem).mockResolvedValue({} as never)
  render(cart("cart_a", 1))
  let aCall!: Promise<void>
  await act(async () => {
    aCall = bag.setQuantity("variant_test", 7)
    await flush()
  })
  // A's write answered; its reconciliation read is still out.
  expect(fetch()).toHaveBeenCalledTimes(2)
  expect(bag.liveCount).toBe(7)

  mockCookie.id = "cart_b"
  render(cart("cart_b", 1))
  expect(bag.liveCount).toBe(1)
  await act(async () => {
    await bag.setQuantity("variant_test", 2)
  })
  expect(bag.liveCount).toBe(2)
  expect(bag.totalsSettled).toBe(true)

  // A's read answers late with cart A at 7: never shown, never counted.
  await act(async () => {
    lateRead.resolve({ cart: cart("cart_a", 7, "2026-10-11T12:07:00Z") })
    await aCall
    await flush()
  })
  expect(bag.cart?.id).toBe("cart_b")
  expect(bag.liveCount).toBe(2)
  expect(bag.totalsSettled).toBe(true)
  expect(toasts).toEqual([])
  settleAnnouncement()
  expect(status()).toBe("2 in cart")
})

it("keeps the first add when there was no cart and the add creates one", async () => {
  mockCookie.id = undefined
  jest.mocked(sdk.store.cart.create).mockResolvedValue({ cart: { id: "cart_new", region_id: "reg_us" } } as never)
  jest.mocked(sdk.store.cart.createLineItem).mockResolvedValue({ cart: cart("cart_new", 1) } as never)
  // Pre-write read: no cookie, no request. Then getOrSetCart's read (none) and the reconciliation read of the new cart.
  fetch().mockResolvedValueOnce({ cart: cart("cart_new", 1, "2026-10-11T12:08:00Z") })
  render(null)
  await act(async () => {
    await bag.setQuantity("variant_test", 1)
  })
  expect(sdk.store.cart.create).toHaveBeenCalledTimes(1)
  expect(sdk.store.cart.createLineItem).toHaveBeenCalledTimes(1)
  expect(bag.cart?.id).toBe("cart_new")
  expect(bag.liveCount).toBe(1)
  // The layout then re-renders with the created cart: the same bag, nothing is discarded.
  render(cart("cart_new", 1, "2026-10-11T12:08:00Z"))
  expect(bag.liveCount).toBe(1)
  expect(bag.quantityOf("variant_test")).toBe(1)
  expect(toasts).toEqual([])
})

it("keeps a pending first add while the created cart arrives from the shell before the write answers", async () => {
  mockCookie.id = undefined
  const write = deferred<unknown>()
  jest.mocked(sdk.store.cart.create).mockResolvedValue({ cart: { id: "cart_new", region_id: "reg_us" } } as never)
  jest.mocked(sdk.store.cart.createLineItem).mockReturnValueOnce(write.promise as never)
  fetch().mockResolvedValueOnce({ cart: cart("cart_new", 1, "2026-10-11T12:09:00Z") })
  render(null)
  let call!: Promise<void>
  await act(async () => {
    call = bag.setQuantity("variant_test", 1)
    await flush()
  })
  expect(bag.liveCount).toBe(1)
  // The shell answers with the freshly created (still empty) cart while the line write is in flight.
  render({ ...cart("cart_new", 0), items: [] } as unknown as HttpTypes.StoreCart)
  expect(bag.liveCount).toBe(1)
  expect(bag.isBusy("variant_test")).toBe(true)
  await act(async () => {
    write.resolve({ cart: cart("cart_new", 1) })
    await call
  })
  expect(bag.liveCount).toBe(1)
  expect(bag.totalsSettled).toBe(true)
  expect(toasts).toEqual([])
})

// Review cart-live-fixes-5: writes of cart A that are QUEUED (not yet started) when the shell supplies cart B are never
// sent. The quantity action resolves its target from the current cookie, so running A's queued write would put A's
// quantity into B. Only B's own edit reaches cart B.
it("never sends cart A's queued writes into cart B after a replacement: B gets only B's edit", async () => {
  const two = (id: string, u: number, v: number, updated_at = "2026-10-11T12:00:00Z") =>
    ({
      id,
      currency_code: "usd",
      total: (u + v) * 20,
      updated_at,
      items: [
        { id: `u_${id}`, variant_id: "variant_u", title: "U", product_title: "U", unit_price: 20, quantity: u },
        { id: `v_${id}`, variant_id: "variant_v", title: "V", product_title: "V", unit_price: 20, quantity: v },
      ],
    }) as unknown as HttpTypes.StoreCart
  // The backend: each cart by id, as it is now.
  const server: Record<string, HttpTypes.StoreCart> = { cart_a: two("cart_a", 1, 1), cart_b: two("cart_b", 1, 1) }
  fetch().mockImplementation(async (url) => ({ cart: server[String(url).split("/").pop()!] }) as never)
  const lateWrite = deferred<unknown>()
  jest.mocked(sdk.store.cart.updateLineItem).mockImplementation(((cartId: string, lineId: string, body: { quantity: number }) => {
    const write = async () => {
      const current = server[cartId]
      server[cartId] = {
        ...current,
        updated_at: "2026-10-11T12:30:00Z",
        items: current.items!.map((l) => (l.id === lineId ? { ...l, quantity: body.quantity } : l)),
      } as HttpTypes.StoreCart
      return { cart: server[cartId] }
    }
    // A's first write (variant U) hangs; everything else answers at once.
    return cartId === "cart_a" && lineId === "u_cart_a" ? lateWrite.promise.then(write) : write()
  }) as never)

  render(two("cart_a", 1, 1))
  let uCall!: Promise<void>
  let vCall!: Promise<void>
  await act(async () => {
    uCall = bag.setQuantity("variant_u", 4)
    await flush()
    // V's write waits in the one write queue behind U's.
    vCall = bag.setQuantity("variant_v", 6)
    await flush()
  })
  expect(sdk.store.cart.updateLineItem).toHaveBeenCalledTimes(1)

  // A new session: the cookie now names cart B and the shell supplies it.
  mockCookie.id = "cart_b"
  render(two("cart_b", 1, 1))
  expect(bag.liveCount).toBe(2)

  // U's slow answer lands: A's queued V write must not start.
  await act(async () => {
    lateWrite.resolve(undefined)
    await uCall
    await vCall
    await flush()
  })

  // B's own edit.
  await act(async () => {
    await bag.setQuantity("variant_u", 2)
    await flush()
  })

  const writesToB = jest.mocked(sdk.store.cart.updateLineItem).mock.calls.filter((c) => c[0] === "cart_b")
  expect(writesToB.map((c) => [c[1], (c[2] as { quantity: number }).quantity])).toEqual([["u_cart_b", 2]])
  expect(sdk.store.cart.createLineItem).not.toHaveBeenCalled()
  expect(sdk.store.cart.deleteLineItem).not.toHaveBeenCalled()
  expect(server.cart_b.items!.map((l) => l.quantity)).toEqual([2, 1])
  expect(bag.liveCount).toBe(3)
  expect(toasts).toEqual([])
})

it("starts a new cart on the next add after the known cart vanished, without a remount", async () => {
  // The backend: cart A no longer exists; only the new cart can be read.
  fetch().mockImplementation(async (url) => {
    if (String(url).endsWith("/cart_new")) return { cart: cart("cart_new", 1, "2026-10-11T12:10:00Z") } as never
    throw Object.assign(new Error("Cart not found"), { status: 404 })
  })
  jest.mocked(sdk.store.cart.create).mockResolvedValue({ cart: { id: "cart_new", region_id: "reg_us" } } as never)
  jest.mocked(sdk.store.cart.createLineItem).mockResolvedValue({ cart: cart("cart_new", 1) } as never)
  // The bag retries an unresolved cart every 3 s: pass that several times.
  const passReconcileInterval = () =>
    act(async () => {
      jest.advanceTimersByTime(10_000)
      await flush()
    })
  render(cart("cart_a", 1))
  expect(shown()).toBe("1")
  expect(readBagSnapshot()?.cartId).toBe("cart_a")

  // "+" in the vanished cart: refused, nothing written, and the old bag is gone.
  await act(async () => {
    await bag.setQuantity("variant_test", 2)
    await flush()
  })
  expect(toasts).toEqual(["Your cart changed. Please try again."])
  expect(sdk.store.cart.create).not.toHaveBeenCalled()
  expect(sdk.store.cart.createLineItem).not.toHaveBeenCalled()
  expect(sdk.store.cart.updateLineItem).not.toHaveBeenCalled()
  expect(sdk.store.cart.deleteLineItem).not.toHaveBeenCalled()
  expect(bag.cart).toBeNull()
  expect(bag.liveCount).toBe(0)
  expect(shown()).toBeNull()
  expect(readBagSnapshot()).toBeNull()
  const readsAfterRefusal = fetch().mock.calls.length
  await passReconcileInterval()
  expect(fetch()).toHaveBeenCalledTimes(readsAfterRefusal)

  // "+" again on the same page: one new cart, the line goes into it and the cookie names it.
  await act(async () => {
    await bag.setQuantity("variant_test", 1)
    await flush()
  })
  expect(sdk.store.cart.create).toHaveBeenCalledTimes(1)
  expect(sdk.store.cart.createLineItem).toHaveBeenCalledTimes(1)
  expect(jest.mocked(sdk.store.cart.createLineItem).mock.calls[0].slice(0, 2)).toEqual([
    "cart_new",
    expect.objectContaining({ variant_id: "variant_test", quantity: 1 }),
  ])
  expect(mockCookie.id).toBe("cart_new")
  expect(bag.cart?.id).toBe("cart_new")
  expect(shown()).toBe("1")
  expect(toasts).toHaveLength(1)
  const readsAfterAdd = fetch().mock.calls.length
  await passReconcileInterval()
  expect(fetch()).toHaveBeenCalledTimes(readsAfterAdd)
})
