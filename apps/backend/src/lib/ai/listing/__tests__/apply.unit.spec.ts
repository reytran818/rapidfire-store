import { decideProductUpdate, hashText } from "../../../../scripts/apply-product-descriptions"
import { buildCreateProduct, buildExistingUpdate, buildStockPlan, decideCopyUpdate, EDITED_SOURCE } from "../apply"
import { DESCRIPTION_SOURCE_PHOTO, type ExistingProduct } from "../draft"

const NOW = "2026-10-11T12:00:00.000Z"
const DRAFTED = "Moon Melon is a vape cartridge from SampleBrand."
const SUB = "Hybrid vape cartridge · 1 g"

it("never rounds a shared pack ratio that would promise more units than stocked", () => {
  const sizes = { unit: "unit" as const, inventory_mode: "shared" as const, denominations: [3, 4], net_weight: null, net_weight_unit: null, pack_size: null }
  expect(() => buildStockPlan("Example", "example", sizes)).toThrow(/multiple.*smallest/i)
  expect(buildStockPlan("Example", "example", { ...sizes, denominations: [3, 6, 12] }).links.map((link) => link.required_quantity)).toEqual([1, 2, 4])
})

function product(over: Partial<ExistingProduct> = {}): ExistingProduct & { brands: string[] } {
  return {
    id: "prod_1",
    title: "Moon Melon",
    handle: "moon-melon",
    description: null,
    subtitle: null,
    metadata: { legacy_id: "abc" },
    category: null,
    brand: null,
    strain_type: null,
    subcategory: null,
    tier: null,
    size_labels: ["1 unit"],
    images: [{ id: "img_1", url: "https://cdn.example/1.webp", metadata: null }],
    brands: [],
    ...over,
  }
}

describe("human-edit protection", () => {
  it("fills an empty description, marked generated-photo-v1 with content hashes", () => {
    const d = decideCopyUpdate(product(), { text: DRAFTED, drafted: DRAFTED }, { text: SUB, drafted: SUB }, NOW)
    expect(d.action).toBe("write")
    if (d.action !== "write") return
    expect(d.description).toBe(DRAFTED)
    expect(d.subtitle).toBe(SUB)
    expect(d.metadata).toMatchObject({
      legacy_id: "abc",
      description_source: DESCRIPTION_SOURCE_PHOTO,
      description_generated_hash: hashText(DRAFTED),
      subtitle_generated_hash: hashText(SUB),
    })
  })

  it("never replaces a human-written description", () => {
    const d = decideCopyUpdate(
      product({ description: "Written by staff.", metadata: {} }),
      { text: DRAFTED, drafted: DRAFTED },
      null,
      NOW
    )
    expect(d).toEqual({ action: "skip", reason: "human_description" })
  })

  it("never replaces a generated description a person edited afterwards", () => {
    const meta = { description_source: DESCRIPTION_SOURCE_PHOTO, description_generated_hash: hashText(DRAFTED) }
    const d = decideCopyUpdate(product({ description: `${DRAFTED} Edited.`, metadata: meta }), { text: "New.", drafted: "New." }, null, NOW)
    expect(d).toEqual({ action: "skip", reason: "edited_after_generation" })
  })

  it("refreshes a generated description nobody touched", () => {
    const meta = { description_source: "generated-v1", description_generated_hash: hashText(DRAFTED) }
    const next = "Moon Melon is a vape cartridge from SampleBrand, listed as a hybrid."
    const d = decideCopyUpdate(product({ description: DRAFTED, metadata: meta }), { text: next, drafted: next }, null, NOW)
    expect(d).toMatchObject({ action: "write", description: next, metadata: { description_source: DESCRIPTION_SOURCE_PHOTO } })
  })

  it("text staff changed in the review counts as human: a later run will not replace it", () => {
    const d = decideCopyUpdate(product(), { text: `${DRAFTED} Staff line.`, drafted: DRAFTED }, null, NOW)
    expect(d.action).toBe("write")
    if (d.action !== "write") return
    expect(d.metadata.description_source).toBe(EDITED_SOURCE)
    expect(d.metadata).not.toHaveProperty("description_generated_hash")
    // The next run sees a human description.
    const later = decideProductUpdate({ description: d.description, subtitle: null, metadata: d.metadata }, { description: "x", subtitle: "y" }, NOW)
    expect(later).toEqual({ action: "skip", reason: "human_description" })
  })

  it("an edited subtitle is marked as kept", () => {
    const d = decideCopyUpdate(product(), { text: DRAFTED, drafted: DRAFTED }, { text: "Staff subtitle", drafted: SUB }, NOW)
    expect(d.action === "write" && d.metadata.subtitle_generated_hash).toBe("kept")
  })

  it("buildExistingUpdate reports the skip and writes nothing for a human description", () => {
    const update = buildExistingUpdate(
      product({ description: "Written by staff." }),
      { description: { text: DRAFTED, drafted: DRAFTED }, subtitle: null, overwrite_human_copy: false, attributes: {}, add_images: [] },
      NOW
    )
    expect(update.product).toBeNull()
    expect(update.skipped[0].field).toBe("description")
  })

  it("only an explicit staff choice replaces human copy, and it is then marked as edited", () => {
    const update = buildExistingUpdate(
      product({ description: "Written by staff." }),
      { description: { text: DRAFTED, drafted: DRAFTED }, subtitle: null, overwrite_human_copy: true, attributes: {}, add_images: [] },
      NOW
    )
    expect(update.product?.description).toBe(DRAFTED)
    expect((update.product?.metadata as Record<string, unknown>).description_source).toBe(EDITED_SOURCE)
  })

  it("saves a subtitle ticked on its own (no description)", () => {
    const update = buildExistingUpdate(
      product({ description: "Written by staff.", subtitle: null }),
      { description: null, subtitle: { text: SUB, drafted: SUB }, overwrite_human_copy: false, attributes: {}, add_images: [] },
      NOW
    )
    expect(update.product?.subtitle).toBe(SUB)
    expect(update.product?.description).toBeUndefined()
    expect(update.changes).toEqual([{ field: "subtitle", before: null, after: SUB }])
    expect((update.product?.metadata as Record<string, unknown>).subtitle_generated_hash).toBe(hashText(SUB))
  })

  it("a subtitle-only save never replaces a human subtitle unless staff choose to, and edited text is kept as human", () => {
    const human = product({ subtitle: "Staff subtitle", metadata: {} })
    const sel = { description: null, subtitle: { text: SUB, drafted: SUB }, overwrite_human_copy: false, attributes: {}, add_images: [] }
    const skipped = buildExistingUpdate(human, sel, NOW)
    expect(skipped.product).toBeNull()
    expect(skipped.skipped[0].field).toBe("subtitle")
    const replaced = buildExistingUpdate(human, { ...sel, overwrite_human_copy: true }, NOW)
    expect(replaced.product?.subtitle).toBe(SUB)
    expect((replaced.product?.metadata as Record<string, unknown>).subtitle_generated_hash).toBe("kept")
    const edited = buildExistingUpdate(product({ subtitle: null }), { ...sel, subtitle: { text: "Edited subtitle", drafted: SUB } }, NOW)
    expect((edited.product?.metadata as Record<string, unknown>).subtitle_generated_hash).toBe("kept")
  })

  it("adds gallery photos with alt text in image metadata and keeps existing images", () => {
    const update = buildExistingUpdate(
      product(),
      {
        description: null,
        subtitle: null,
        overwrite_human_copy: false,
        attributes: {},
        add_images: [{ url: "https://cdn.example/new.webp", alt: { text: "Front of the box", drafted: "Front of the box" } }],
      },
      NOW
    )
    expect(update.product?.images).toEqual([
      { id: "img_1", url: "https://cdn.example/1.webp", metadata: undefined },
      { url: "https://cdn.example/new.webp", metadata: { alt: "Front of the box", alt_source: DESCRIPTION_SOURCE_PHOTO, alt_hash: hashText("Front of the box") } },
    ])
  })
})

describe("draft creation stays unpublished", () => {
  const data = {
    title: "Quiet Meadow",
    handle: "hilltop-testers-35g-quiet-meadow",
    description: { text: "Quiet Meadow is a flower from Hilltop Testers.", drafted: "Quiet Meadow is a flower from Hilltop Testers." },
    subtitle: { text: "Indica flower · 3.5 g", drafted: "Indica flower · 3.5 g" },
    category_id: "pcat_flower",
    brand_slug: "hilltop-testers",
    strain_type: "indica" as const,
    subcategory: null,
    tier: null,
    sizes: { unit: "oz" as const, inventory_mode: "by_denomination" as const, denominations: [0.25, 0.125], net_weight: 3.5, net_weight_unit: "g" as const, pack_size: null },
    images: [{ url: "https://cdn.example/a.webp", alt: { text: "Front of the jar", drafted: "Front of the jar" } }],
  }
  const built = buildCreateProduct(data, { sales_channel_id: "sc_1", shipping_profile_id: "sp_1", now_iso: NOW })

  it("is a draft with no prices, attached like the catalog sync", () => {
    expect(built.product.status).toBe("draft")
    expect(built.product.variants.every((v) => v.prices.length === 0)).toBe(true)
    expect(built.product.variants.every((v) => v.manage_inventory === false)).toBe(true)
    expect(built.product.sales_channels).toEqual([{ id: "sc_1" }])
    expect(built.product.shipping_profile_id).toBe("sp_1")
    expect(built.product.options).toEqual([{ title: "Size", values: ["0.125oz", "0.25oz"] }])
    expect(built.product.variants.map((v) => [v.title, v.sku, v.metadata.denomination])).toEqual([
      ["0.125oz", "hilltop-testers-35g-quiet-meadow-0.125", 0.125],
      ["0.25oz", "hilltop-testers-35g-quiet-meadow-0.25", 0.25],
    ])
    expect(built.product.metadata).toMatchObject({ inventory_mode: "by_denomination", unit: "oz", net_weight: 3.5, description_source: DESCRIPTION_SOURCE_PHOTO })
    expect(built.product.images[0].metadata).toMatchObject({ alt: "Front of the jar" })
    expect(built.strain).toEqual({ brands: ["hilltop-testers"], strain_type: "indica", subcategory: null, tier: null })
  })

  it("stocks nothing: every inventory level starts at 0", () => {
    expect(built.stock.items.every((i) => i.stocked_quantity === 0)).toBe(true)
    expect(built.stock.items.map((i) => i.sku)).toEqual(["hilltop-testers-35g-quiet-meadow-0.125", "hilltop-testers-35g-quiet-meadow-0.25"])
  })

  it("shared pools follow the store model: required quantity = size / smallest", () => {
    const plan = buildStockPlan("Moon Melon", "moon-melon", {
      unit: "unit",
      inventory_mode: "shared",
      denominations: [5, 1, 3],
      net_weight: 1,
      net_weight_unit: "g",
      pack_size: null,
    })
    expect(plan.items).toEqual([{ sku: "moon-melon-pool", title: "Moon Melon (shared stock)", stocked_quantity: 0 }])
    expect(plan.links.map((l) => [l.variant_sku, l.required_quantity])).toEqual([
      ["moon-melon-1", 1],
      ["moon-melon-3", 3],
      ["moon-melon-5", 5],
    ])
  })
})
