import type { CatalogItem } from "@lib/data/catalog"
import { emptyFilters } from "../catalog-filters"
import { buildCatalogPage, buildTierView, CARD_ITEM_KEYS, cardKeysComplete } from "../catalog-page-build"

// Speed lane: a listing's page data was mostly card details the tile never reads (lineage, lab numbers, feelings,
// price ranges, dates, category data). Tiles sent to the browser now carry only the card keys.
const item = (id: string, over: Partial<CatalogItem> = {}): CatalogItem => ({
  id, handle: id, title: id, thumbnail: "https://cdn.example.com/a.webp", photoCutout: false, listedAt: "2026-11-01",
  brand: "Alpha", brandSlug: "alpha", brands: [{ slug: "alpha", name: "Alpha" }], productType: null, netWeight: "3.5 g",
  packSize: null, metaLine: "", category: { handle: "flower", name: "Flower" }, strain: "indica", tier: "top",
  tierLabel: "Top", format: null, formatLabel: null, feelings: ["relaxed"], feelingsSource: "staff", lineage: "A x B",
  thc: 24, cbd: null, potency: "24% THC", minPrice: 40, maxPrice: 40, currency: "usd", sizes: ["3.5 g"],
  variants: [{ id: `${id}_v`, title: "3.5g", label: "3.5 g", popular: false, price: 40, originalPrice: null, stock: 3, purchasable: true }],
  isNew: false, onSale: false, soldOut: false, featured: false, ...over,
})

it("sends only the card keys for a page, while filters still read every fact on the server", () => {
  const page = buildCatalogPage([item("a"), item("b", { strain: "sativa" })], { ...emptyFilters(), strain: ["indica"] })
  expect(page.items.map((i) => i.id)).toEqual(["a"])
  expect(Object.keys(page.items[0]).sort()).toEqual([...CARD_ITEM_KEYS].sort())
  expect(page.items[0].variants[0].price).toBe(40)
  expect(page.facets.strain.length).toBeGreaterThan(0)
})

it("lists every CardItem key (checked by the compiler)", () => {
  expect(cardKeysComplete).toBe(true)
})

it("sends only the card keys in the tier rails", () => {
  const view = buildTierView([item("a")], {
    id: "c", name: "Flower", handle: "flower", description: null, highlight: null, heroImage: null, heroImageSize: null, count: 1, parentId: null,
    tiers: [{ slug: "top", name: "Top" }], subcategories: [], brands: [],
  })
  expect(Object.keys(view.tiers[0].items[0]).sort()).toEqual([...CARD_ITEM_KEYS].sort())
})
