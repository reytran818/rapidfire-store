import { PUBLIC_VARIANT_METADATA_KEYS } from "../../public-metadata"
import { CARD_STRAIN_FIELDS, toCard, type CardSource } from "../cards"

const source = (over: Partial<CardSource> = {}): CardSource => ({
  id: "prod_1",
  handle: "blue-dream",
  title: "Blue Dream",
  thumbnail: "https://cdn.example.com/a.webp",
  created_at: new Date("2026-11-01T00:00:00.000Z"),
  metadata: { unit: "g", published_at: "2026-11-02", legacy_id: "x", low_stock_threshold: 4, sale_price: 10 },
  categories: [{ id: "pcat_1", handle: "flower", name: "Flower", metadata: { tiers: [], legacy_id: "z" } } as never],
  strain_profile: {
    strain_type: "hybrid", tier: "top-shelf", brands: ["devour"], effects: ["relaxed"], effects_source: "staff",
    thc_percentage: 24.5, lab_certified: false, updated_by: "user_1", data_source: "manual", legacy_id: "l",
    consumption: "free text", featured: true,
  },
  variants: [
    {
      id: "variant_1", title: "3.5g", manage_inventory: true, allow_backorder: false,
      metadata: { denomination: 0.125, popular: true, low_stock_threshold: 2, sale_price: 30, legacy_id: "y" },
      calculated_price: { calculated_amount: 40, original_amount: 50, id: "pset", calculated_price: { price_list_id: "pl" } } as never,
    },
    { id: "variant_2", title: "Oz", manage_inventory: false, allow_backorder: false, calculated_price: null },
  ],
  ...over,
})

describe("toCard", () => {
  it("keeps only the public product, variant and category facts a catalog card reads", () => {
    const card = toCard(source(), { variant_1: 7 })
    expect(card.metadata).toEqual({ unit: "g", published_at: "2026-11-02" })
    expect(card.created_at).toBe("2026-11-01T00:00:00.000Z")
    expect(card.categories).toEqual([{ id: "pcat_1", handle: "flower", name: "Flower" }])
    expect(card.variants[0]).toEqual({
      id: "variant_1", title: "3.5g", manage_inventory: true, allow_backorder: false, inventory_quantity: 7,
      calculated_price: { calculated_amount: 40, original_amount: 50 },
      metadata: { denomination: 0.125, popular: true },
    })
    expect(card.variants[1]).toEqual({
      id: "variant_2", title: "Oz", manage_inventory: false, allow_backorder: false, inventory_quantity: null,
      calculated_price: null, metadata: {},
    })
  })

  it("sends exactly the public variant metadata keys (denomination, popular) and no staff key", () => {
    const card = toCard(source(), {})
    expect(Object.keys(card.variants[0].metadata).sort()).toEqual([...PUBLIC_VARIANT_METADATA_KEYS].sort())
    expect(card.variants[0].metadata).not.toHaveProperty("low_stock_threshold")
    expect(card.variants[0].metadata).not.toHaveProperty("sale_price")
    expect(toCard(source({ variants: [{ id: "v", title: "1 unit", metadata: null }] }), {}).variants[0].metadata).toEqual({})
  })

  it("applies the shopper lab view: numbers only when certified, never internal columns or free text", () => {
    const card = toCard(source(), {})
    expect(card.strain_profile).not.toBeNull()
    const profile = card.strain_profile as Record<string, unknown>
    expect(profile.thc_percentage).toBeNull()
    expect(profile.updated_by).toBeUndefined()
    expect(profile.data_source).toBeUndefined()
    expect(profile.legacy_id).toBeUndefined()
    expect(profile.consumption).toBeUndefined()
    expect(Object.keys(profile).every((k) => (CARD_STRAIN_FIELDS as readonly string[]).includes(k))).toBe(true)
    expect(profile.brands).toEqual(["devour"])

    const certified = toCard(source({ strain_profile: { thc_percentage: 24.5, lab_certified: true } }), {})
    expect((certified.strain_profile as Record<string, unknown>).thc_percentage).toBe(24.5)
  })

  it("reports unknown managed stock as null, like the store product route", () => {
    expect(toCard(source(), {}).variants[0].inventory_quantity).toBeNull()
    expect(toCard(source(), { variant_1: null }).variants[0].inventory_quantity).toBeNull()
    expect(toCard(source(), { variant_1: 0 }).variants[0].inventory_quantity).toBe(0)
  })

  it("has no strain profile when the product has none", () => {
    expect(toCard(source({ strain_profile: null }), {}).strain_profile).toBeNull()
  })
})
