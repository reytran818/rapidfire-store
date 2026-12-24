/** @jest-environment jsdom */
import React, { act } from "react"
import { createRoot } from "react-dom/client"
import { useAskShellForOptions } from "../use-ask-shell-for-options"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const bump = jest.fn()
jest.mock("@lib/revalidation/route-refresh", () => ({ routeRefreshCount: { bump: () => bump() } }))

function Probe(p: { open: boolean; cart: boolean; count: number }) {
  useAskShellForOptions(p.open, p.cart, p.count)
  return null
}

function mount() {
  const host = document.createElement("div")
  const root = createRoot(host)
  const render = (open: boolean, cart: boolean, count: number) =>
    act(() => root.render(<Probe open={open} cart={cart} count={count} />))
  return { render, unmount: () => act(() => root.unmount()) }
}

describe("useAskShellForOptions", () => {
  beforeEach(() => bump.mockClear())

  test("does nothing while the bag is closed, empty, or options are present", () => {
    const m = mount()
    m.render(false, true, 0)
    m.render(true, false, 0)
    m.render(true, true, 2)
    expect(bump).not.toHaveBeenCalled()
    m.unmount()
  })

  test("asks exactly once when the bag opens with no options, however often it re-renders", () => {
    const m = mount()
    m.render(true, true, 0)
    m.render(true, true, 0)
    m.render(false, true, 0)
    m.render(true, true, 0)
    expect(bump).toHaveBeenCalledTimes(1)
    m.unmount()
  })
})
