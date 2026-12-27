/** @jest-environment jsdom */
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import React from "react"
import { renderToStaticMarkup } from "react-dom/server"
jest.mock("react-dom/server", () => jest.requireActual("react-dom/server.node"))
import ProductTile from ".."
import type { CatalogItem } from "@lib/data/catalog"

let quantity = 0
let totalsSettled = true
jest.mock("@lib/context/bag-context", () => ({ useBag: () => ({
  ordinaryLimit: (_id: string, stock: number | null) => stock ?? Infinity,
  quantityOf: (id: string) => (id === "variant_one" ? quantity : 0),
  quantityOfProduct: () => quantity,
  isBusy: () => false,
  totalsSettled,
}) }))
jest.mock("../../../hooks/use-open-product", () => ({
  useOpenProduct: () => Object.assign(jest.fn(), { warm: jest.fn() }),
  isModifiedClick: () => false,
}))
jest.mock("@modules/common/components/localized-client-link", () => ({ __esModule: true, default: ({ children, ...props }: React.PropsWithChildren) => React.createElement("a", props, children) }))
// The back-in-stock request is loaded with next/dynamic (its own chunk); stand it in so the sold-out state renders.
jest.mock("next/dynamic", () => ({ __esModule: true, default: () => () => React.createElement("button", { "data-testid": "back-in-stock-button" }, "Email me when it's back") }))
jest.mock("next/image", () => ({ __esModule: true, default: "img" }))

const item = {
  id: "product_test", title: "Test item", handle: "test-item", brands: [], variants: [],
  minPrice: 20.50, currency: "usd", onSale: true, soldOut: false, thumbnail: "/photo.webp", photoCutout: false,
} as unknown as CatalogItem
const withVariants = (variants: unknown[]) => ({ ...item, variants } as unknown as CatalogItem)
const sizes = withVariants([
  { id: "variant_one", price: 20.50, originalPrice: 25.50, label: "3.5 g", popular: false, purchasable: true, stock: 9 },
  { id: "variant_two", price: 40, originalPrice: null, label: "7 g", popular: true, purchasable: true, stock: 9 },
  { id: "variant_three", price: 70, originalPrice: null, label: "14 g", popular: false, purchasable: false, stock: 0 },
])

const render = (value: CatalogItem) => {
  const host = document.createElement("div")
  host.innerHTML = renderToStaticMarkup(React.createElement(ProductTile, { item: value }))
  return host
}

it("one chip per size, the popular size chosen first with its own price, regular price struck only on a sale", () => {
  quantity = 0
  const host = render(sizes)
  const chips = Array.from(host.querySelectorAll('[data-testid="tile-size"]'))
  expect(chips.map((c) => c.textContent)).toEqual(["3.5 g", "7 g (popular)", "14 g (sold out)"])
  expect(chips.map((c) => c.getAttribute("aria-pressed"))).toEqual(["false", "true", "false"])
  expect(host.querySelector('[data-testid="tile-price"]')?.textContent).toContain("$40")
  expect(host.querySelector("del")).toBeNull()
})

it("keeps the approved Archivo size-chip metrics independent of body and display typography", () => {
  const stylesheet = document.createElement("style")
  stylesheet.textContent = readFileSync(resolve(__dirname, "../../../../../styles/fonts.css"), "utf8")
  const host = render(sizes)
  document.head.append(stylesheet)
  document.body.append(host)
  try {
    const chips = Array.from(host.querySelectorAll('[data-testid="tile-size"]'))
    expect(chips).toHaveLength(3)
    for (const chip of chips) {
      const { fontFamily, fontSize, fontStretch, lineHeight } = getComputedStyle(chip)
      expect(fontFamily.split(",")[0]).toBe("Archivo")
      expect(fontSize).toBe("0.875rem")
      expect(fontStretch).toBe("100%")
      expect(lineHeight).toBe("1.4")
    }
  } finally {
    host.remove()
    stylesheet.remove()
  }
})

it("shows the chosen size's sale price with the regular price struck through, and an Add to cart bar", () => {
  quantity = 0
  const host = render(withVariants([
    { id: "variant_one", price: 20.50, originalPrice: 25.50, label: "3.5 g", popular: false, purchasable: true, stock: 9 },
    { id: "variant_two", price: 40, originalPrice: null, label: "7 g", popular: false, purchasable: true, stock: 9 },
  ]))
  expect(host.querySelector('[data-testid="tile-price"]')?.textContent).toContain("$20.50")
  expect(host.querySelector("del")?.textContent).toBe("$25.50")
  const bar = host.querySelector('[data-testid="tile-price-button"]')!
  expect(bar.textContent).toBe("Add to cart")
  expect(bar.getAttribute("aria-label")).toContain("$20.50")
})

it.each([1, 12, 999])("becomes a stepper at quantity %i and keeps the bag badge on multi-size products", (count) => {
  quantity = count
  const host = render(withVariants([
    { id: "variant_one", price: 20.50, originalPrice: null, label: "3.5 g", popular: true, purchasable: true, stock: 9999 },
    { id: "variant_two", price: 40, originalPrice: null, label: "7 g", popular: false, purchasable: true, stock: 9999 },
  ]))
  expect(host.querySelector('[data-testid="tile-price-button"]')).toBeNull()
  expect(host.querySelector('[data-testid="stepper-quantity"]')?.textContent).toBe(String(count))
  expect(host.querySelector('[data-testid="tile-bag-badge"]')?.textContent).toBe(`${count} in cart`)
})

it("marks the bag badge as unresolved instead of presenting a pending count as settled", () => {
  quantity = 12
  totalsSettled = false
  const host = render(withVariants([
    { id: "variant_one", price: 20.50, originalPrice: 25.50, label: "3.5 g", popular: true, purchasable: true, stock: 9999 },
    { id: "variant_two", price: 40, originalPrice: null, label: "7 g", popular: false, purchasable: true, stock: 9999 },
  ]))
  const badge = host.querySelector('[data-testid="tile-bag-badge"]')!
  expect(badge.getAttribute("aria-busy")).toBe("true")
  expect(badge.textContent).toBe("Updating cart")
  expect(host.querySelector("del")).toBeNull()
  totalsSettled = true
})

it("a sold-out chosen size shows a disabled bar and the back-in-stock request, never an add button", () => {
  quantity = 0
  const host = render(withVariants([
    { id: "variant_one", price: 20.50, originalPrice: null, label: "3.5 g", popular: true, purchasable: false, stock: 0 },
  ]))
  expect(host.querySelector('[data-testid="tile-price-button"]')).toBeNull()
  expect(host.querySelector('[data-testid="tile-sold-out"]')?.hasAttribute("disabled")).toBe(true)
  expect(host.querySelector('[data-testid="back-in-stock-button"]')).not.toBeNull()
})
