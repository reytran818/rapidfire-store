/** @jest-environment jsdom */
import React, { act, Suspense } from "react"
import { createRoot } from "react-dom/client"

import { GuestForYou, HomeRails } from "../home-rails"

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let mockShell: object = {}
jest.mock("@lib/context/shell-context", () => ({ useShell: () => mockShell }))
jest.mock("@lib/hooks/use-age-ok", () => ({ useAgeOk: () => true }))
jest.mock("@lib/hooks/use-reorder", () => ({ useReorder: () => ({ reorder: () => {}, pendingId: null }) }))
const mockSeen = { items: [{ id: "a" }], personalized: true }
jest.mock("@lib/data/recommendations", () => ({
  getForYou: async () => mockSeen,
  readRecentlyViewed: () => ["prod_a"],
  onRecentlyViewedChange: () => () => {},
}))
// What next/dynamic makes of a part with neither `ssr: false` nor `loading`: a lazy part without a boundary of its own. The script of
// the cards is asked for when the first rail is drawn, and is not there at once: a new one for every visit.
let mockVisit = 0
beforeEach(() => { mockVisit++ })
jest.mock("next/dynamic", () => (load: () => Promise<{ default: React.ComponentType }>) => {
  const { createElement, lazy } = jest.requireActual<typeof React>("react")
  const parts: Record<number, React.ComponentType> = {}
  return (props: object) => createElement((parts[mockVisit] = parts[mockVisit] || lazy(load)), props)
})
jest.mock("@modules/products/components/rec-rail", () => ({ __esModule: true, default: () => <p>cards</p> }))

it("names the order beside the cart action, without a count", async () => {
  const host = document.createElement("div")
  const root = createRoot(host)
  const recent_orders = [{ order_id: "order_a", display_id: 12, available_count: 2 }]
  mockShell = { signedIn: true, ready: true, railsReady: true, rails: { buyAgain: { ...buyAgain, recent_orders } } }
  await act(async () => root.render(<HomeRails />))
  const button = host.querySelector('[data-testid="reorder-last"]')
  expect(button?.previousElementSibling?.textContent).toBe("From order #12")
  expect(button?.textContent).toBe("Add to cart")
  expect(button?.getAttribute("aria-label")).toBe("Add to cart from order #12")
  act(() => root.unmount())
})

const forYou = { items: [{ id: "a" }], based_on: { purchases: 1, viewed: 0 } }
const buyAgain = { items: [{ id: "a" }], recent_orders: [] }

it.each([
  ["Buy again and For you of a signed-in customer", HomeRails, { signedIn: true, ready: true, railsReady: true, rails: { buyAgain, forYou } }, 2],
  ["For you of a returning guest", GuestForYou, { signedIn: false, ready: true, railsReady: true, rails: null }, 1],
])("%s: the page stays on the screen while the script of the cards is on its way", async (_, Rails, shell, rails) => {
  const host = document.createElement("div")
  const seen = new Set<string>()
  const look = () => seen.add(host.querySelector("#skeleton") ? "skeleton" : "page")
  const watch = new MutationObserver(look)
  watch.observe(host, { childList: true, subtree: true })
  const draw = () => <Suspense fallback={<p id="skeleton">Loading</p>}><h1>Home</h1><Rails /></Suspense>
  const root = createRoot(host)

  mockShell = { signedIn: false, ready: false, railsReady: false, rails: null }
  await act(async () => root.render(draw()))
  mockShell = shell
  await act(async () => root.render(draw()))
  for (let i = 0; i < 20; i++) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); look() })

  expect(Array.from(host.querySelectorAll("p"), (p) => p.textContent).filter((text) => text === "cards")).toHaveLength(rails)
  expect(Array.from(seen)).toEqual(["page"])
  watch.disconnect()
  act(() => root.unmount())
})
