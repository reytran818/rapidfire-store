import { basePriceUsd, photoStatus, hasPotencyNumber, isCertificateBackedLab, productRuleFacts, sizeHasPrice, sizeIsStocked, stockByVariant, variantStock } from "../rules"
import type { CatalogIndex } from "../../inventory/restock/types"

const cert = { coa_url: "https://example.com/c.pdf", lab_tested_at: "2026-09-01" }

describe("basePriceUsd: the price a shopper sees without a sale (finding 3)", () => {
  it("ignores a sale price list entry, so a size whose only USD price is a sale is missing its price", () => {
    expect(basePriceUsd([{ amount: 55, currency_code: "usd", price_list_id: "plist_sale" }])).toBeNull()
  })
  it("takes the base USD price even when a sale entry sits beside it", () => {
    expect(
      basePriceUsd([
        { amount: 55, currency_code: "usd", price_list_id: "plist_sale" },
        { amount: "30", currency_code: "usd", price_list_id: null },
      ])
    ).toBe(30)
  })
  it("ignores rule-bound and quantity-tier prices, like the sale list's regular price", () => {
    const usd = { currency_code: "usd", price_list_id: null }
    expect(basePriceUsd([{ ...usd, amount: 20, rules_count: 1 }])).toBeNull()
    expect(basePriceUsd([{ ...usd, amount: 20, min_quantity: 5 }])).toBeNull()
    expect(basePriceUsd([{ ...usd, amount: 20, max_quantity: 9 }])).toBeNull()
    expect(basePriceUsd([{ ...usd, amount: 20, rules_count: 1 }, { ...usd, amount: 30, rules_count: 0, min_quantity: null, max_quantity: null }])).toBe(30)
  })
  it("agrees with the sale list's regular price when several plain USD prices exist (the lowest)", () => {
    const usd = { currency_code: "usd", price_list_id: null }
    expect(basePriceUsd([{ ...usd, amount: 30 }, { ...usd, amount: 25 }])).toBe(25)
  })
  it("ignores other currencies and missing prices", () => {
    expect(basePriceUsd([{ amount: 30, currency_code: "eur", price_list_id: null }])).toBeNull()
    expect(basePriceUsd(null)).toBeNull()
  })
  it("a zero price is not a price", () => {
    expect(sizeHasPrice(basePriceUsd([{ amount: 0, currency_code: "usd" }]))).toBe(false)
    expect(sizeHasPrice(30)).toBe(true)
  })
})

describe("sizeIsStocked: one stock rule for every surface", () => {
  it("only a size the warehouse can sell now counts, and a size Medusa does not track has nothing to enter", () => {
    expect(sizeIsStocked("ok")).toBe(true)
    expect(sizeIsStocked("not_managed")).toBe(true)
    expect(sizeIsStocked("none")).toBe(false)
    expect(sizeIsStocked("no_level")).toBe(false)
  })
})

describe("certificate-backed lab data needs a potency number (finding 2)", () => {
  it("a certificate link and a test date with no numbers is not certificate-backed", () => {
    expect(isCertificateBackedLab({ ...cert, thc_percentage: null }, false)).toBe(false)
    expect(isCertificateBackedLab({ ...cert, thc_percentage: null, thc_mg_per_unit: null, thc_mg_total: null }, true)).toBe(false)
  })
  it("a link and a test date with a real number is certificate-backed", () => {
    expect(isCertificateBackedLab({ ...cert, thc_percentage: 22 }, false)).toBe(true)
  })
  it("the old import's placeholder zero is not a potency number when nothing else is on the record", () => {
    expect(hasPotencyNumber({ thc_percentage: 0 })).toBe(false)
    expect(isCertificateBackedLab({ ...cert, thc_percentage: 0, data_source: null }, false)).toBe(true)
    expect(isCertificateBackedLab({ thc_percentage: 0, coa_url: null, lab_tested_at: null, data_source: null }, true)).toBe(false)
  })
  it("hand-typed or bulk numbers stay not certificate-backed even with a link and a date", () => {
    for (const data_source of ["manual", "bulk_upload"]) {
      expect(isCertificateBackedLab({ ...cert, thc_percentage: 22, data_source }, false)).toBe(false)
    }
  })
})

describe("CBD products: every cannabinoid number counts as potency", () => {
  it.each(["cbd_percentage", "cbd_mg_per_unit", "cbd_mg_total"])("%s alone with a certificate is certificate-backed", (field) => {
    expect(hasPotencyNumber({ [field]: 12 })).toBe(true)
    expect(isCertificateBackedLab({ ...cert, [field]: 12, data_source: "coa_ai" }, true)).toBe(true)
  })
  it("a CBD zero with no lab record is still the placeholder, not a measurement", () => {
    expect(hasPotencyNumber({ cbd_percentage: 0 })).toBe(false)
  })
  it("a non-number CBD value never counts", () => {
    expect(hasPotencyNumber({ cbd_percentage: "12" })).toBe(false)
  })
})

describe("stockByVariant and variantStock", () => {
  const index: CatalogIndex = {
    items: [
      {
        inventory_item_id: "ii_pool",
        sku: "pool",
        title: "pool",
        stock_unit: "half_gram",
        stocked: 1,
        reserved: 0,
        variants: [
          { variant_id: "v_eighth", variant_sku: null, variant_title: "1/8", denomination: "0.125", required_quantity: 7, product_id: "p", product_handle: "p", product_title: "P", product_status: "published" },
          { variant_id: "v_quarter", variant_sku: null, variant_title: "1/4", denomination: "0.25", required_quantity: 14, product_id: "p", product_handle: "p", product_title: "P", product_status: "published" },
        ],
      },
    ],
  }
  it("a shared pool with one half-gram in it has no size that can be sold, and is short rather than out", () => {
    const stock = stockByVariant(index)
    expect(stock.get("v_eighth")).toBe("short")
    expect(stock.get("v_quarter")).toBe("short")
  })
  it("a variant that does not manage inventory is not_managed, and a variant with no item is no_level", () => {
    const stock = stockByVariant(index)
    expect(variantStock({ id: "v_eighth", manage_inventory: false }, stock)).toBe("not_managed")
    expect(variantStock({ id: "v_unknown" }, stock)).toBe("no_level")
  })
})

describe("productRuleFacts: one answer for lab applicability (finding 6)", () => {
  const stock = new Map([["v1", "ok" as const]])
  const variant = [{ id: "v1", title: "1/8", manage_inventory: true, prices: [{ amount: 30, currency_code: "usd" }] }]

  it("an accessories category by name makes lab data not applicable, whatever the handle", () => {
    const facts = productRuleFacts({ categories: ["Accessories"], product_type: null, lab: {}, appliedExtraction: false, variants: variant, stock })
    expect(facts.lab_applicable).toBe(false)
  })
  it("a flower category keeps lab data applicable", () => {
    const facts = productRuleFacts({ categories: ["Flower"], product_type: null, lab: {}, appliedExtraction: false, variants: variant, stock })
    expect(facts.lab_applicable).toBe(true)
    expect(facts.variants).toEqual([{ id: "v1", title: "1/8", usd_price: 30, stock: "ok" }])
  })
  it("certificate-backed only with a number, from the same rule the Lab data page uses", () => {
    const facts = productRuleFacts({ categories: ["Flower"], product_type: null, lab: { ...cert }, appliedExtraction: false, variants: variant, stock })
    expect(facts.coa_backed).toBe(false)
  })
})

describe("photoStatus", () => {
  it("is done only with a thumbnail and alt text on every image", () => {
    expect(photoStatus({ thumbnail: "x", images: [{ alt: "a" }] }).done).toBe(true)
    expect(photoStatus({ thumbnail: " ", images: [] }).done).toBe(false)
    expect(photoStatus({ thumbnail: "x", images: [{ alt: "a" }, { alt: " " }, { alt: null }] })).toEqual({ has_thumbnail: true, images_without_alt: 2, done: false })
  })
})
