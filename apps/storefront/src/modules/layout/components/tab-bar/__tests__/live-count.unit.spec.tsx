/** @jest-environment jsdom */
import React, { act } from "react"
import { createRoot, Root } from "react-dom/client"
import type { HttpTypes } from "@medusajs/types"

// Owner direction 2026-12-04 (cart), amending question 57: the cart counts (phone Cart tab badge, its name and its
// announcement, and the desktop header button) go up the moment an add is made, settle to the server cart and roll back
// when a change is refused. Before the shell answers nothing is counted, so a restored local copy never reaches them.
// These tests run the real BagProvider beside the real TabBar and header button.

let shellReady = true
let resolveQuantity: ((value: { ok: boolean; outcome?: "refused" | "unknown"; message?: string }) => void) | null = null
const settlementSnapshot = { revision: 0, active: 0, unresolved: false, cart: undefined }

jest.mock("next/navigation", () => ({
  useParams: () => ({ countryCode: "us" }),
  usePathname: () => "/us/store",
  useRouter: () => ({ refresh() {} }),
}))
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
jest.mock("@lib/context/shell-context", () => ({ useShell: () => ({ ready: shellReady }) }))
jest.mock("@lib/bag/queue", () => ({
  CartWriteCancelled: class extends Error {},
  setBagQuantity: () =>
    new Promise((resolve) => {
      resolveQuantity = resolve
    }),
  cartSettlement: {
    subscribe: () => () => {},
    getSnapshot: () => settlementSnapshot,
    getServerSnapshot: () => settlementSnapshot,
    refresh: async () => {},
    reconcile: async () => {},
    reset: () => {},
  },
}))
jest.mock("@modules/common/components/localized-client-link", () => ({
  __esModule: true,
  default: ({ href, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement>) => <a href={href} {...props} />,
}))

// eslint-disable-next-line import/first
import { BagProvider, useBag } from "@lib/context/bag-context"
// eslint-disable-next-line import/first
import { writeBagSnapshot } from "@lib/bag/snapshot"
// eslint-disable-next-line import/first
import TabBar, { ANNOUNCE_DELAY_MS } from ".."
// eslint-disable-next-line import/first
import BagButton from "@modules/layout/components/bag-button"

const cart = (quantity: number, updated_at = "2026-10-11T12:00:00Z") =>
  ({
    id: "cart_test",
    currency_code: "usd",
    total: quantity * 20,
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
      <BagProvider cart={value} ready={shellReady} orderMinimum={0} upsellCheap={[]} upsellFeatured={[]}>
        <Probe />
        <BagButton />
        <TabBar />
      </BagProvider>
    )
  )
const badge = () => host.querySelector<HTMLElement>('[data-testid="tab-bag-count"]')
const cartTab = () => host.querySelector<HTMLElement>('[data-testid="tab-bag"]')!
const status = () => host.querySelector<HTMLElement>('nav [role="status"]')!.textContent
const shown = () => (badge() && !badge()!.hidden ? badge()!.textContent : null)
const header = () => host.querySelector<HTMLElement>('[data-testid="nav-cart-count"]')!
const headerShown = () => (header().className.includes("hidden") ? null : header().textContent)
const settleAnnouncement = () => act(() => jest.advanceTimersByTime(ANNOUNCE_DELAY_MS))

beforeEach(() => {
  jest.useFakeTimers()
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  localStorage.clear()
  shellReady = true
  resolveQuantity = null
  host = document.createElement("div")
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  jest.useRealTimers()
})

it("shows the hydrated shell cart's quantity, names it and announces it", () => {
  render(cart(1))
  expect(shown()).toBe("1")
  expect(cartTab().getAttribute("aria-label")).toBe("Cart, 1 item")
  // The visible text must be words of the name (WCAG 2.5.3): "Cart 1", never "Cart1".
  expect(cartTab().textContent).toBe("Cart 1")
  expect(status()).toBe("1 in cart")
  expect(headerShown()).toBe("1")
})

it("counts an add the moment it is made, then keeps the server's confirmed value", async () => {
  render(cart(1))
  let saving: Promise<void> = Promise.resolve()
  await act(async () => {
    saving = bag.setQuantity("variant_test", 2)
  })
  expect(shown()).toBe("2")
  expect(cartTab().getAttribute("aria-label")).toBe("Cart, 2 items")
  expect(headerShown()).toBe("2")
  // The polite announcement waits for the count to be still.
  expect(status()).toBe("1 in cart")
  settleAnnouncement()
  expect(status()).toBe("2 in cart")
  await act(async () => {
    resolveQuantity?.({ ok: true })
    await saving
  })
  render(cart(2, "2026-10-11T12:01:00Z"))
  expect(shown()).toBe("2")
  expect(cartTab().getAttribute("aria-label")).toBe("Cart, 2 items")
  expect(headerShown()).toBe("2")
})

it("counts an add to an empty cart before the cart exists on the server", async () => {
  render(null)
  expect(shown()).toBeNull()
  await act(async () => {
    void bag.add("variant_new", 1)
  })
  expect(shown()).toBe("1")
  expect(cartTab().getAttribute("aria-label")).toBe("Cart, 1 item")
  expect(headerShown()).toBe("1")
})

it("rolls a refused add back, and quick taps are announced once", async () => {
  render(cart(1))
  let saving: Promise<void> = Promise.resolve()
  await act(async () => {
    saving = bag.setQuantity("variant_test", 2)
  })
  await act(async () => {
    void bag.setQuantity("variant_test", 3)
  })
  expect(shown()).toBe("3")
  expect(status()).toBe("1 in cart")
  await act(async () => {
    resolveQuantity?.({ ok: false, outcome: "refused", message: "Only one left" })
    await saving
  })
  expect(shown()).toBe("1")
  expect(cartTab().getAttribute("aria-label")).toBe("Cart, 1 item")
  expect(headerShown()).toBe("1")
  settleAnnouncement()
  expect(status()).toBe("1 in cart")
})

it("counts a removal and a quantity change at once", async () => {
  render(cart(3))
  await act(async () => {
    void bag.setQuantity("variant_test", 2)
  })
  expect(shown()).toBe("2")
  expect(headerShown()).toBe("2")
  await act(async () => {
    resolveQuantity?.({ ok: true })
  })
  await act(async () => {
    void bag.setQuantity("variant_test", 0)
  })
  expect(shown()).toBeNull()
  expect(cartTab().getAttribute("aria-label")).toBe("Cart, 0 items")
  expect(headerShown()).toBeNull()
})

it("caps the badge at 99+", async () => {
  render(cart(99))
  await act(async () => {
    void bag.setQuantity("variant_test", 100)
  })
  expect(shown()).toBe("99+")
  expect(cartTab().getAttribute("aria-label")).toBe("Cart, 100 items")
})

it("ignores a restored local copy, before and after the shell answers", () => {
  writeBagSnapshot(cart(3, "2026-10-11T12:05:00Z"))
  shellReady = false
  render(null)
  // The bag may draw the local copy meanwhile; the counts say nothing.
  expect(bag.count).toBe(3)
  expect(shown()).toBeNull()
  expect(cartTab().getAttribute("aria-label")).toBe("Cart")
  expect(status()).toBe("")
  expect(headerShown()).toBeNull()
  // The shell answers with an older server cart than the copy: the copy stays in the bag, the counts are the server's.
  shellReady = true
  render(cart(1, "2026-10-11T12:00:00Z"))
  expect(bag.count).toBe(3)
  expect(shown()).toBe("1")
  expect(cartTab().getAttribute("aria-label")).toBe("Cart, 1 item")
  expect(headerShown()).toBe("1")
  settleAnnouncement()
  expect(status()).toBe("1 in cart")
})
