/** @jest-environment jsdom */
// Lane cards-popular-size-bolt-fix1: a product with one size never shows the popular bolt or "(popular)" on the
// product page or the product sheet, even when staff flagged that size, so the page agrees with its card. The product
// is mapped by the real `toDetailProduct` (which uses `toCatalogVariants`, the one rule for every surface).
jest.mock("server-only", () => ({}), { virtual: true })
jest.mock("@lib/config", () => ({ sdk: {} }))
jest.mock("@lib/data/regions", () => ({ getRegion: jest.fn() }))
jest.mock("@lib/context/bag-context", () => ({
  useBag: () => ({ ordinaryLimit: (_id: string, stock: number | null) => stock ?? Infinity, quantityOf: () => 0, isBusy: () => false, add: jest.fn(), setQuantity: jest.fn() }),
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

import React, { act } from "react"
import { createRoot } from "react-dom/client"
import ProductDetail from ".."
import { toDetailProduct } from "@lib/util/product-detail"

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

type Size = { id: string; title: string; popular?: boolean }

const rawProduct = (sizes: Size[]) => ({
  id: "prod_1",
  handle: "blue-dream",
  title: "Blue Dream",
  thumbnail: null,
  metadata: { unit: "oz" },
  images: [],
  categories: [],
  strain_profile: null,
  variants: sizes.map((s, i) => ({
    id: s.id,
    title: s.title,
    manage_inventory: true,
    allow_backorder: false,
    inventory_quantity: 5,
    calculated_price: { calculated_amount: 30 + i * 20, original_amount: 30 + i * 20 },
    metadata: { popular: s.popular ?? false },
  })),
})

const render = (sizes: Size[], mode: "page" | "modal") => {
  const host = document.createElement("div")
  const root = createRoot(host)
  const product = toDetailProduct(rawProduct(sizes) as never, {}, "usd")
  act(() => root.render(<ProductDetail product={product} mode={mode} />))
  return { host, unmount: () => act(() => root.unmount()) }
}

const sizeButtons = (host: HTMLElement) =>
  Array.from(host.querySelectorAll<HTMLButtonElement>('[data-testid="option-button"]'))

it.each(["page", "modal"] as const)("shows no bolt and no (popular) for a single flagged size in %s mode", (mode) => {
  const { host, unmount } = render([{ id: "v_one", title: "0.125oz", popular: true }], mode)
  try {
    expect(host.textContent).not.toContain("(popular)")
    sizeButtons(host).forEach((b) => expect(b.querySelector("svg")).toBeNull())
  } finally {
    unmount()
  }
})

it.each(["page", "modal"] as const)("keeps the bolt on the flagged size of a two-size product in %s mode", (mode) => {
  const { host, unmount } = render(
    [
      { id: "v_eighth", title: "0.125oz" },
      { id: "v_quarter", title: "0.25oz", popular: true },
    ],
    mode
  )
  try {
    const buttons = sizeButtons(host)
    expect(buttons.map((b) => b.textContent?.includes("(popular)"))).toEqual([false, true])
  } finally {
    unmount()
  }
})

it.each(["page", "modal"] as const)("tracks the selected comparison without switching the pick in %s", mode => {
  const host = document.createElement("div")
  const root = createRoot(host)
  const raw = rawProduct([{ id: "a", title: "0.125oz" }, { id: "b", title: "0.25oz" }])
  const note = "7 g at $7.14/g · $20 more than your pick · $10 less than two 3.5 g packs"
  const product = toDetailProduct({ ...raw, size_comparisons: { a: note } } as never, {}, "usd")
  act(() => root.render(<ProductDetail product={product} mode={mode} />))
  try {
    const [small, large] = sizeButtons(host)
    const line = () => host.querySelector('fieldset [role="status"]')?.textContent
    expect(line()).toBe(note)
    expect(small.getAttribute("aria-pressed")).toBe("true")
    act(() => large.click())
    expect(line()).toBe("")
    act(() => small.click())
    expect(line()).toBe(note)
  } finally {
    act(() => root.unmount())
  }
})
