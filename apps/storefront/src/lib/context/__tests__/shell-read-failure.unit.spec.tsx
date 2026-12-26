/** @jest-environment jsdom */
import React, { act } from "react"
import { createRoot, Root } from "react-dom/client"

// Review cart-live-fixes-5: a FAILED shell cart read is not a removed cart. Before the fix /api/shell caught the failed
// read as `cart: null` (HTTP 200), the bag took that for "cart removed": it wiped the count and stopped retrying. Now
// the route answers 503 for a failed read, the shell keeps its cart, and the bag keeps its unresolved quantity and keeps
// retrying until a read succeeds. Runs through the REAL /api/shell handler, cart reader, shell provider, bag and write
// queue; only the backend SDK, cookies and the Next response wrapper are stubbed.

const mockBackend = { down: false, quantity: 1, updated: "2026-10-11T12:00:00Z" }
const mockPath = { current: "/us/store" }
const mockJar = new Map<string, string>([["_medusa_cart_id", "cart_a"], ["_medusa_cache_id", "cache"]])
const mockCart = () => ({
  id: "cart_a",
  currency_code: "usd",
  total: mockBackend.quantity * 20,
  updated_at: mockBackend.updated,
  customer_id: null,
  items: [{ id: "item_a", variant_id: "variant_test", product_id: "prod_test", title: "Test", product_title: "Test", unit_price: 20, quantity: mockBackend.quantity }],
  payment_collection: { id: "paycol_a", payment_sessions: [{ data: { cashtag: "$RapidFire" } }] },
})

jest.mock("next/server", () => ({
  NextRequest: class {},
  NextResponse: {
    json: (body: unknown, init?: { status?: number }) => {
      const status = init?.status ?? 200
      return { status, ok: status < 400, json: async () => body }
    },
  },
}))
jest.mock("next/headers", () => ({
  cookies: async () => ({ get: (n: string) => (mockJar.has(n) ? { value: mockJar.get(n) } : undefined), set: () => undefined }),
}))
jest.mock("@lib/config", () => ({
  sdk: {
    client: {
      fetch: jest.fn(async (url: string) => {
        if (url.startsWith("/store/carts/")) {
          if (mockBackend.down) throw new TypeError("fetch failed")
          return { cart: mockCart() }
        }
        return { shipping_options: [] }
      }),
    },
    store: {
      cart: {
        create: jest.fn(),
        createLineItem: jest.fn(),
        deleteLineItem: jest.fn(),
        // The change commits, then its answer is lost and the backend stops answering reads.
        updateLineItem: jest.fn(async (_cart: string, _line: string, body: { quantity: number }) => {
          mockBackend.quantity = body.quantity
          mockBackend.updated = "2026-10-11T12:05:00Z"
          mockBackend.down = true
          throw new TypeError("fetch failed")
        }),
      },
    },
  },
}))
jest.mock("@lib/data/cookies", () => ({
  getCartId: async () => mockJar.get("_medusa_cart_id"),
  setCartId: async () => undefined,
  getAuthHeaders: async () => ({}),
  getCacheTag: async () => "carts",
  getCacheOptions: async () => ({}),
}))
jest.mock("@lib/data/customer", () => ({ retrieveCustomer: async () => null }))
jest.mock("@lib/data/bag-stock", () => ({ variantStockOf: async () => ({}) }))
jest.mock("@lib/data/regions", () => ({ getRegion: async () => ({ id: "reg_us" }) }))
jest.mock("@lib/data/locale-actions", () => ({ getLocale: async () => null }))
jest.mock("@lib/data/affiliate", () => ({ syncCartReferral: jest.fn() }))
jest.mock("@lib/util/shopper-ip", () => ({ withShopperIp: (action: () => Promise<unknown>) => action() }))
jest.mock("next/cache", () => ({ revalidateTag: jest.fn() }))
jest.mock("next/navigation", () => ({
  useParams: () => ({ countryCode: "us" }),
  usePathname: () => mockPath.current,
  useRouter: () => ({ refresh() {} }),
  redirect: jest.fn(),
  unstable_rethrow: () => undefined,
}))
jest.mock("@lib/revalidation/route-refresh", () => {
  const actual = jest.requireActual("@lib/revalidation/route-refresh")
  const refresh = () => actual.routeRefreshCount.bump()
  return { ...actual, useRouteRefresh: () => refresh }
})
jest.mock("@lib/hooks/use-url-search", () => ({ useStaticSearchParams: () => new URLSearchParams() }))
jest.mock("@lib/hooks/use-url-overlay", () => ({ BAG_PARAM: "bag", useUrlOverlay: () => ({ open() {}, close() {} }) }))
jest.mock("@lib/hooks/use-age-ok", () => ({ useAgeOk: () => true }))
const toasts: string[] = []
jest.mock("@lib/context/toast-context", () => ({ useToast: () => ({ show: ({ message }: { message: string }) => toasts.push(message) }) }))
jest.mock("@lib/tracking/use-add-tracking", () => ({ useAddTracking: () => () => {} }))
jest.mock("@lib/motion/tokens", () => ({ haptic: () => {} }))

// eslint-disable-next-line import/first
import { sdk } from "@lib/config"
// eslint-disable-next-line import/first
import { cartSettlement } from "@lib/bag/queue"
// eslint-disable-next-line import/first
import { useBag } from "@lib/context/bag-context"
// eslint-disable-next-line import/first
import { ShellProvider, useShell } from "@lib/context/shell-context"
// eslint-disable-next-line import/first
import { ShellBag } from "@lib/context/shell-bag"
// eslint-disable-next-line import/first
import { GET } from "../../../app/api/shell/route"

let bag: ReturnType<typeof useBag>
let shell: ReturnType<typeof useShell>
function Probe() {
  bag = useBag()
  shell = useShell()
  return null
}
const shellStatuses: number[] = []
const flush = async () => { for (let i = 0; i < 40; i++) await Promise.resolve() }
const tick = (ms: number) => act(async () => { jest.advanceTimersByTime(ms); await flush() })
const cartReads = () => jest.mocked(sdk.client.fetch).mock.calls.filter(([url]) => String(url).startsWith("/store/carts/")).length

let root: Root
let host: HTMLDivElement
beforeEach(() => {
  jest.useFakeTimers()
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  localStorage.clear()
  cartSettlement.reset()
  Object.assign(globalThis, {
    fetch: jest.fn(async (url: string) => {
      if (url.startsWith("/api/shell/rails")) return { ok: false, status: 404, json: async () => null }
      const res = (await GET({ nextUrl: new URL(url, "http://localhost") } as never)) as unknown as { status: number }
      shellStatuses.push(res.status)
      return res
    }),
  })
  host = document.createElement("div")
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  jest.useRealTimers()
})

it("keeps the cart, its unresolved count and its retries when the shell's cart read fails", async () => {
  await act(async () => {
    root.render(
      <ShellProvider>
        <ShellBag orderMinimum={0} upsellFeatured={[]} upsellCheap={[]}>
          <Probe />
        </ShellBag>
      </ShellProvider>
    )
    await flush()
  })
  expect(shell.ready).toBe(true)
  expect(bag.cart?.id).toBe("cart_a")
  expect(bag.liveCount).toBe(1)

  // 1 -> 7: the write commits but its answer is lost, and the reconciliation read fails.
  await act(async () => {
    await bag.setQuantity("variant_test", 7)
    await flush()
  })
  expect(bag.liveCount).toBe(7)
  expect(bag.totalsSettled).toBe(false)

  // The retry reconciles and refreshes the shell; the shell's cart read fails too.
  const readsBefore = cartReads()
  await tick(3000)
  expect(shellStatuses.at(-1)).toBe(503)
  expect(shell.cart?.id).toBe("cart_a")
  expect(bag.cart?.id).toBe("cart_a")
  expect(bag.liveCount).toBe(7)
  expect(bag.totalsSettled).toBe(false)

  // Still retrying.
  await tick(3000)
  expect(cartReads()).toBeGreaterThan(readsBefore + 1)
  expect(bag.liveCount).toBe(7)

  // The backend answers again: the cart settles at what it really holds.
  mockBackend.down = false
  await tick(3000)
  await tick(3000)
  expect(bag.cart?.id).toBe("cart_a")
  expect(bag.liveCount).toBe(7)
  expect(bag.totalsSettled).toBe(true)
})

it("keeps the payment that is open on the cart away from the browser", async () => {
  const answer = (await GET({ nextUrl: new URL("/api/shell?cc=us", "http://localhost") } as never)) as unknown as { json: () => Promise<{ cart: object }> }
  const { cart } = await answer.json()
  expect(cart).toMatchObject({ id: "cart_a" })
  expect(JSON.stringify(cart)).not.toMatch(/paycol_a|RapidFire/)
})

// Review cart-live-fixes-6: a FAILED FIRST shell read (fresh load, no write ever made) used to leave the shell not
// ready with nothing scheduled to try again: counts hidden, rails pending, until an unrelated refresh.
it("retries a failed first shell read on its own (3 s, 6 s, 12 s, then on returning to the tab) and becomes ready", async () => {
  mockBackend.down = true
  await act(async () => {
    root.render(
      <ShellProvider>
        <ShellBag orderMinimum={0} upsellFeatured={[]} upsellCheap={[]}>
          <Probe />
        </ShellBag>
      </ShellProvider>
    )
    await flush()
  })
  expect(shellStatuses.at(-1)).toBe(503)
  expect(shell.ready).toBe(false)
  expect(bag.liveCount).toBeNull()
  const shellReads = () => shellStatuses.length

  // Bounded backoff while the backend stays down.
  let reads = shellReads()
  await tick(2999)
  expect(shellReads()).toBe(reads)
  await tick(1)
  expect(shellReads()).toBe(reads + 1)
  await tick(6000)
  expect(shellReads()).toBe(reads + 2)
  await tick(12000)
  expect(shellReads()).toBe(reads + 3)
  // Then it waits for the shopper: no timer, but coming back to the tab (or moving to another page) tries again.
  reads = shellReads()
  await tick(120_000)
  expect(shellReads()).toBe(reads)
  expect(shell.ready).toBe(false)

  mockBackend.down = false
  await act(async () => { document.dispatchEvent(new Event("visibilitychange")); await flush() })
  expect(shellStatuses.at(-1)).toBe(200)
  expect(shell.ready).toBe(true)
  expect(shell.railsReady).toBe(true)
  expect(bag.cart?.id).toBe("cart_a")
  expect(bag.liveCount).toBe(mockBackend.quantity)

  // Once a read succeeds nothing keeps retrying.
  reads = shellReads()
  await tick(10_000)
  await act(async () => { document.dispatchEvent(new Event("visibilitychange")); await flush() })
  expect(shellReads()).toBe(reads)
})

it("retries a failed first shell read after 3 s when the backend has recovered", async () => {
  mockBackend.down = true
  await act(async () => {
    root.render(
      <ShellProvider>
        <ShellBag orderMinimum={0} upsellFeatured={[]} upsellCheap={[]}>
          <Probe />
        </ShellBag>
      </ShellProvider>
    )
    await flush()
  })
  expect(shell.ready).toBe(false)
  mockBackend.down = false
  await tick(3000)
  expect(shell.ready).toBe(true)
  expect(bag.liveCount).toBe(mockBackend.quantity)
})

it("retries a failed shell read when the shopper moves to another page", async () => {
  mockBackend.down = true
  const tree = () => (
    <ShellProvider>
      <ShellBag orderMinimum={0} upsellFeatured={[]} upsellCheap={[]}>
        <Probe />
      </ShellBag>
    </ShellProvider>
  )
  await act(async () => { root.render(tree()); await flush() })
  expect(shell.ready).toBe(false)
  mockBackend.down = false
  mockPath.current = "/us/brands/example"
  await act(async () => { root.render(tree()); await flush() })
  mockPath.current = "/us/store"
  expect(shell.ready).toBe(true)
  expect(bag.liveCount).toBe(mockBackend.quantity)
})

it("still treats a confirmed missing cart (404) as removed", async () => {
  mockBackend.down = false
  mockBackend.quantity = 1
  await act(async () => {
    root.render(
      <ShellProvider>
        <ShellBag orderMinimum={0} upsellFeatured={[]} upsellCheap={[]}>
          <Probe />
        </ShellBag>
      </ShellProvider>
    )
    await flush()
  })
  expect(bag.liveCount).toBe(1)
  jest.mocked(sdk.client.fetch).mockImplementation(async (input) => {
    const url = String(input)
    if (url.startsWith("/store/carts/")) throw Object.assign(new Error("Not found"), { status: 404 })
    return { shipping_options: [] } as never
  })
  const { routeRefreshCount } = jest.requireActual("@lib/revalidation/route-refresh")
  await act(async () => { routeRefreshCount.bump(); await flush() })
  expect(shellStatuses.at(-1)).toBe(200)
  expect(shell.cart).toBeNull()
  expect(bag.liveCount).toBe(0)
})
