/** @jest-environment jsdom */
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import ProductTile from "../product-tile"
import RecCard from "../rec-card"
import AddToBagButton from "@modules/bag/components/add-to-bag-button"
import type { CatalogItem, CatalogVariant } from "@lib/data/catalog"
import type { BuyAgainCard } from "@lib/data/recommendations"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// A bag that behaves like the real one for the card: quantities change optimistically and at once, while the server
// write never answers (a slow network), so every control must work from the optimistic state alone.
const bag = (() => {
  const quantities = new Map<string, number>()
  const listeners = new Set<() => void>()
  let version = 0
  const emit = () => {
    version++
    listeners.forEach((listener) => listener())
  }
  return {
    quantities,
    bundled: 0,
    writes: [] as Array<[string, number]>,
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    version: () => version,
    set(id: string, quantity: number) {
      this.writes.push([id, quantity])
      if (quantity <= 0) quantities.delete(id)
      else quantities.set(id, quantity)
      emit()
      return new Promise<void>(() => {})
    },
    reset() {
      this.bundled = 0
      quantities.clear()
      this.writes.length = 0
      emit()
    },
  }
})()

jest.mock("@lib/context/bag-context", () => {
  const { useSyncExternalStore } = jest.requireActual("react")
  return {
    useBag: () => {
      useSyncExternalStore(bag.subscribe, bag.version, bag.version)
      return {
        ordinaryLimit: (_id: string, stock: number) => bag.bundled ? 3 - bag.bundled : stock,
        quantityOf: (id: string) => bag.quantities.get(id) ?? 0,
        quantityOfProduct: () => Array.from(bag.quantities.values()).reduce((sum, value) => sum + value, 0),
        isBusy: () => true, // a write is always in flight: busy must never block the next tap
        totalsSettled: false,
        add: (id: string, quantity: number) => bag.set(id, (bag.quantities.get(id) ?? 0) + quantity),
        setQuantity: (id: string, quantity: number) => bag.set(id, quantity),
      }
    },
  }
})
jest.mock("../../hooks/use-open-product", () => ({
  useOpenProduct: () => Object.assign(jest.fn(), { warm: jest.fn() }),
  isModifiedClick: () => false,
}))
jest.mock("@modules/common/components/localized-client-link", () => ({
  __esModule: true,
  default: ({ children, ...props }: React.PropsWithChildren) => React.createElement("a", props, children),
}))
jest.mock("next/image", () => ({ __esModule: true, default: () => null }))
// Any chunk loaded with next/dynamic never arrives in this test. The quantity controls must not depend on one.
jest.mock("next/dynamic", () => ({ __esModule: true, default: () => () => null }))

const tile = {
  id: "p1", title: "Test flower", handle: "test-flower", brands: [], minPrice: 30, currency: "usd", onSale: false,
  soldOut: false, thumbnail: null, photoCutout: false,
  variants: [{ id: "tile_v1", label: "3.5 g", price: 30, originalPrice: null, popular: false, purchasable: true, stock: 50 }],
} as unknown as CatalogItem

const size = { id: "pdp_v1", label: "3.5 g", price: 30, originalPrice: null, popular: false, purchasable: true, stock: 50 } as unknown as CatalogVariant

const buyAgain = {
  id: "p2", handle: "test-gummies", title: "Test gummies", thumbnail: null, brand: null, strain_type: null, tier: null,
  category: null, from_price: 20, currency_code: "usd", in_stock: true, unit: null, reason: null, basis: null,
  variant: { id: "rec_v1", title: "10 units", denomination: "10 units", unit: null, price: 20, in_stock: true },
  alternative_variant: null, times_ordered: 2, last_ordered_at: "2026-11-01T00:00:00.000Z", last_quantity: 1,
} as unknown as BuyAgainCard

let host: HTMLDivElement
let root: Root
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  act(() => bag.reset())
})

const mount = (element: React.ReactElement) => {
  host = document.createElement("div")
  document.body.appendChild(host)
  root = createRoot(host)
  act(() => root.render(element))
}
const q = (testid: string) => host.querySelector<HTMLButtonElement>(`[data-testid="${testid}"]`)
const click = (el: Element | null) => {
  if (!el) throw new Error("control missing")
  act(() => { el.dispatchEvent(new MouseEvent("click", { bubbles: true })) })
}

describe.each([
  ["rec_v1", () => <RecCard card={buyAgain} />, "rec-price-button"],
  ["rec_v1", () => <RecCard card={{ ...buyAgain, variant: null, alternative_variant: buyAgain.variant }} />, "rec-price-button"],
  ["tile_v1", () => <ProductTile item={tile} />, "tile-price-button"],
  ["pdp_v1", () => <AddToBagButton variant={size} currency="usd" productTitle="Test flower" />, "add-product-button"],
] as const)("%s shares fresh stock with bundles", (id, render, addId) => {
  it("disables increase at one ordinary and two bundled units", () => {
    bag.bundled = 2
    bag.quantities.set(id, 1)
    mount(render())
    expect(q("stepper-increase")?.disabled).toBe(true)
    expect(q("stepper-decrease")?.disabled).toBe(false)
  })

  it("disables the first add when all units are bundled", () => {
    bag.bundled = 3
    mount(render())
    expect(q(addId)?.disabled).toBe(true)
    expect(q(addId)?.textContent).toContain("Maximum in cart")
  })
})

describe.each([
  ["product tile", () => <ProductTile item={tile} />, "tile-price-button", "tile_v1"],
  ["recommendation card", () => <RecCard card={buyAgain} />, "rec-price-button", "rec_v1"],
  ["product page button", () => <AddToBagButton variant={size} currency="usd" productTitle="Test flower" />, "add-product-button", "pdp_v1"],
])("%s quantity controls", (_name, render, addTestId, variantId) => {
  it("the + stands where Add was, for a press that came before the script (early-press.ts)", () => {
    mount(render())
    const place = q(addTestId)!.parentElement!
    const marked = () => Array.from(place.querySelectorAll("[data-again]"))
    expect(marked()).toEqual([q(addTestId)])
    click(q(addTestId))
    expect(q(addTestId)).toBeNull()
    expect(marked()).toEqual([q("stepper-increase")])
  })

  it("Add turns into working +, - and remove buttons at once, with no loading gap", () => {
    mount(render())
    click(q(addTestId))
    // Same task as the tap: the full stepper is there, labelled and focusable, with no placeholder.
    expect(q(addTestId)).toBeNull()
    expect(host.querySelector('[aria-busy][data-testid$="loading"]')).toBeNull()
    expect(q("stepper-quantity")?.textContent).toBe("1")
    expect(q("stepper-decrease")?.getAttribute("aria-label")).toMatch(/^Remove /)
    expect(q("stepper-increase")?.disabled).toBe(false)
    expect(q("stepper-increase")?.tagName).toBe("BUTTON")
  })

  it("rapid add, increase and remove taps each land, even while every write is still in flight", () => {
    mount(render())
    click(q(addTestId))
    for (let i = 0; i < 4; i++) click(q("stepper-increase"))
    expect(q("stepper-quantity")?.textContent).toBe("5")
    for (let i = 0; i < 4; i++) click(q("stepper-decrease"))
    expect(q("stepper-quantity")?.textContent).toBe("1")
    click(q("stepper-decrease")) // the remove button at quantity 1
    expect(q("stepper-quantity")).toBeNull()
    expect(q(addTestId)).not.toBeNull()
    click(q(addTestId))
    expect(q("stepper-quantity")?.textContent).toBe("1")
    expect(bag.writes).toEqual([
      [variantId, 1], [variantId, 2], [variantId, 3], [variantId, 4], [variantId, 5],
      [variantId, 4], [variantId, 3], [variantId, 2], [variantId, 1], [variantId, 0], [variantId, 1],
    ])
  })

  it("a returning shopper's restored quantity shows the stepper on first render", () => {
    bag.quantities.set(variantId, 3)
    mount(render())
    expect(q(addTestId)).toBeNull()
    expect(q("stepper-quantity")?.textContent).toBe("3")
    click(q("stepper-increase"))
    expect(q("stepper-quantity")?.textContent).toBe("4")
  })
})
