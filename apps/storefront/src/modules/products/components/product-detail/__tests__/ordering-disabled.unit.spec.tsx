/** @jest-environment jsdom */
import React, { act } from "react"
import { createRoot } from "react-dom/client"
import ProductDetail from ".."
import type { DetailProduct } from "@lib/util/product-detail"

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const add = jest.fn()
const setQuantity = jest.fn()
jest.mock("@lib/context/bag-context", () => ({
  useBag: () => ({ ordinaryLimit: (_id: string, stock: number | null) => stock ?? Infinity, quantityOf: () => 0, isBusy: () => false, add, setQuantity }),
}))
jest.mock("next/navigation", () => ({ useParams: () => ({ countryCode: "us" }) }))
jest.mock("next/dynamic", () => () => () => null)
jest.mock("@lib/data/recently-viewed", () => ({ recordRecentlyViewed: jest.fn() }))
jest.mock("@lib/tracking/track", () => ({ track: jest.fn() }))
jest.mock("@modules/products/components/back-in-stock", () => () => null)
jest.mock("@modules/common/components/localized-client-link", () => ({
  __esModule: true,
  default: ({ children, ...props }: React.PropsWithChildren) => React.createElement("a", props, children),
}))

const product = {
  id: "product", handle: "test-product", title: "Test product", currency: "usd",
  brands: [], images: [], stats: [], lab: {}, effects: [], terpenes: [], flavors: [],
  variants: [
    { id: "single", label: "1 unit", price: 50, stock: 10, popular: true, purchasable: true },
    { id: "pack", label: "3 units", price: 140, stock: 10, purchasable: true },
    { id: "unavailable", label: "5 units", price: 210, stock: 0, popular: true, purchasable: false },
  ],
} as unknown as DetailProduct

it.each(["page", "modal"] as const)("keeps demo actions disabled after selecting a size in %s mode", (mode) => {
  const host = document.createElement("div")
  const root = createRoot(host)
  try {
    act(() => root.render(<ProductDetail product={product} mode={mode} orderingDisabled />))
    act(() => host.querySelectorAll<HTMLButtonElement>('[data-testid="option-button"]')[1].click())
    const actions = host.querySelectorAll<HTMLButtonElement>('[data-testid="add-product-button"]')
    expect(actions.length).toBe(2)
    actions.forEach((button) => {
      expect(button.disabled).toBe(true)
      expect(button.textContent).toContain("Add to cart")
      expect(button.textContent).not.toContain("Demo")
      expect(host.querySelector(`[id="${button.getAttribute("aria-describedby")}"]`)?.textContent).toBe("Ordering is off right now.")
      act(() => button.click())
    })
    expect(host.querySelector('a[href="/account"]')).toBeNull()
    expect(add).not.toHaveBeenCalled()
    expect(setQuantity).not.toHaveBeenCalled()
  } finally {
    act(() => root.unmount())
  }
})

it("retains the real add action and selected-size URL when ordering is enabled", async () => {
  const host = document.createElement("div")
  const root = createRoot(host)
  try {
    act(() => root.render(<ProductDetail product={product} mode="page" />))
    const sizes = host.querySelectorAll<HTMLButtonElement>('[data-testid="option-button"]')
    expect(sizes[2].disabled).toBe(true)
    expect(sizes[0].textContent).toContain("(popular)")
    expect(sizes[2].textContent).not.toContain("(popular)")
    act(() => sizes[1].click())
    expect(new URLSearchParams(window.location.search).get("v_id")).toBe("pack")
    await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="add-product-button"]')!.click())
    expect(add).toHaveBeenCalledWith("pack", 1, expect.objectContaining({ title: "Test product" }))
    expect(host.textContent).not.toContain("Ordering is off right now")
  } finally {
    act(() => root.unmount())
    jest.clearAllMocks()
  }
})
