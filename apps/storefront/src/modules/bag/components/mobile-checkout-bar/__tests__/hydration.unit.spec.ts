/** @jest-environment jsdom */
import React, { act } from "react"
import { renderToString } from "react-dom/server"
jest.mock("react-dom/server", () => jest.requireActual("react-dom/server.node"))
import { hydrateRoot } from "react-dom/client"
import type { HttpTypes } from "@medusajs/types"
import { BagProvider } from "@lib/context/bag-context"
import MobileCheckoutBar from ".."

let query = "bag=1"
jest.mock("next/navigation", () => ({
  useParams: () => ({ countryCode: "us" }), usePathname: () => "/us",
  useSearchParams: () => new URLSearchParams(query), useRouter: () => ({ refresh: jest.fn() }),
}))
jest.mock("@lib/hooks/use-url-search", () => ({ useStaticSearchParams: () => new URLSearchParams(query) }))
jest.mock("@lib/bag/queue", () => ({
  CartWriteCancelled: class extends Error {},
  setBagQuantity: jest.fn(),
  cartSettlement: {
    subscribe: () => () => {}, getSnapshot: () => state, getServerSnapshot: () => state,
  },
}))
const state = { cart: undefined, active: 0, unresolved: false }
jest.mock("@lib/hooks/use-url-overlay", () => ({
  BAG_PARAM: "bag", ADDRESS_PARAM: "address", FILTER_PARAM: "filters", MENU_PARAM: "menu", PRODUCT_PARAM: "product", SEARCH_PARAM: "search",
  useUrlOverlay: () => ({ open: jest.fn(), close: jest.fn() }),
}))
jest.mock("@lib/tracking/use-add-tracking", () => ({ useAddTracking: () => jest.fn() }))
jest.mock("@modules/design", () => ({ BagIcon: () => null }))

it("hydrates bag=1 without showing a mini-cart as age state changes from server to client", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  query = "bag=1"
  localStorage.clear()
  delete document.documentElement.dataset.ageGate
  const cart = { id: "cart_test", total: 20, currency_code: "usd", items: [{ id: "item_test", variant_id: "variant_test", quantity: 1, unit_price: 20 }] } as HttpTypes.StoreCart
  const props = { cart, orderMinimum: 0, upsellFeatured: [], upsellCheap: [], children: null }
  const tree = React.createElement(BagProvider, props, React.createElement(MobileCheckoutBar))
  const host = document.createElement("div")
  host.innerHTML = renderToString(tree)
  document.body.appendChild(host)
  expect(host.querySelector('[data-testid="mobile-checkout-bar"]')).toBeNull()
  const errors: unknown[] = []
  let root!: ReturnType<typeof hydrateRoot>
  await act(async () => { root = hydrateRoot(host, tree, { onRecoverableError: (error) => errors.push(error) }) })
  await act(async () => { document.documentElement.dataset.ageGate = "ok" })
  expect(errors).toEqual([])
  expect(host.querySelector('[data-testid="mobile-checkout-bar"]')).toBeNull()
  await act(async () => root.unmount())
  host.remove()
  delete document.documentElement.dataset.ageGate
})

it.each(["bag=1", "product=test", "search=1", "menu=1", "filters=1", "address=1"])("hydrates when %s closes before the mini-cart boundary is hydrated", async (overlay) => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  localStorage.clear()
  query = overlay
  delete document.documentElement.dataset.ageGate
  const cart = { id: "cart_test", total: 20, currency_code: "usd", items: [{ id: "item_test", variant_id: "variant_test", quantity: 1, unit_price: 20 }] } as HttpTypes.StoreCart
  const props = { cart, orderMinimum: 0, upsellFeatured: [], upsellCheap: [], children: null }
  const tree = React.createElement(BagProvider, props, React.createElement(MobileCheckoutBar))
  const host = document.createElement("div")
  host.innerHTML = renderToString(tree)
  document.body.appendChild(host)
  query = ""
  document.documentElement.dataset.ageGate = "ok"
  const errors: unknown[] = []
  let root!: ReturnType<typeof hydrateRoot>
  await act(async () => { root = hydrateRoot(host, tree, { onRecoverableError: (error) => errors.push(error) }) })
  expect(errors).toEqual([])
  expect(host.querySelector('[data-testid="mobile-checkout-bar"]')).not.toBeNull()
  await act(async () => root.unmount())
  host.remove()
  delete document.documentElement.dataset.ageGate
})
