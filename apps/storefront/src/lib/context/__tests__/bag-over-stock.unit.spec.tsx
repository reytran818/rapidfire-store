/** @jest-environment jsdom */
import React, { act } from "react"
import { createRoot, Root } from "react-dom/client"
import type { HttpTypes } from "@medusajs/types"

// Audit 8, finding 2: the cart's "not available in the amount in your cart" block sums the lines of one size before
// comparing with that size's units left. The real BagProvider, fed what /api/shell returns. Two sizes of one shared pool
// are not judged together here: the pool guard refuses them at payment start.

const settlementSnapshot = { revision: 0, active: 0, unresolved: false, cart: undefined }
jest.mock("next/navigation", () => ({
  useParams: () => ({ countryCode: "us" }),
  usePathname: () => "/us/store",
  useRouter: () => ({ refresh() {} }),
}))
jest.mock("@lib/hooks/use-url-search", () => ({ useStaticSearchParams: () => new URLSearchParams() }))
jest.mock("@lib/hooks/use-url-overlay", () => ({ BAG_PARAM: "bag", useUrlOverlay: () => ({ open() {}, close() {} }) }))
jest.mock("@lib/hooks/use-age-ok", () => ({ useAgeOk: () => true }))
const show = jest.fn()
jest.mock("@lib/context/toast-context", () => ({ useToast: () => ({ show }) }))
jest.mock("@lib/tracking/use-add-tracking", () => ({ useAddTracking: () => () => {} }))
jest.mock("@lib/motion/tokens", () => ({ haptic: () => {} }))
jest.mock("@lib/revalidation/route-refresh", () => ({ useRouteRefresh: () => () => {} }))
jest.mock("@lib/bag/queue", () => ({
  CartWriteCancelled: class extends Error {},
  setBagQuantity: jest.fn(async () => ({ ok: true })),
  cartSettlement: {
    subscribe: () => () => {},
    getSnapshot: () => settlementSnapshot,
    getServerSnapshot: () => settlementSnapshot,
    refresh: async () => {},
    reconcile: async () => {},
    reset: () => {},
  },
}))

// eslint-disable-next-line import/first
import { setBagQuantity } from "@lib/bag/queue"
import { BagProvider, useBag } from "@lib/context/bag-context"

const line = (id: string, variant_id: string, quantity: number, bundle = false) => ({
  id, variant_id, quantity, unit_price: 10, title: id, product_title: "Flower", created_at: `2026-10-11T12:00:0${id.length}Z`,
  metadata: bundle ? { bundle: { instance_id: "b1", sig: "s" } } : {},
})
const cartOf = (items: unknown[]) => ({ id: "cart_1", currency_code: "usd", items }) as unknown as HttpTypes.StoreCart

let root: Root
let host: HTMLDivElement
let seen: boolean | null = null
let bag: ReturnType<typeof useBag>
function Probe() {
  bag = useBag()
  seen = bag.overStock
  return null
}
const render = async (cart: HttpTypes.StoreCart, stock: Record<string, number | null>) => {
  await act(async () => {
    root.render(
      <BagProvider cart={cart} orderMinimum={0} upsellFeatured={[]} upsellCheap={[]} stock={stock}>
        <Probe />
      </BagProvider>
    )
  })
  return seen
}

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  host = document.createElement("div")
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  localStorage.clear()
})

it("a bundle line and an ordinary line of one size together over its units block checkout", async () => {
  const cart = cartOf([line("a", "v_gummy", 3, true), line("bb", "v_gummy", 3)])
  expect(await render(cart, { v_gummy: 5 })).toBe(true)
  expect(await render(cart, { v_gummy: 6 })).toBe(false)
})

it("refuses extra ordinary units beside a bundle but permits reductions and unknown stock", async () => {
  const cart = cartOf([line("a", "v", 2, true), line("bb", "v", 1)])
  await render(cart, { v: 3 })
  expect(bag.ordinaryLimit("v", 50)).toBe(1)
  await act(async () => {
    await bag.add("v", 1)
    await bag.setQuantity("v", 3)
  })
  expect(setBagQuantity).not.toHaveBeenCalled()
  expect(bag.quantityOf("v")).toBe(1)
  await render(cart, { v: null })
  expect(bag.ordinaryLimit("v", 3)).toBe(Infinity)
  await act(async () => { await bag.add("v", 1) })
  expect(setBagQuantity).toHaveBeenCalledTimes(1)
  await render(cart, { v: 2 })
  await act(async () => { await bag.add("v", -1) })
  expect(setBagQuantity).toHaveBeenCalledTimes(2)
})

it("uses catalog stock for a bundle-only cart while shell stock is unknown", async () => {
  await render(cartOf([line("a", "v", 3, true)]), {})
  expect(bag.ordinaryLimit("v", 3)).toBe(0)
  expect(bag.ordinaryLimit("v", 5)).toBe(2)
  expect(bag.ordinaryLimit("v")).toBe(Infinity)
})

it("each size alone is still compared with its own units", async () => {
  const cart = cartOf([line("a", "v_eighth", 2), line("bb", "v_quarter", 1)])
  expect(await render(cart, { v_eighth: 2, v_quarter: 1 })).toBe(false)
  expect(await render(cart, { v_eighth: 1, v_quarter: 1 })).toBe(true)
  expect(await render(cart, { v_eighth: null, v_quarter: 1 })).toBe(false)
})

it("omits Undo when bundled units leave no room to restore the removed size", async () => {
  await render(cartOf([line("a", "v", 2, true), line("bb", "v", 1)]), { v: 2 })
  await act(async () => { await bag.add("v", -1) })
  expect(show.mock.calls.at(-1)?.[0].message).toMatch(/^Removed /)
  expect(show.mock.calls.at(-1)?.[0].action).toBeUndefined()
})
