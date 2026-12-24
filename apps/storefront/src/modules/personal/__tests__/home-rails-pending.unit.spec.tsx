/** @jest-environment jsdom */
import React, { act } from "react"
import { createRoot } from "react-dom/client"
import { HomeRails } from "../home-rails"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let shell: object = {}
jest.mock("@lib/context/shell-context", () => ({ useShell: () => shell }))
jest.mock("../for-you-section", () => ({ __esModule: true, default: () => null }))

jest.mock("../buy-again-section", () => ({ __esModule: true, default: () => <section data-testid="buy-again">Buy again</section> }))
const realImport = Promise.resolve()

const rails = { buyAgain: { items: [{ id: "a" }], recent_orders: [] }, forYou: null }

const mount = () => {
  const host = document.createElement("div")
  document.body.appendChild(host)
  act(() => { createRoot(host).render(<HomeRails />) })
  return host
}

it("keeps the reserved room until the Buy again chunk has mounted the rail, not only until the answer arrived", async () => {
  shell = { signedIn: true, railsReady: true, rails }
  const host = mount()
  const box = () => host.querySelector('[data-testid="home-rails"]')!
  // The answer is in (railsReady) but the chunk has not mounted yet: still pending.
  expect(box().hasAttribute("data-rails-pending")).toBe(true)
  expect(host.querySelector('[data-testid="buy-again"]')).toBeNull()
  await act(async () => { await realImport })
  expect(host.querySelector('[data-testid="buy-again"]')).not.toBeNull()
  expect(box().hasAttribute("data-rails-pending")).toBe(false)
})

it("a customer with no Buy again rail is not held pending once the answer is in, and never loads the chunk", async () => {
  shell = { signedIn: true, railsReady: true, rails: { buyAgain: { items: [], recent_orders: [] }, forYou: null } }
  const host = mount()
  await act(async () => { await realImport })
  expect(host.querySelector('[data-testid="home-rails"]')!.hasAttribute("data-rails-pending")).toBe(false)
  expect(host.querySelector('[data-testid="buy-again"]')).toBeNull()
})

it("is pending while the answer has not arrived", () => {
  shell = { signedIn: true, railsReady: false, rails: null }
  const host = mount()
  expect(host.querySelector('[data-testid="home-rails"]')!.hasAttribute("data-rails-pending")).toBe(true)
})
