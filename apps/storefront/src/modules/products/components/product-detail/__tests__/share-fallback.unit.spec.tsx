/** @jest-environment jsdom */
import React, { act } from "react"
import { createRoot } from "react-dom/client"
import ProductDetail from ".."
import type { DetailProduct } from "@lib/util/product-detail"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

jest.mock("@lib/context/bag-context", () => ({ useBag: () => ({ ordinaryLimit: (_id: string, stock: number | null) => stock ?? Infinity, quantityOf: () => 0 }) }))
jest.mock("next/navigation", () => ({ useParams: () => ({ countryCode: "us" }) }))
jest.mock("next/dynamic", () => ({ __esModule: true, default: () => () => null }))
jest.mock("@lib/data/recently-viewed", () => ({ recordRecentlyViewed: jest.fn() }))
jest.mock("@lib/tracking/track", () => ({ track: jest.fn() }))
jest.mock("@modules/bag/components/add-to-bag-button", () => ({ __esModule: true, default: () => null }))
jest.mock("@modules/products/components/back-in-stock", () => ({ __esModule: true, default: () => null }))
jest.mock("@modules/common/components/localized-client-link", () => ({
  __esModule: true,
  default: ({ children, ...props }: React.PropsWithChildren) => React.createElement("a", props, children),
}))

const product = {
  id: "product", handle: "test-product", title: "Test product", currency: "usd",
  brands: [], images: [], stats: [], lab: {}, effects: [], terpenes: [], flavors: [],
  variants: [
    { id: "size-1", label: "3.5 g", price: 10, purchasable: true },
    { id: "size-2", label: "7 g", price: 20, purchasable: true },
  ],
} as unknown as DetailProduct

it.each(["page", "modal"] as const)("shows a selectable, labelled canonical link without browser APIs in %s mode", async (mode) => {
  const originalNavigator = Object.getOwnPropertyDescriptor(window, "navigator")!
  Object.defineProperty(window, "navigator", { configurable: true, value: {} })
  window.history.replaceState(null, "", "/us/store?product=test-product&tracking=discard#details")
  const host = document.createElement("div")
  document.body.appendChild(host)
  const root = createRoot(host)
  try {
    act(() => root.render(<ProductDetail product={product} mode={mode} initialVariantId="size-2" />))
    await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label="Share link"]')!.click() })
    const link = host.querySelector<HTMLTextAreaElement>('[aria-label="Product link to copy"]')
    expect(link).not.toBeNull()
    expect(link!.value).toBe("http://localhost/us/products/test-product?v_id=size-2")
    expect(link!.readOnly).toBe(true)
    expect(link!.closest('[hidden], .sr-only')).toBeNull()
    link!.select()
    expect(link!.selectionEnd - link!.selectionStart).toBe(link!.value.length)
    act(() => host.querySelectorAll<HTMLButtonElement>('[data-testid="option-button"]')[0].click())
    expect(link!.value).toBe("http://localhost/us/products/test-product?v_id=size-1")
  } finally {
    act(() => root.unmount())
    host.remove()
    Object.defineProperty(window, "navigator", originalNavigator)
  }
})

it("draws the share glyph beside a visible Share link label, keeping the accessible name", () => {
  const host = document.createElement("div")
  document.body.appendChild(host)
  const root = createRoot(host)
  try {
    act(() => root.render(<ProductDetail product={product} mode="modal" initialVariantId="size-1" />))
    const button = host.querySelector<HTMLButtonElement>('[aria-label="Share link"]')!
    expect(button.querySelector('svg[aria-hidden="true"]')).not.toBeNull()
    expect(button.querySelector(".rf-product-share-label")?.textContent).toBe("Share link")
    expect(button.textContent).not.toContain("↗")
  } finally {
    act(() => root.unmount())
    host.remove()
  }
})
