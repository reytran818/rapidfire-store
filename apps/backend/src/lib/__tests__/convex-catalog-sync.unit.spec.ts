import {
  basePriceChanged,
  baseUsdPrices,
  ensureStoreContext,
  planDescriptionUpdate,
  resolveDescriptionMode,
  resolveStockMode,
  syncConvexCatalog,
} from "../convex-catalog-sync"

const createRegions = jest.fn()
const updateStores = jest.fn()
jest.mock("@medusajs/medusa/core-flows", () => ({
  createInventoryItemsWorkflow: jest.fn(),
  createInventoryLevelsWorkflow: jest.fn(),
  createProductCategoriesWorkflow: jest.fn(),
  createProductsWorkflow: jest.fn(),
  createRegionsWorkflow: () => ({ run: createRegions }),
  createTaxRegionsWorkflow: () => ({ run: createRegions }),
  updateInventoryLevelsWorkflow: jest.fn(),
  updateProductsWorkflow: jest.fn(),
  updateStoresWorkflow: () => ({ run: updateStores }),
}))

// The installed native admin handler imports the same workflow from this entry.
jest.mock("@medusajs/core-flows", () => ({
  updateProductsWorkflow: (...args: unknown[]) => require("@medusajs/medusa/core-flows").updateProductsWorkflow(...args),
}))

describe("resolveStockMode (IMPORT_STOCK)", () => {
  it("defaults to missing", () => {
    expect(resolveStockMode(undefined)).toBe("missing")
    expect(resolveStockMode("")).toBe("missing")
    expect(resolveStockMode("missing")).toBe("missing")
  })

  it("overwrites only with an explicit set", () => {
    expect(resolveStockMode("set")).toBe("set")
    expect(resolveStockMode(" SET ")).toBe("set")
  })

  it("rejects anything else instead of guessing", () => {
    expect(() => resolveStockMode("overwrite")).toThrow(
      'IMPORT_STOCK must be "missing" (default) or "set"'
    )
    expect(() => resolveStockMode("1")).toThrow()
  })
})

describe("ensureStoreContext", () => {
  beforeEach(() => {
    createRegions.mockReset()
    updateStores.mockReset()
  })

  function container(regions: unknown[]) {
    const query = {
      graph: jest.fn(async ({ entity }: { entity: string }) => {
        if (entity === "store") {
          return {
            data: [
              {
                id: "store_1",
                default_sales_channel_id: "sc_1",
                supported_currencies: [{ currency_code: "usd" }],
              },
            ],
          }
        }
        if (entity === "region") {
          return { data: regions }
        }
        return { data: [{ id: "sp_1" }] }
      }),
    }
    return { resolve: () => query } as any
  }

  it("returns the sales channel and shipping profile for an existing region", async () => {
    await expect(ensureStoreContext(container([{ id: "reg_us" }]))).resolves.toEqual({
      salesChannelId: "sc_1",
      shippingProfileId: "sp_1",
    })
    expect(createRegions).not.toHaveBeenCalled()
  })

  it("never creates a region (so it can never add pp_system_default); points at the bootstrap", async () => {
    await expect(ensureStoreContext(container([]))).rejects.toThrow(
      /db:migrate/
    )
    expect(createRegions).not.toHaveBeenCalled()
  })
})

describe("resolveDescriptionMode (IMPORT_DESCRIPTIONS)", () => {
  it("defaults to protect", () => {
    expect(resolveDescriptionMode(undefined)).toBe("protect")
    expect(resolveDescriptionMode("")).toBe("protect")
    expect(resolveDescriptionMode("protect")).toBe("protect")
  })

  it("replaces only with an explicit convex", () => {
    expect(resolveDescriptionMode("convex")).toBe("convex")
    expect(resolveDescriptionMode(" CONVEX ")).toBe("convex")
  })

  it("rejects anything else instead of guessing", () => {
    expect(() => resolveDescriptionMode("overwrite")).toThrow(
      'IMPORT_DESCRIPTIONS must be unset or "convex"'
    )
    expect(() => resolveDescriptionMode("true")).toThrow()
  })
})

describe("planDescriptionUpdate (re-import protection)", () => {
  const generated = {
    description: "Generated text.",
    subtitle: "Generated subtitle",
    metadata: { description_source: "generated-v1" },
  }

  it("never blanks a non-empty Medusa value with an empty Convex value", () => {
    for (const empty of [null, undefined, "", "   "]) {
      for (const mode of ["protect", "convex"] as const) {
        for (const current of [
          generated,
          { description: "Human text", subtitle: "Human sub", metadata: {} },
          {
            description: "From convex",
            subtitle: "Sub",
            metadata: { description_source: "convex" },
          },
        ]) {
          const plan = planDescriptionUpdate(
            current,
            { description: empty, subtitle: empty },
            mode
          )
          expect(plan.update).toEqual({})
          expect(plan.metadata).toEqual({})
        }
      }
    }
  })

  it("does nothing when both sides are empty", () => {
    const plan = planDescriptionUpdate(
      { description: null, subtitle: "", metadata: null },
      { description: null, subtitle: null },
      "protect"
    )
    expect(plan.update).toEqual({})
  })

  it("fills an empty Medusa description and subtitle and marks the source", () => {
    const plan = planDescriptionUpdate(
      { description: null, subtitle: null, metadata: {} },
      { description: "From Convex", subtitle: "Short" },
      "protect"
    )
    expect(plan.update).toEqual({ description: "From Convex", subtitle: "Short" })
    expect(plan.metadata).toEqual({
      description_source: "convex",
      description_convex_hash: expect.any(String),
      subtitle_convex_hash: expect.any(String),
    })
  })

  it("fills only the empty field and leaves a non-empty human subtitle", () => {
    const plan = planDescriptionUpdate(
      { description: "", subtitle: "Human sub", metadata: {} },
      { description: "From Convex", subtitle: "Convex sub" },
      "protect"
    )
    expect(plan.update).toEqual({ description: "From Convex" })
  })

  it("does not overwrite a generated description without IMPORT_DESCRIPTIONS=convex", () => {
    const plan = planDescriptionUpdate(
      generated,
      { description: "Convex text", subtitle: "Convex sub" },
      "protect"
    )
    expect(plan.update).toEqual({})
    expect(plan.metadata).toEqual({})
  })

  it("does not overwrite a human-edited or unmarked description without IMPORT_DESCRIPTIONS=convex", () => {
    for (const metadata of [{}, { description_source: "human" }, null]) {
      const plan = planDescriptionUpdate(
        { description: "Edited by staff", subtitle: "Staff sub", metadata },
        { description: "Convex text", subtitle: "Convex sub" },
        "protect"
      )
      expect(plan.update).toEqual({})
    }
  })

  it("overwrites generated or human text only when Convex is non-empty and mode is convex", () => {
    const plan = planDescriptionUpdate(
      generated,
      { description: "Convex text", subtitle: "" },
      "convex"
    )
    // The empty Convex subtitle still leaves the generated subtitle alone.
    expect(plan.update).toEqual({ description: "Convex text" })
    expect(plan.metadata).toEqual({ description_source: "convex", description_convex_hash: expect.any(String) })

    const human = planDescriptionUpdate(
      { description: "Staff", subtitle: "Staff sub", metadata: {} },
      { description: "Convex text", subtitle: "Convex sub" },
      "convex"
    )
    expect(human.update).toEqual({
      description: "Convex text",
      subtitle: "Convex sub",
    })
  })

  it("keeps updating a value the sync itself wrote, even in protect mode", () => {
    const plan = planDescriptionUpdate(
      {
        description: "Old convex text",
        subtitle: "Old sub",
        metadata: planDescriptionUpdate({}, {
          description: "Old convex text", subtitle: "Old sub",
        }, "protect").metadata,
      },
      { description: "New convex text", subtitle: "New sub" },
      "protect"
    )
    expect(plan.update).toEqual({
      description: "New convex text",
      subtitle: "New sub",
    })
  })

  it("establishes ownership for matching copy in explicit mode, then writes nothing on identical runs", () => {
    const plan = planDescriptionUpdate(
      {
        description: "Same",
        subtitle: "Same sub",
        metadata: { description_source: "convex" },
      },
      { description: "Same", subtitle: "Same sub" },
      "convex"
    )
    expect(plan.update).toEqual({})
    expect(plan.metadata).toEqual({
      description_convex_hash: expect.any(String),
      subtitle_convex_hash: expect.any(String),
    })
    for (const mode of ["convex", "protect"] as const) {
      expect(planDescriptionUpdate(
        { description: "Same", subtitle: "Same sub", metadata: plan.metadata },
        { description: "Same", subtitle: "Same sub" },
        mode
      )).toEqual({ update: {}, metadata: {} })
    }
  })
})

describe("base price comparison (second import must report 0 price changes)", () => {
  const base = { amount: 38, currency_code: "usd", price_list_id: null, rules_count: 0 }
  const sale = { amount: 33, currency_code: "usd", price_list_id: "plist_sale", rules_count: 0 }

  it("ignores sale-list prices: a sale variant whose regular price matches is unchanged", () => {
    expect(basePriceChanged([base, sale], [{ amount: 38 }])).toBe(false)
    expect(basePriceChanged([sale, base], [{ amount: 38 }])).toBe(false)
    expect(baseUsdPrices([base, sale])).toEqual([base])
  })

  it("ignores rule-based and non-USD prices as well", () => {
    const ruled = { amount: 30, currency_code: "usd", price_list_id: null, rules_count: 1 }
    const eur = { amount: 35, currency_code: "eur", price_list_id: null, rules_count: 0 }
    expect(basePriceChanged([base, ruled, eur], [{ amount: 38 }])).toBe(false)
  })

  it("still detects a real change, a missing price and a price that should not exist", () => {
    expect(basePriceChanged([base, sale], [{ amount: 40 }])).toBe(true)
    expect(basePriceChanged([sale], [{ amount: 38 }])).toBe(true) // only a sale price: no base price yet
    expect(basePriceChanged([], [{ amount: 38 }])).toBe(true)
    expect(basePriceChanged([base], [])).toBe(true)
    expect(basePriceChanged([sale], [])).toBe(false)
    expect(basePriceChanged(undefined, [])).toBe(false)
  })
})

describe("weight stock plans", () => {
  it("uses exact half-grams for flower and keeps pack pools unchanged", () => {
    const { stockPlan } = require("../convex-catalog-sync")
    const flower = stockPlan({ name: "Flower", inventoryMode: "shared", unit: "oz", masterStockQuantity: 10 }, "flower", [0.125, 0.25, 0.5, 1], ["0.125oz", "0.25oz", "0.5oz", "1oz"])
    expect(flower.items.get("flower-pool")).toMatchObject({ stock: 70, stock_unit: "half_gram" })
    expect([...flower.links.values()].map((v: { required: number }) => v.required)).toEqual([7, 14, 28, 56])
    const packs = stockPlan({ name: "Packs", inventoryMode: "shared", unit: "unit", masterStockQuantity: 10 }, "packs", [1, 3, 5, 10], ["1 unit", "3 units", "5 units", "10 units"])
    expect(packs.items.get("packs-pool").stock).toBe(10)
    expect([...packs.links.values()].map((v: { required: number }) => v.required)).toEqual([1, 3, 5, 10])
  })
  it("refuses a shared pack pool whose sizes are not exact multiples of the smallest", () => {
    const { stockPlan } = require("../convex-catalog-sync")
    expect(() =>
      stockPlan({ name: "Packs", inventoryMode: "shared", unit: "unit", masterStockQuantity: 10 }, "packs", [4, 5, 10], ["4 units", "5 units", "10 units"])
    ).toThrow(/whole-number multiple/)
  })
  it("supports gram denominations including 1g and refuses fractional half-grams", () => {
    const { stockPlan } = require("../convex-catalog-sync")
    const plan = stockPlan({ name: "Flower", inventoryMode: "shared", unit: "g", masterStockQuantity: 10 }, "flower", [1, 3.5, 7], ["1g", "3.5g", "7g"])
    expect([...plan.links.values()].map((v: { required: number }) => v.required)).toEqual([2, 7, 14])
    expect(() => stockPlan({ name: "Flower", inventoryMode: "shared" }, "flower", [0.1], ["0.1g"])).toThrow(/half-gram/)
    expect(() => stockPlan({ name: "Flower", inventoryMode: "by_denomination" }, "flower", [1], ["1lb"])).toThrow(/receiving/)
  })
})


jest.mock("../sale-prices", () => ({ syncSalePrices: jest.fn(async () => ({})) }))

describe("sync with existing stock units", () => {
  it.each(["missing", "set"] as const)("refuses both mismatch directions before any product or inventory mutation, mode=%s", async (stockMode) => {
    const flows = require("@medusajs/medusa/core-flows")
    for (const stockUnit of ["half_gram", undefined]) {
      jest.clearAllMocks()
      const item = { id: "pool", sku: "flower-pool", metadata: { stock_unit: stockUnit }, location_levels: [{ id: "level", location_id: "warehouse", stocked_quantity: 896 }] }
      const graph = jest.fn(async ({ entity }: { entity: string }) => ({ data: ({
        store: [{ id: "store", default_sales_channel_id: "channel", supported_currencies: [{ currency_code: "usd" }] }],
        region: [{ id: "region" }], shipping_profile: [{ id: "shipping" }], stock_location: [{ id: "warehouse" }],
        inventory_item: [item], product_category: [],
        product: [{ id: "product", handle: "flower", metadata: { legacy_id: "legacy" }, variants: [] }],
      } as Record<string, unknown[]>)[entity] ?? [] }))
      const productService = { listProductOptions: jest.fn(async () => []), updateProductOptions: jest.fn() }
      const scope = { resolve: (key: string) => key === "query" ? { graph } : key === "product" ? productService : {} } as any
      const result = await syncConvexCatalog(scope, { stockMode, products: [{ _id: "legacy", slug: "flower", name: "Flower", available: true, inventoryMode: "shared", unit: stockUnit ? "unit" : "g", availableDenominations: [1, 3, 5], masterStockQuantity: 10 }] })
      expect(result.failed).toHaveLength(1)
      expect(result.failed[0]).toMatch(/stock unit|Convert/)
      expect(flows.updateProductsWorkflow).not.toHaveBeenCalled()
      expect(flows.createProductsWorkflow).not.toHaveBeenCalled()
      expect(flows.createInventoryItemsWorkflow).not.toHaveBeenCalled()
      expect(flows.updateInventoryLevelsWorkflow).not.toHaveBeenCalled()
      expect(productService.updateProductOptions).not.toHaveBeenCalled()
      expect(item.location_levels[0].stocked_quantity).toBe(896)
      expect(item.metadata.stock_unit).toBe(stockUnit)
    }
  })
})

describe("catalog re-import copy ownership through sync and native admin", () => {
  function fixture() {
    const flows = require("@medusajs/medusa/core-flows")
    const updates: Record<string, unknown>[] = []
    let product: any
    const persist = (patch: any) => {
      const metadata = { ...product?.metadata, ...patch.metadata }
      product = { ...product, ...patch, metadata }
      product.variants = product.variants?.map((variant: any, i: number) => ({
        ...variant, id: variant.id ?? `variant_${i}`, options: [],
      }))
      return { result: [structuredClone(product)] }
    }
    flows.createProductsWorkflow.mockImplementation(() => ({ run: async ({ input }: any) =>
      persist({ ...input.products[0], id: "product" }) }))
    flows.updateProductsWorkflow.mockImplementation(() => ({ run: async ({ input }: any) => {
      expect(input.products ?? input.selector).toBeDefined()
      const patch = input.products?.[0] ?? input.update
      updates.push(structuredClone(patch))
      return persist(patch)
    } }))
    const strain = {
      createStrainProfiles: async (input: any) => {
        product.strain_profile = { ...input, id: "profile" }
        return product.strain_profile
      },
      updateStrainProfiles: async (patch: any) => Object.assign(product.strain_profile, patch),
    }
    const graph = async ({ entity }: { entity: string }) => ({ data: ({
      store: [{ id: "store", default_sales_channel_id: "channel", supported_currencies: [{ currency_code: "usd" }] }],
      region: [{ id: "region" }], shipping_profile: [{ id: "shipping" }], stock_location: [{ id: "warehouse" }],
      inventory_item: [{ id: "item", sku: "flower", location_levels: [{ id: "level", location_id: "warehouse", stocked_quantity: 10 }] }],
      product: product ? [structuredClone(product)] : [],
    } as Record<string, unknown[]>)[entity] ?? [] })
    const scope = { resolve: (key: string) => key === "query" ? { graph } : key === "strain" ? strain
      : key === "product" ? { listProductOptions: async () => [] } : { create: async () => {} } } as any
    const sync = async (copy: { description?: string; shortDescription?: string }, descriptionMode: "protect" | "convex" = "protect") => {
      const result = await syncConvexCatalog(scope, { descriptionMode, products: [{
        _id: "legacy", slug: "flower", name: "Flower", available: true, ...copy,
      }] })
      expect(result.failed).toEqual([])
      return result
    }
    const edit = async (update: Record<string, string>) => {
      const { POST } = require("@medusajs/medusa/api/admin/products/[id]/route")
      const res = { status: jest.fn().mockReturnThis(), json: jest.fn() }
      await POST({ scope, params: { id: "product" }, validatedBody: update, queryConfig: { fields: ["id", "description", "subtitle", "metadata"] } }, res)
      expect(res.status).toHaveBeenCalledWith(200)
    }
    return { sync, edit, current: () => structuredClone(product), persist, updates }
  }

  it.each([
    { field: "description", hash: null },
    { field: "subtitle", hash: null },
    { field: "description", hash: "stale" },
    { field: "subtitle", hash: "stale" },
  ] as const)("claims matching $field with $hash ownership in explicit mode so protect mode can update it later", async ({ field, hash }) => {
    const f = fixture()
    await f.sync({ description: "Description A", shortDescription: "Subtitle A" })
    f.persist({ metadata: {
      description_source: "convex", description_convex_hash: hash, subtitle_convex_hash: hash,
    } })
    const flows = require("@medusajs/medusa/core-flows")
    const sourceField = field === "description" ? "description" : "shortDescription"
    const original = { [sourceField]: f.current()[field] }
    const other = field === "description" ? "subtitle" : "description"
    const otherBefore = f.current()[other]
    flows.updateProductsWorkflow.mockClear()
    expect(await f.sync(original, "convex")).toMatchObject({ updated: 1, unchanged: 0 })
    expect(f.current()[field]).toBe(original[sourceField])
    expect(f.current().metadata[`${field}_convex_hash`]).toEqual(expect.any(String))
    expect(f.current().metadata[`${other}_convex_hash`]).toBe(hash)
    expect(flows.updateProductsWorkflow).toHaveBeenCalledTimes(1)
    expect(Object.keys(f.updates.at(-1)!).sort()).toEqual(["id", "metadata"])

    for (const mode of ["convex", "protect"] as const) {
      flows.updateProductsWorkflow.mockClear()
      expect(await f.sync(original, mode)).toMatchObject({ updated: 0, unchanged: 1 })
      expect(flows.updateProductsWorkflow).not.toHaveBeenCalled()
    }

    expect(await f.sync({ description: "Description B", shortDescription: "Subtitle B" })).toMatchObject({ updated: 1 })
    expect(f.current()[field]).toBe(field === "description" ? "Description B" : "Subtitle B")
    expect(f.current()[other]).toBe(otherBefore)
  })

  it.each(["description", "subtitle"] as const)("preserves a native admin %s edit across unchanged and changed source re-imports", async (field) => {
    const f = fixture()
    const original = { description: "Source description A", shortDescription: "Source subtitle A" }
    await f.sync(original)
    expect(f.current()).toMatchObject({ description: original.description, subtitle: original.shortDescription })
    const metadata = f.current().metadata
    await f.edit({ [field]: "Staff copy B" })
    expect(f.current().metadata).toEqual(metadata)
    await f.sync(original)
    expect(f.current()[field]).toBe("Staff copy B")
    const newer = { description: "Source description C", shortDescription: "Source subtitle C" }
    await f.sync(newer)
    expect(f.current()[field]).toBe("Staff copy B")
    const other = field === "description" ? "subtitle" : "description"
    expect(f.current()[other]).toBe(other === "description" ? newer.description : newer.shortDescription)
    // Explicit overwrite still replaces edited copy and starts tracking it again.
    await f.sync(newer, "convex")
    expect(f.current()).toMatchObject({ description: newer.description, subtitle: newer.shortDescription })
    await f.sync(original)
    expect(f.current()).toMatchObject({ description: original.description, subtitle: original.shortDescription })
  })

  it("does not let importing a description claim an independently edited subtitle", async () => {
    const f = fixture()
    await f.sync({ description: "Source A" })
    await f.edit({ subtitle: "Staff subtitle" })
    await f.sync({ description: "Source C", shortDescription: "Source subtitle" })
    expect(f.current()).toMatchObject({ description: "Source C", subtitle: "Staff subtitle" })
  })

  it("tracks a subtitle imported without a description", async () => {
    const f = fixture()
    await f.sync({ shortDescription: "Subtitle A" })
    await f.sync({ shortDescription: "Subtitle C" })
    expect(f.current()).toMatchObject({ subtitle: "Subtitle C" })
    await f.edit({ subtitle: "Staff subtitle" })
    await f.sync({ shortDescription: "Subtitle A" })
    expect(f.current()).toMatchObject({ subtitle: "Staff subtitle" })
  })

  it("keeps tracking both fields filled on an existing product and preserves older unproven markers", async () => {
    const f = fixture()
    await f.sync({})
    await f.sync({ description: "Source A", shortDescription: "Subtitle A" })
    await f.sync({ description: "Source C", shortDescription: "Subtitle C" })
    expect(f.current()).toMatchObject({ description: "Source C", subtitle: "Subtitle C" })
    f.persist({ description: "Staff B", subtitle: "Staff sub", metadata: {
      description_source: "convex", description_convex_hash: null, subtitle_convex_hash: null,
    } })
    await f.sync({ description: "Source A", shortDescription: "Subtitle A" })
    expect(f.current()).toMatchObject({ description: "Staff B", subtitle: "Staff sub" })
  })
})

describe("catalog re-import lab ownership", () => {
  it.each(["coa_ai", "manual", "bulk_upload"])("preserves %s lab fields while updating catalog attributes", async (source) => {
    const flows = require("@medusajs/medusa/core-flows")
    flows.updateProductsWorkflow.mockImplementation(() => ({ run: async () => ({}) }))
    const profile = {
      id: "profile", thc_percentage: 30, cbd_percentage: 1, potency_unit: "percent",
      strain_type: "hybrid", effects: ["relaxed"], terpenes: ["limonene"],
      data_source: source, lab_certified: source === "coa_ai",
      coa_url: "https://lab.example.com/certificate.pdf", lab_tested_at: "2026-10-01",
      lab_updated_at: "2026-10-02T00:00:00.000Z", updated_by: "staff", tier: "old",
    }
    const labBefore = { ...profile }
    const service = {
      updateStrainProfiles: jest.fn(async (patch) => Object.assign(profile, patch)),
    }
    const graph = jest.fn(async ({ entity }: { entity: string }) => ({ data: ({
      store: [{ id: "store", default_sales_channel_id: "channel", supported_currencies: [{ currency_code: "usd" }] }],
      region: [{ id: "region" }], shipping_profile: [{ id: "shipping" }], stock_location: [{ id: "warehouse" }],
      inventory_item: [{ id: "item", sku: "flower", location_levels: [{ id: "level", location_id: "warehouse", stocked_quantity: 10 }] }],
      product: [{ id: "product", handle: "flower", title: "Flower", metadata: { legacy_id: "legacy" },
        variants: [{ id: "variant", sku: "flower", title: "Default", metadata: {} }], strain_profile: { ...profile } }],
    } as Record<string, unknown[]>)[entity] ?? [] }))
    const scope = { resolve: (key: string) => key === "query" ? { graph } : key === "strain" ? service
      : key === "product" ? { listProductOptions: async () => [] } : {} } as any
    const result = await syncConvexCatalog(scope, { products: [{
      _id: "legacy", slug: "flower", name: "Flower", available: true,
      thcPercentage: 20, cbdPercentage: 2, strainType: "sativa", effects: [], terpenes: [], tier: "new",
    }] })
    expect(result.failed).toEqual([])
    expect(service.updateStrainProfiles).toHaveBeenCalled()
    expect(profile).toMatchObject({ ...labBefore, tier: "new" })
    // Omit protected fields rather than writing a stale copy from the catalog snapshot.
    expect(service.updateStrainProfiles.mock.calls[0][0]).not.toHaveProperty("thc_percentage")
    expect(service.updateStrainProfiles.mock.calls[0][0]).not.toHaveProperty("effects")
  })
})

describe("catalog re-import never resets staff edits (audit 3 finding 5)", () => {
  const {
    assertImportAllowed,
    resolveAllowReset,
    STAFF_OWNED_PRODUCT_METADATA_KEYS,
    STAFF_OWNED_VARIANT_METADATA_KEYS,
  } = require("../convex-catalog-sync")

  function harness(opts: { orders?: unknown[]; product?: any } = {}) {
    const flows = require("@medusajs/medusa/core-flows")
    flows.updateProductsWorkflow.mockReset()
    flows.createProductsWorkflow.mockReset()
    const updates: any[] = []
    flows.updateProductsWorkflow.mockImplementation(() => ({ run: async ({ input }: any) => {
      updates.push(structuredClone(input.products?.[0] ?? input.update))
      return { result: [] }
    } }))
    const created: any[] = []
    flows.createProductsWorkflow.mockImplementation(() => ({ run: async ({ input }: any) => {
      created.push(structuredClone(input.products[0]))
      return { result: [{ id: "product", ...input.products[0] }] }
    } }))
    const graph = jest.fn(async ({ entity }: { entity: string }) => ({ data: ({
      store: [{ id: "store", default_sales_channel_id: "channel", supported_currencies: [{ currency_code: "usd" }] }],
      region: [{ id: "region" }], shipping_profile: [{ id: "shipping" }], stock_location: [{ id: "warehouse" }],
      inventory_item: [{ id: "item", sku: "flower", location_levels: [{ id: "level", location_id: "warehouse", stocked_quantity: 10 }] }],
      product_category: [{ id: "cat_import", handle: "vapes", metadata: { legacy_id: "c1" } }],
      order: opts.orders ?? [],
      product: opts.product ? [opts.product] : [],
    } as Record<string, unknown[]>)[entity] ?? [] }))
    const strain = { updateStrainProfiles: jest.fn(), createStrainProfiles: jest.fn(async () => ({ id: "profile" })) }
    const scope = { resolve: (key: string) => key === "query" ? { graph } : key === "strain" ? strain
      : key === "product" ? { listProductOptions: async () => [] } : { create: async () => {} } } as any
    return { scope, updates, created, graph }
  }

  const staffProduct = () => ({
    id: "product", handle: "flower", title: "Flower", status: "draft", thumbnail: "https://cdn.example.com/staff.webp",
    images: [{ url: "https://cdn.example.com/staff.webp" }], categories: [{ id: "cat_staff" }],
    metadata: { legacy_id: "legacy", low_stock_threshold: 9, reorder_pack_size: 12, net_weight: 1 },
    variants: [{ id: "variant", sku: "flower", title: "Default", prices: [], metadata: { denomination: null, sale_price: null, popular: true, low_stock_threshold: 4 } }],
  })
  const convexDoc = {
    _id: "legacy", slug: "flower", name: "Flower", available: true, categorySlug: "vapes",
    image: "https://cdn.example.com/convex.jpg", lowStockThreshold: 3, netWeight: 2,
  }

  it("lists the staff-owned keys in constants", () => {
    expect(STAFF_OWNED_PRODUCT_METADATA_KEYS).toEqual(expect.arrayContaining(["low_stock_threshold", "reorder_pack_size"]))
    expect(STAFF_OWNED_VARIANT_METADATA_KEYS).toEqual(expect.arrayContaining(["popular", "low_stock_threshold"]))
  })

  it("on update writes no status, images, thumbnail, category or staff-owned metadata, but still the other import fields", async () => {
    const h = harness({ product: staffProduct() })
    const result = await syncConvexCatalog(h.scope, { products: [{ ...convexDoc, name: "Flower Renamed" }] })
    expect(result.failed).toEqual([])
    const all = h.updates.filter((u) => u.id === "product")
    expect(all.length).toBeGreaterThan(0)
    for (const u of all) {
      for (const key of ["status", "thumbnail", "images", "category_ids"]) expect(u).not.toHaveProperty(key)
    }
    const merged = Object.assign({}, ...all)
    expect(merged.title).toBe("Flower Renamed")
    expect(merged.metadata).toMatchObject({ low_stock_threshold: 9, reorder_pack_size: 12, net_weight: 2 })
    const variants = merged.variants ?? []
    for (const v of variants) {
      if (v.metadata) expect(v.metadata).toMatchObject({ popular: true, low_stock_threshold: 4 })
    }
  })

  const merged = (h: any) => Object.assign({}, ...h.updates.filter((u: any) => u.id === "product"))

  it("downgrades a published product to draft when Convex says unavailable or archived", async () => {
    for (const flag of [{ available: false }, { archived: true }]) {
      const h = harness({ product: { ...staffProduct(), status: "published" } })
      await syncConvexCatalog(h.scope, { products: [{ ...convexDoc, ...flag }] })
      expect(merged(h).status).toBe("draft")
    }
  })

  it("leaves proposed, rejected and draft products untouched when Convex says unavailable", async () => {
    for (const status of ["rejected", "proposed", "draft"]) {
      const h = harness({ product: { ...staffProduct(), status } })
      await syncConvexCatalog(h.scope, { products: [{ ...convexDoc, available: false }] })
      expect(merged(h)).not.toHaveProperty("status")
    }
  })

  it("the draft-missing sweep drafts only PUBLISHED products, and the dry run counts the same", async () => {
    for (const [status, drafted] of [["published", 1], ["proposed", 0], ["rejected", 0], ["draft", 0]] as const) {
      for (const dryRun of [false, true]) {
        const h = harness({ product: { ...staffProduct(), status } })
        const other = { _id: "legacy_other", slug: "other", name: "Other", available: true, categorySlug: "vapes" }
        const result = await syncConvexCatalog(h.scope, { products: [other], draftMissing: true, dryRun })
        expect(result.drafted).toBe(drafted)
        const sweep = h.updates.filter((u) => u && u.id === "product" && u.status === "draft")
        expect(sweep.length).toBe(dryRun ? 0 : drafted)
      }
    }
  })

  it("never publishes an existing draft and writes no status for an already published available one", async () => {
    const draft = harness({ product: staffProduct() })
    await syncConvexCatalog(draft.scope, { products: [{ ...convexDoc, name: "Renamed" }] })
    expect(merged(draft)).not.toHaveProperty("status")
    const live = harness({ product: { ...staffProduct(), status: "published" } })
    await syncConvexCatalog(live.scope, { products: [{ ...convexDoc, name: "Renamed" }] })
    expect(merged(live)).not.toHaveProperty("status")
  })

  it("fills thumbnail, images and category only when empty, never overwriting", async () => {
    const empty = harness({ product: { ...staffProduct(), thumbnail: null, images: [], categories: [] } })
    await syncConvexCatalog(empty.scope, { products: [{ ...convexDoc, name: "Renamed" }] })
    expect(merged(empty)).toMatchObject({
      thumbnail: "https://cdn.example.com/convex.jpg",
      images: [{ url: "https://cdn.example.com/convex.jpg" }],
      category_ids: ["cat_import"],
    })
    const partial = harness({ product: { ...staffProduct(), thumbnail: null } })
    await syncConvexCatalog(partial.scope, { products: [{ ...convexDoc, name: "Renamed" }] })
    expect(merged(partial).thumbnail).toBe("https://cdn.example.com/convex.jpg")
    expect(merged(partial)).not.toHaveProperty("images")
    expect(merged(partial)).not.toHaveProperty("category_ids")
  })

  it("still gives a CREATED product its status, images, category and import metadata", async () => {
    const h = harness()
    await syncConvexCatalog(h.scope, { products: [{ ...convexDoc, popularDenomination: [], lowStockThreshold: 3 }] })
    expect(h.created[0]).toMatchObject({
      status: "draft", thumbnail: "https://cdn.example.com/convex.jpg", category_ids: ["cat_import"],
      metadata: { low_stock_threshold: 3, import_publish_pending: true },
    })
    expect(h.updates).toEqual([{ id: "product", status: "published", metadata: { import_publish_pending: "" } }])
    expect(h.created[0].images).toEqual([{ url: "https://cdn.example.com/convex.jpg" }])
  })

  it("publishes a CREATED product only after its stock is written, and the next run finishes one that was left a draft", async () => {
    const { createInventoryLevelsWorkflow } = require("@medusajs/medusa/core-flows")
    const h = harness()
    const items = h.graph.getMockImplementation()!
    h.graph.mockImplementation(async (q: any) => (q.entity === "inventory_item" ? { data: [{ id: "item", sku: "flower", location_levels: [] }] } : items(q)))
    const order: string[] = []
    createInventoryLevelsWorkflow.mockImplementation(() => ({ run: async () => { order.push(`levels, ${h.updates.length} published`); throw new Error("the database went away") } }))
    await expect(syncConvexCatalog(h.scope, { products: [convexDoc] })).rejects.toThrow("the database went away")
    expect(order).toEqual(["levels, 0 published"])
    expect(h.updates).toEqual([])
    createInventoryLevelsWorkflow.mockReset()

    const left = { ...staffProduct(), metadata: { ...staffProduct().metadata, import_publish_pending: true } }
    const again = harness({ product: left })
    expect(await syncConvexCatalog(again.scope, { products: [convexDoc] })).toMatchObject({ failed: [], updated: 1 })
    expect(again.updates.at(-1)).toEqual({ id: "product", status: "published", metadata: { import_publish_pending: "" } })
    // Not for sale in the old shop any more, or already published by staff: the mark does not publish it.
    const gone = harness({ product: left })
    await syncConvexCatalog(gone.scope, { products: [{ ...convexDoc, available: false }] })
    expect(gone.updates.every((u) => u.status === undefined)).toBe(true)
    const live = harness({ product: { ...left, status: "published" } })
    await syncConvexCatalog(live.scope, { products: [convexDoc] })
    expect(live.updates).toEqual([expect.objectContaining({ metadata: expect.objectContaining({ import_publish_pending: "" }) })])
    expect(live.updates[0]).not.toHaveProperty("status")
  })

  it("reports a publication that failed and goes on with the rest of the import", async () => {
    const { updateProductsWorkflow } = require("@medusajs/medusa/core-flows")
    const h = harness()
    updateProductsWorkflow.mockImplementation(() => ({ run: async () => { throw new Error("the product is gone") } }))
    const result = await syncConvexCatalog(h.scope, { products: [convexDoc] })
    expect(result.failed).toEqual(expect.arrayContaining(["publish batch: the product is gone"]))
    expect(result.created).toBe(1)
  })

  it("takes a live product off sale when its new size could not get a stock count, and the next import puts it back", async () => {
    const sized = { ...convexDoc, availableDenominations: [1], unit: "unit", inventoryMode: "shared" }
    const h = harness({ product: { ...staffProduct(), status: "published" } })
    const resolve = h.scope.resolve
    h.scope.resolve = (key: string) => (key === "query" ? { graph: async (q: any) => {
      if (q.entity === "product_variant") throw new Error("the database went away")
      return h.graph(q)
    } } : resolve(key))
    const result = await syncConvexCatalog(h.scope, { products: [sized] })
    expect(h.updates.at(-1)).toEqual({ id: "product", status: "draft", metadata: { import_publish_pending: true } })
    expect(result.failed.join("\n")).toContain("taken off sale")
  })

  it("leaves a live product on sale when the update that adds the new size fails", async () => {
    const { updateProductsWorkflow } = require("@medusajs/medusa/core-flows")
    const h = harness({ product: { ...staffProduct(), status: "published" } })
    const tried: any[] = []
    updateProductsWorkflow.mockImplementation(() => ({ run: async ({ input }: any) => { tried.push(...input.products); throw new Error("the SKU is taken") } }))
    const result = await syncConvexCatalog(h.scope, { products: [{ ...convexDoc, availableDenominations: [1], unit: "unit", inventoryMode: "shared" }] })
    expect(result.failed.join("\n")).toContain("the SKU is taken")
    expect(tried.some((u) => u.variants)).toBe(true)
    expect(tried.some((u) => u.status === "draft")).toBe(false)
  })

  it("dates a CREATED product by the old shop, so an import does not make the whole catalog New", async () => {
    const added = Date.UTC(2026, 5, 12, 9, 30)
    const createdWith = async (doc: Record<string, unknown>) => {
      const h = harness()
      const result = await syncConvexCatalog(h.scope, { products: [{ ...convexDoc, ...doc }] })
      expect(result).toMatchObject({ failed: [], created: 1 })
      return h.created[0].metadata
    }
    expect(await createdWith({ _creationTime: added })).toMatchObject({ published_at: "2026-06-12T09:30:00.000Z" })
    // New when staff publish it, and never a made-up date.
    expect(await createdWith({ _creationTime: added, available: false })).not.toHaveProperty("published_at")
    expect(await createdWith({})).not.toHaveProperty("published_at")
  })

  it("on update keeps the publish date the product has", async () => {
    const stored = "2026-12-01T00:00:00.000Z"
    const product = staffProduct()
    const h = harness({ product: { ...product, status: "published", metadata: { ...product.metadata, published_at: stored } } })
    await syncConvexCatalog(h.scope, { products: [{ ...convexDoc, _creationTime: Date.UTC(2026, 5, 12) }] })
    expect(merged(h).metadata).toMatchObject({ net_weight: 2, published_at: stored })
  })

  describe("IMPORT_DRY_RUN", () => {
    const { resolveDryRun } = require("../convex-catalog-sync")

    it("parses like IMPORT_ALLOW_RESET: trim, lowercase, true/false/1/0, anything else throws", () => {
      for (const v of [undefined, "", "  ", "false", "FALSE", "0", " 0 "]) expect(resolveDryRun(v)).toBe(false)
      for (const v of ["true", "True", " TRUE ", "1"]) expect(resolveDryRun(v)).toBe(true)
      for (const v of ["yes", "on", "tru", "2", "ture"]) expect(() => resolveDryRun(v)).toThrow(/IMPORT_DRY_RUN/)
    })

    it("plans the sync, reports counts and variant ids, and writes nothing", async () => {
      const flows = require("@medusajs/medusa/core-flows")
      const salePrices = require("../sale-prices")
      salePrices.syncSalePrices.mockClear()
      const product = staffProduct()
      product.variants.push({ id: "stray", sku: "flower-7", title: "7", prices: [], metadata: { denomination: 7 } } as any)
      const h = harness({ product })
      const doc = { ...convexDoc, name: "Flower Renamed", priceCents: 1000 }
      const newDoc = { _id: "legacy2", slug: "other", name: "Other", available: true, categorySlug: "vapes" }
      const result = await syncConvexCatalog(h.scope, { products: [doc, newDoc], dryRun: true, draftMissing: true })
      expect(result.failed).toEqual([])
      expect(result).toMatchObject({ created: 1, updated: 1, prices_changed: 1, drafted: 0 })
      expect(result.variant_ids_to_delete).toEqual(["stray"])
      expect(flows.updateProductsWorkflow).not.toHaveBeenCalled()
      expect(flows.createProductsWorkflow).not.toHaveBeenCalled()
      expect(h.updates).toEqual([])
      expect(h.created).toEqual([])
      expect(salePrices.syncSalePrices).not.toHaveBeenCalledWith(expect.anything(), expect.not.objectContaining({ dryRun: true }))
    })

    it("previews stock: IMPORT_STOCK=set level changes and new items are counted, nothing is written", async () => {
      const flows = require("@medusajs/medusa/core-flows")
      for (const name of ["createInventoryItemsWorkflow", "createInventoryLevelsWorkflow", "updateInventoryLevelsWorkflow"]) flows[name]?.mockClear?.()
      const salePrices = require("../sale-prices")
      salePrices.syncSalePrices.mockClear()
      const h = harness({ product: staffProduct() })
      const newDoc = { _id: "legacy2", slug: "other", name: "Other", available: true, categorySlug: "vapes", stock: 4 }
      const result = await syncConvexCatalog(h.scope, {
        products: [{ ...convexDoc, stock: 25 }, newDoc], dryRun: true, stockMode: "set",
      })
      expect(result.failed).toEqual([])
      expect(result).toMatchObject({ levels_set: 1, inventory_items_created: 1, updated: 1, created: 1 })
      for (const name of ["createInventoryItemsWorkflow", "createInventoryLevelsWorkflow", "updateInventoryLevelsWorkflow"]) {
        if (flows[name]) expect(flows[name]).not.toHaveBeenCalled()
      }
      expect(h.updates).toEqual([])
      // The sale list is previewed too (dry), never written.
      expect(salePrices.syncSalePrices).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ dryRun: true }))
      expect(result.sale_prices).not.toBeUndefined()
    })

    it("a stock-only change counts the product as updated, not unchanged", async () => {
      const h = harness({ product: staffProduct() })
      const unchanged = await syncConvexCatalog(h.scope, { products: [{ ...convexDoc, stock: 10 }], dryRun: true, stockMode: "set" })
      const stockOnly = await syncConvexCatalog(h.scope, { products: [{ ...convexDoc, stock: 99 }], dryRun: true, stockMode: "set" })
      expect(stockOnly.updated).toBe(1)
      expect(stockOnly.levels_set).toBe(1)
      expect(unchanged.levels_set).toBe(0)
    })

    it("does not refuse a store with orders: the verdict is reported by describeImportGuard", async () => {
      const h = harness({ orders: [{ id: "order_1" }], product: staffProduct() })
      await expect(syncConvexCatalog(h.scope, { products: [convexDoc], dryRun: true })).resolves.toBeDefined()
    })
  })

  describe("order guard (IMPORT_ALLOW_RESET)", () => {
    it("parses the flag strictly", () => {
      expect(resolveAllowReset(undefined)).toBe(false)
      expect(resolveAllowReset("")).toBe(false)
      expect(resolveAllowReset("false")).toBe(false)
      expect(resolveAllowReset(" TRUE ")).toBe(true)
      expect(() => resolveAllowReset("yes")).toThrow(/IMPORT_ALLOW_RESET/)
    })

    it("refuses when the store has any order, naming the flag", async () => {
      const h = harness({ orders: [{ id: "order_1" }] })
      await expect(assertImportAllowed(h.scope, false)).rejects.toThrow(/IMPORT_ALLOW_RESET=true/)
      await expect(assertImportAllowed(h.scope, true)).resolves.toBeUndefined()
    })

    it("allows a store with no orders", async () => {
      await expect(assertImportAllowed(harness().scope, false)).resolves.toBeUndefined()
    })

    it("fails closed when orders cannot be read", async () => {
      const h = harness()
      h.graph.mockRejectedValueOnce(new Error("db down"))
      await expect(assertImportAllowed(h.scope, false)).rejects.toThrow()
    })

    it("syncConvexCatalog writes nothing when it refuses", async () => {
      const flows = require("@medusajs/medusa/core-flows")
      const h = harness({ orders: [{ id: "order_1" }], product: staffProduct() })
      await expect(syncConvexCatalog(h.scope, { products: [convexDoc] })).rejects.toThrow(/IMPORT_ALLOW_RESET/)
      expect(flows.updateProductsWorkflow).not.toHaveBeenCalled()
      expect(flows.createProductsWorkflow).not.toHaveBeenCalled()
      await expect(syncConvexCatalog(h.scope, { products: [convexDoc], allowReset: true })).resolves.toBeDefined()
    })

    it("a dry run reports the refusal without throwing or writing", async () => {
      const { describeImportGuard } = require("../convex-catalog-sync")
      const h = harness({ orders: [{ id: "order_1" }] })
      expect(await describeImportGuard(h.scope, false)).toMatchObject({ has_orders: true, would_refuse: true })
      expect(await describeImportGuard(h.scope, true)).toMatchObject({ has_orders: true, would_refuse: false })
    })
  })
})
