import type { BuilderProduct } from "@lib/data/deals"
import { filterDealProducts } from "../presentation"

const product = (
  id: string,
  title: string,
  category: string,
  brands: string[],
  cents: number
): BuilderProduct => ({
  product_id: id,
  variant_id: id,
  handle: id,
  title,
  category_handle: category,
  brands,
  unit_cents: cents,
  original_cents: cents + 500,
  thumbnail: null,
  max_units: 1,
})

const products = [
  product("b", "Zest", "edibles", ["mountain", "orchard"], 1100),
  product("c", "Fern", "pre-rolls", ["mountain"], 900),
  product("a", "Fern", "edibles", ["orchard"], 900),
  product("d", "Oak", "edibles", [], 1000),
]

const brandNames = { orchard: "The Orchard", mountain: "Mountain Studio" }

it("combines search, brand and category without duplicating a collaboration", () => {
  expect(filterDealProducts(products, {
    search: "  MOUNTAIN STUDIO ",
    brand: "orchard",
    category: "edibles",
    sort: "name",
  }, brandNames).map((item) => item.product_id)).toEqual(["b"])
  expect(filterDealProducts(products, {
    search: "mountain",
    brand: "mountain",
    category: "",
    sort: "name",
  }, brandNames).map((item) => item.product_id)).toEqual(["c", "b"])
})

it.each([
  ["name", ["a", "c", "d", "b"]],
  ["price-asc", ["a", "c", "d", "b"]],
  ["price-desc", ["b", "d", "a", "c"]],
] as const)("sorts by %s with stable title and id ties", (sort, expected) => {
  const filtered = filterDealProducts(products, { search: "", brand: "", category: "", sort }, brandNames)
  expect(filtered.map((item) => item.product_id)).toEqual(expected)
  expect(products.map((item) => item.product_id)).toEqual(["b", "c", "a", "d"])
})
