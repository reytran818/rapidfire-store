/** @jest-environment jsdom */
import React, { act, useState } from "react"
import { createRoot } from "react-dom/client"
import ProductTile from ".."
import type { CatalogItem } from "@lib/data/catalog"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const added: string[] = []
const bagState = { quantity: 0, totalsSettled: true }
jest.mock("@lib/context/bag-context", () => ({ useBag: () => ({
  ordinaryLimit: (_id: string, stock: number | null) => stock ?? Infinity,
  quantityOf: () => bagState.quantity,
  quantityOfProduct: () => bagState.quantity,
  isBusy: () => false,
  add: (id: string) => { added.push(id) },
  totalsSettled: bagState.totalsSettled,
}) }))
jest.mock("../../../hooks/use-open-product", () => ({
  useOpenProduct: () => Object.assign(jest.fn(), { warm: jest.fn() }),
  isModifiedClick: () => false,
}))
jest.mock("@modules/common/components/localized-client-link", () => ({ __esModule: true, default: ({ children, ...props }: React.PropsWithChildren) => React.createElement("a", props, children) }))
jest.mock("next/image", () => ({ __esModule: true, default: () => null }))
// Stand-in for the dynamically loaded back-in-stock request: it keeps its own "done" state, like the real one.
jest.mock("next/dynamic", () => ({
  __esModule: true,
  default: () =>
    function Stub({ variantId }: { variantId: string }) {
      const [done, setDone] = useState(false)
      return (
        <button type="button" data-testid="back-in-stock-button" onClick={() => setDone(true)}>
          {done ? `Saved for ${variantId}` : `Ask for ${variantId}`}
        </button>
      )
    },
}))

const variant = (id: string, label: string, price: number, extra: object = {}) =>
  ({ id, label, price, originalPrice: null, popular: false, purchasable: true, stock: 9, ...extra })
const itemOf = (variants: unknown[], extra: object = {}) =>
  ({ id: "p", title: "Test item", handle: "test-item", brands: [], variants, minPrice: 10, currency: "usd", onSale: false, soldOut: false, thumbnail: null, ...extra }) as unknown as CatalogItem

let host: HTMLDivElement
const mount = (item: CatalogItem) => {
  host = document.createElement("div")
  document.body.appendChild(host)
  act(() => { createRoot(host).render(<ProductTile item={item} />) })
}
const chips = () => Array.from(host.querySelectorAll<HTMLButtonElement>('[data-testid="tile-size"]'))
const click = (el: Element) => act(() => { el.dispatchEvent(new MouseEvent("click", { bubbles: true })) })

afterEach(() => { host.remove(); added.length = 0; bagState.quantity = 0; bagState.totalsSettled = true })

it("choosing a chip changes the price and the size that Add to cart adds", () => {
  mount(itemOf([variant("v1", "3.5 g", 30), variant("v2", "7 g", 55), variant("v3", "14 g", 100)]))
  expect(host.querySelector('[data-testid="tile-price"]')?.textContent).toContain("$30")
  click(chips()[2])
  expect(chips().map((c) => c.getAttribute("aria-pressed"))).toEqual(["false", "false", "true"])
  expect(host.querySelector('[data-testid="tile-price"]')?.textContent).toContain("$100")
  click(host.querySelector('[data-testid="tile-price-button"]')!)
  expect(added).toEqual(["v3"])
})

it("a size picked by default carries no popular marker; a staff-flagged buyable size does, a sold-out one does not", () => {
  mount(itemOf([variant("v1", "3.5 g", 30), variant("v2", "7 g", 55)]))
  expect(host.textContent).not.toContain("popular")
  host.remove()
  mount(itemOf([variant("v1", "3.5 g", 30), variant("v2", "7 g", 55, { popular: true })]))
  expect(chips()[1].textContent).toContain("(popular)")
  host.remove()
  mount(itemOf([variant("v1", "3.5 g", 30), variant("v2", "7 g", 55, { popular: true, purchasable: false })]))
  expect(host.textContent).not.toContain("popular")
})

it("shows no fixed net weight beside the chosen size on a multi-size card", () => {
  mount(itemOf([variant("v1", "3.5 g", 30), variant("v2", "14 g", 100)], { netWeight: "3.5 g", tierLabel: "Rare Jars" }))
  click(chips()[1])
  const price = host.querySelector('[data-testid="tile-price"]')!.parentElement!.parentElement!
  expect(price.textContent).not.toMatch(/3\.5 g\s*\/|^3\.5 g$/m)
  expect(host.textContent?.match(/3\.5 g/g)?.length).toBe(1) // only the chip
})

it("the back-in-stock request is per size: a saved request for one size is not shown for another", () => {
  mount(itemOf([variant("v1", "3.5 g", 30, { purchasable: false, stock: 0 }), variant("v2", "7 g", 55, { purchasable: false, stock: 0 })], { soldOut: true }))
  const ask = () => host.querySelector('[data-testid="back-in-stock-button"]')!
  expect(ask().textContent).toBe("Ask for v1")
  click(ask())
  expect(ask().textContent).toBe("Saved for v1")
  click(chips()[1])
  expect(ask().textContent).toBe("Ask for v2")
})

it("sizes wrap instead of shrinking: every chip keeps a 44 px minimum and its full label", () => {
  mount(itemOf([variant("v1", "3 units", 30), variant("v2", "10 units", 55)]))
  for (const chip of chips()) {
    expect(chip.className).toMatch(/min-h-11/)
    // 44 px wide at least: the label is min-w-8 (32 px) inside px-1.5 (12 px), and the chip never shrinks below it.
    expect(chip.className).toMatch(/min-w-fit/)
    expect(chip.className).toMatch(/px-1\.5/)
    expect(chip.querySelector("span")!.className).toMatch(/min-w-8/)
    expect(chip.className).toMatch(/whitespace-nowrap/)
    expect(chip.className).not.toMatch(/truncate/)
  }
  expect(host.querySelector('[data-testid="tile-sizes"]')!.className).toMatch(/flex-wrap/)
})

// Review cart-live-fixes, finding 2: while the cart is saving a card says "Updating cart" once, in one row.
const updatingCount = () => host.textContent?.match(/Updating cart/g)?.length ?? 0

it("a multi-size card in the cart says \"Updating cart\" exactly once while saving", () => {
  bagState.quantity = 2
  bagState.totalsSettled = false
  mount(itemOf([variant("v1", "3.5 g", 30), variant("v2", "7 g", 55)]))
  expect(updatingCount()).toBe(1)
  expect(host.querySelectorAll('[data-testid="tile-bag-badge"]').length).toBe(1)
  expect(host.querySelector('[data-testid="tile-bag-badge"]')!.textContent).toBe("Updating cart")
})

it("a single-size card in the cart says \"Updating cart\" exactly once while saving", () => {
  bagState.quantity = 1
  bagState.totalsSettled = false
  mount(itemOf([variant("v1", "1 unit", 20)]))
  expect(updatingCount()).toBe(1)
})

it("a settled multi-size card shows its count and no updating line", () => {
  bagState.quantity = 2
  mount(itemOf([variant("v1", "3.5 g", 30), variant("v2", "7 g", 55)]))
  expect(updatingCount()).toBe(0)
  expect(host.querySelector('[data-testid="tile-bag-badge"]')!.textContent).toBe("2 in cart")
})
