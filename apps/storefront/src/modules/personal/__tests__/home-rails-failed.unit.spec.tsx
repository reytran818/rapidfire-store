/** @jest-environment jsdom */
import React, { act } from "react"
import { createRoot } from "react-dom/client"
import { HomeRails } from "../home-rails"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

jest.mock("@lib/context/shell-context", () => ({
  useShell: () => ({ signedIn: true, railsReady: true, rails: { buyAgain: { items: [{ id: "a" }], recent_orders: [] }, forYou: null } }),
}))
jest.mock("../for-you-section", () => ({ __esModule: true, default: () => null }))
// The chunk fails to load (offline, or a deploy replaced it): importing it throws.
jest.mock("../buy-again-section", () => {
  throw new Error("Loading chunk failed")
})

it("gives the reserved room back when the Buy again chunk fails to load, and shows no rail", async () => {
  const host = document.createElement("div")
  document.body.appendChild(host)
  act(() => { createRoot(host).render(<HomeRails />) })
  const box = host.querySelector('[data-testid="home-rails"]')!
  expect(box.hasAttribute("data-rails-pending")).toBe(true)
  await act(async () => { await Promise.resolve() })
  expect(box.hasAttribute("data-rails-pending")).toBe(false)
  expect(host.querySelector("section")).toBeNull()
})
