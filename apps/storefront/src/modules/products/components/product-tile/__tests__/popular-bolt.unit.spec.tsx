/** @jest-environment jsdom */
// Lane cards-popular-size-bolt (tech-debt 48): a listing card built from a GET /store/catalog-cards product (variant
// metadata cut to `denomination` and `popular` by the backend) puts the bolt and "(popular)" on the size staff flagged,
// else on the first size, and only while that size can be bought. The chip design itself is untouched.
jest.mock("server-only", () => ({}), { virtual: true })
jest.mock("@lib/config", () => ({ sdk: {} }))
jest.mock("@lib/data/regions", () => ({ getRegion: jest.fn() }))
jest.mock("@lib/context/bag-context", () => ({ useBag: () => ({
  ordinaryLimit: (_id: string, stock: number | null) => stock ?? Infinity,
  quantityOf: () => 0,
  quantityOfProduct: () => 0,
  isBusy: () => false,
  add: () => undefined,
  totalsSettled: true,
}) }))
jest.mock("../../../hooks/use-open-product", () => ({
  useOpenProduct: () => Object.assign(jest.fn(), { warm: jest.fn() }),
  isModifiedClick: () => false,
}))
jest.mock("@modules/common/components/localized-client-link", () => ({ __esModule: true, default: ({ children, ...props }: React.PropsWithChildren) => React.createElement("a", props, children) }))
jest.mock("next/image", () => ({ __esModule: true, default: () => null }))
jest.mock("next/dynamic", () => ({ __esModule: true, default: () => () => null }))

import React, { act } from "react"
import { createRoot } from "react-dom/client"
import ProductTile from ".."
import { toCatalogItem } from "@lib/data/catalog"
import { toCardItem } from "@lib/util/catalog-page-build"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

type Size = { id: string; title: string; denomination: number; popular?: boolean; stock?: number }

// Exactly the shape GET /store/catalog-cards sends (backend lib/catalog-cards/cards.ts).
const cardsProduct = (sizes: Size[]) => ({
  id: "prod_1",
  handle: "blue-dream",
  title: "Blue Dream",
  thumbnail: null,
  created_at: "2026-11-01T00:00:00.000Z",
  metadata: { unit: "oz" },
  categories: [],
  strain_profile: null,
  variants: sizes.map((s, i) => ({
    id: s.id,
    title: s.title,
    manage_inventory: true,
    allow_backorder: false,
    inventory_quantity: s.stock ?? 5,
    calculated_price: { calculated_amount: 30 + i * 20, original_amount: 30 + i * 20 },
    metadata: { denomination: s.denomination, popular: s.popular ?? false },
  })),
})

let host: HTMLDivElement
const mount = (sizes: Size[]) => {
  const item = toCardItem(toCatalogItem(cardsProduct(sizes) as never, {}, "usd"))
  host = document.createElement("div")
  document.body.appendChild(host)
  act(() => { createRoot(host).render(<ProductTile item={item as never} />) })
}
afterEach(() => host.remove())

const chips = () => Array.from(host.querySelectorAll<HTMLButtonElement>('[data-testid="tile-size"]'))
const popularChips = () => chips().filter((c) => c.textContent?.includes("(popular)")).map((c) => c.textContent?.replace(/\s*\(.*$/, ""))
const boltChips = () => chips().filter((c) => c.querySelector("svg")).map((c) => c.textContent?.replace(/\s*\(.*$/, ""))

const SIZES: Size[] = [
  { id: "v_eighth", title: "0.125oz", denomination: 0.125 },
  { id: "v_quarter", title: "0.25oz", denomination: 0.25 },
  { id: "v_half", title: "0.5oz", denomination: 0.5 },
]

it("puts the bolt and (popular) on the size staff flagged popular", () => {
  mount(SIZES.map((s) => (s.id === "v_quarter" ? { ...s, popular: true } : s)))
  expect(chips().map((c) => c.textContent?.replace(/\s*\(.*$/, ""))).toEqual(["3.5 g", "7 g", "14 g"])
  expect(popularChips()).toEqual(["7 g"])
  expect(boltChips()).toEqual(["7 g"])
  // The popular size is the one the card starts on.
  expect(chips().map((c) => c.getAttribute("aria-pressed"))).toEqual(["false", "true", "false"])
})

it("falls back to the first size when staff flagged none", () => {
  mount(SIZES)
  expect(popularChips()).toEqual(["3.5 g"])
  expect(boltChips()).toEqual(["3.5 g"])
})

it("drops the bolt when the staff-popular size is sold out (no other size takes it)", () => {
  mount(SIZES.map((s) => (s.id === "v_half" ? { ...s, popular: true, stock: 0 } : s)))
  expect(popularChips()).toEqual([])
  expect(boltChips()).toEqual([])
})

it("shows no bolt on a product with one size, even when staff flagged that size popular", () => {
  mount([{ id: "v_one", title: "0.125oz", denomination: 0.125, popular: true }])
  expect(host.textContent).not.toContain("(popular)")
  expect(host.querySelector('[data-testid="tile-size"] svg')).toBeNull()
})
