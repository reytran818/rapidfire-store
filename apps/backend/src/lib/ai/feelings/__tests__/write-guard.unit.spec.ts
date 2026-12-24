import { createMedusaContainer, ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { installFeelingsWriteGuards, withFeelingsWriteLock, withReviewedDraftFeelings } from "../write-guard"

const initial = () => ({
  id: "prod_test", title: "Example", handle: "example", categories: [{ id: "pcat_test", name: "Flower" }],
  strain_profile: { id: "strp_test", strain_type: "hybrid", lineage: null, brands: [], subcategory: null,
    effects: ["happy", "relaxed"], effects_source: "ai_suggested", effects_model: "test-model", effects_suggested_at: "2026-10-15T00:00:00.000Z" },
})

type Row = Record<string, any>
function fixture() {
  const product: Row = initial()
  const container = createMedusaContainer()
  const tails = new Map<string, Promise<void>>()
  const execute = jest.fn(async (_keys: unknown, fn: () => Promise<unknown>) => {
    const key = JSON.stringify(_keys)
    const prior = tails.get(key) ?? Promise.resolve()
    let release!: () => void
    tails.set(key, new Promise<void>((resolve) => { release = resolve }))
    await prior
    try { return await fn() } finally { release() }
  })
  const profiles: Row = {
    listStrainProfiles: jest.fn(async () => [structuredClone(product.strain_profile)]),
  }
  const products: Row = {
    listProducts: jest.fn(async () => [structuredClone(product)]),
    listProductCategories: jest.fn(async () => structuredClone(product.categories)),
  }
  const patch = (first: any, second: any) => first?.selector ? { id: "strp_test", ...first.data } : typeof first === "string" || second && !second.transactionManager && !second.manager
    ? { id: typeof first === "string" ? first : first.id, ...second }
    : Array.isArray(first) ? first[0] : first
  for (const verb of ["update", "upsert", "create"]) {
    profiles[`${verb}StrainProfiles`] = jest.fn(async (first, second) => {
      const data = patch(first, second)
      Object.assign(product.strain_profile, data)
      return data
    })
    products[`${verb}Products`] = jest.fn(async (first, second) => {
      const data = patch(first, second)
      if ("title" in data) product.title = data.title
      if ("category_ids" in data) product.categories = data.category_ids.map((id: string) => ({ id, name: "Other" }))
      return data
    })
    products[`${verb}ProductCategories`] = jest.fn(async (first, second) => {
      const data = patch(first, second)
      Object.assign(product.categories[0], data)
      return data
    })
  }
  container.register(ContainerRegistrationKeys.QUERY, { resolve: () => ({ graph: async () => ({ data: [structuredClone(product)] }) }) } as never)
  container.register("strain", { resolve: () => profiles } as never)
  container.register(Modules.PRODUCT, { resolve: () => products } as never)
  container.register(Modules.LOCKING, { resolve: () => ({ execute }) } as never)
  container.register("listingAssistant", { resolve: () => ({ listListingGenerations: async () => [] }) } as never)
  const links = { create: async () => undefined, dismiss: async () => undefined, delete: async () => undefined }
  container.register(ContainerRegistrationKeys.LINK, { resolve: () => links } as never)
  installFeelingsWriteGuards(container)
  return { container, product, profiles, products, execute }
}

it.each([
  ["strain type", "strain", { strain_type: "sativa" }],
  ["brand", "strain", { brands: ["example-brand"] }],
  ["lineage", "strain", { lineage: "Example A x Example B" }],
  ["subcategory", "strain", { subcategory: "other" }],
  ["title", "product", { title: "Changed example" }],
  ["category membership", "product", { category_ids: ["pcat_other"] }],
  ["category name", "category", { name: "Other" }],
])("clears saved AI feelings and all provenance before %s persistence", async (_label, entity, changes) => {
  const { product, profiles, products } = fixture()
  const service = entity === "strain" ? profiles : products
  const method = entity === "strain" ? "updateStrainProfiles" : entity === "product" ? "updateProducts" : "updateProductCategories"
  const id = entity === "strain" ? "strp_test" : entity === "product" ? "prod_test" : "pcat_test"
  if (entity === "strain") await service[method]({ id, ...changes })
  else await service[method](id, changes)
  expect(product.strain_profile).toMatchObject({ effects: [], effects_source: "staff", effects_model: null, effects_suggested_at: null })
})

it.each(["update", "upsert"])("covers %s array and selector writes used by imports and compensation", async (verb) => {
  for (const form of ["array", "selector"]) {
    const { product, profiles } = fixture()
    if (form === "array") await profiles[`${verb}StrainProfiles`]([{ id: "strp_test", strain_type: "sativa" }])
    else await profiles.updateStrainProfiles({ selector: { id: "strp_test" }, data: { strain_type: "sativa" } })
    expect(product.strain_profile.effects).toEqual([])
  }
})

it("preserves staff feelings and preserves AI provenance on unrelated or identical edits", async () => {
  const { product, profiles, products } = fixture()
  await profiles.updateStrainProfiles({ id: "strp_test", thc_percentage: 20 })
  await profiles.updateStrainProfiles({ id: "strp_test", strain_type: "hybrid" })
  await products.updateProducts("prod_test", { description: "Example description" })
  expect(product.strain_profile).toMatchObject(initial().strain_profile)
  product.strain_profile.effects_source = "staff"
  await profiles.updateStrainProfiles({ id: "strp_test", strain_type: "sativa" })
  expect(product.strain_profile.effects).toEqual(["happy", "relaxed"])
})

it("takes the same shared boundary for direct service writes during a locked read", async () => {
  const { container, profiles, product } = fixture()
  let release!: () => void
  let read!: () => void
  const paused = new Promise<void>((resolve) => { release = resolve })
  const observed = new Promise<void>((resolve) => { read = resolve })
  const saving = withFeelingsWriteLock(container, async () => {
    read()
    await paused
  })
  await observed
  const edit = profiles.updateStrainProfiles({ id: "strp_test", strain_type: "sativa" })
  await new Promise<void>((resolve) => setImmediate(resolve))
  const duringRead = product.strain_profile.strain_type
  release()
  await Promise.all([saving, edit])
  expect(duringRead).toBe("hybrid")
  expect(product.strain_profile.strain_type).toBe("sativa")
})

it("invalidates before attempting a grounding write that subsequently fails", async () => {
  const { container, product, profiles } = fixture()
  // Reinstall against a fresh method, as a different module service instance would be guarded at boot.
  profiles.updateStrainProfiles = jest.fn(async (data: Row) => {
    const row = Array.isArray(data) ? data[0] : data
    if (row.strain_type) throw new Error("write failed")
    Object.assign(product.strain_profile, row)
  })
  installFeelingsWriteGuards(container)
  await expect(profiles.updateStrainProfiles({ id: "strp_test", strain_type: "sativa" })).rejects.toThrow("write failed")
  expect(product.strain_profile.effects).toEqual([])
})

it("fails closed when the shared locking provider is unavailable", async () => {
  const scope = { resolve: () => { throw new Error("locking unavailable") } }
  const write = jest.fn()
  await expect(withFeelingsWriteLock(scope, write)).rejects.toThrow("locking unavailable")
  expect(write).not.toHaveBeenCalled()
})

it("does not restore an old AI suggestion after its facts were changed", async () => {
  const { product, profiles, container } = fixture()
  const original = structuredClone(product.strain_profile)
  container.register("listingAssistant", { resolve: () => ({ listListingGenerations: async () => [{
    id: "lgen_test", kind: "feelings", status: "succeeded", product_id: "prod_test", batch_id: null,
    model: "test-model", created_at: original.effects_suggested_at,
    compliance: { inputs: { title: "Example", strain_type: "hybrid", brand: "", category: "Flower", lineage: null, subcategory: null } },
    output: { terms: original.effects },
  }] }) } as never)
  await profiles.updateStrainProfiles({ id: "strp_test", strain_type: "sativa" })
  await profiles.updateStrainProfiles({ id: "strp_test", effects: original.effects, effects_source: original.effects_source, effects_model: original.effects_model, effects_suggested_at: original.effects_suggested_at })
  expect(product.strain_profile).toMatchObject({ strain_type: "sativa", effects: [], effects_source: "staff", effects_model: null, effects_suggested_at: null })
})

it("retains a restored suggestion when the audited facts still match", async () => {
  const { product, profiles, container } = fixture()
  const original = structuredClone(product.strain_profile)
  product.strain_profile.effects_source = "staff"
  container.register("listingAssistant", { resolve: () => ({ listListingGenerations: async () => [{
    id: "lgen_test", kind: "feelings", status: "succeeded", product_id: "prod_test", batch_id: null,
    model: "test-model", created_at: original.effects_suggested_at,
    compliance: { inputs: { title: "Example", strain_type: "hybrid", brand: "", category: "Flower", lineage: null, subcategory: null } },
    output: { terms: original.effects },
  }] }) } as never)
  await profiles.updateStrainProfiles({ ...original })
  expect(product.strain_profile).toMatchObject(original)
})

it("marks direct and import feelings edits as staff even when facts did not change", async () => {
  const { product, profiles } = fixture()
  await profiles.updateStrainProfiles({ id: "strp_test", effects: ["creative"] })
  expect(product.strain_profile).toMatchObject({ effects: ["creative"], effects_source: "staff", effects_model: null, effects_suggested_at: null })
})

it("rechecks AI provenance when a profile is linked back to a product", async () => {
  const { product, profiles, container } = fixture()
  const detached = structuredClone(product.strain_profile)
  product.strain_profile = null
  profiles.listStrainProfiles.mockResolvedValue([detached])
  const create = jest.fn(async () => { product.strain_profile = detached })
  profiles.updateStrainProfiles = jest.fn(async (data) => Object.assign(detached, Array.isArray(data) ? data[0] : data))
  const link = { create }
  container.register(ContainerRegistrationKeys.LINK, { resolve: () => link } as never)
  installFeelingsWriteGuards(container)
  await container.resolve(ContainerRegistrationKeys.LINK).create({ product: { product_id: "prod_test" }, strain: { strain_profile_id: "strp_test" } })
  expect(detached.effects).toEqual([])
  expect(detached.effects_source).toBe("staff")
})

it.each([{ id: ["strp_test"] }, { strain_type: "hybrid" }])("covers non-scalar selectors %j", async (selector) => {
  const { product, profiles } = fixture()
  await profiles.updateStrainProfiles({ selector, data: { strain_type: "sativa" } })
  expect(product.strain_profile.effects).toEqual([])
})

it("rejects duplicate profile targets in a bulk write before persisting conflicting snapshots", async () => {
  const { product, profiles } = fixture()
  await expect(profiles.updateStrainProfiles([
    { id: "strp_test", strain_type: "sativa" },
    { ...initial().strain_profile },
  ])).rejects.toThrow(/duplicate/i)
  expect(product.strain_profile.strain_type).toBe("hybrid")
})


it("keeps a new-draft suggestion only inside its exact reviewed product target", async () => {
  const { product, profiles, container } = fixture()
  const detached = structuredClone(product.strain_profile)
  product.strain_profile = null
  profiles.listStrainProfiles.mockResolvedValue([detached])
  profiles.updateStrainProfiles = jest.fn(async (data) => Object.assign(detached, Array.isArray(data) ? data[0] : data))
  const link = { create: jest.fn(async (_input?: unknown) => { product.strain_profile = detached }) }
  container.register(ContainerRegistrationKeys.LINK, { resolve: () => link } as never)
  container.register("listingAssistant", { resolve: () => ({ listListingGenerations: async (filter: Row) => filter.id ? [{ id: "lgen_draft", kind: "draft", status: "succeeded", applied_product_id: null }] : [{
    id: "lgen_test", kind: "feelings", status: "succeeded", product_id: null, batch_id: "lgen_draft",
    model: "test-model", created_at: detached.effects_suggested_at,
    compliance: { inputs: { title: "Example", strain_type: "hybrid", brand: null, category: "Flower", lineage: null, subcategory: null } }, output: { terms: detached.effects },
  }] }) } as never)
  installFeelingsWriteGuards(container)
  await withReviewedDraftFeelings(container, { product_id: "prod_test", generation_id: "lgen_draft" }, () => link.create({ product: { product_id: "prod_test" }, strain: { strain_profile_id: "strp_test" } } as never))
  expect(detached.effects_source).toBe("ai_suggested")
  expect(detached.effects).toEqual(["happy", "relaxed"])
})

it("refuses an external transaction whose commit would outlive the shared boundary", async () => {
  const { product, profiles } = fixture()
  await expect(profiles.updateStrainProfiles({ id: "strp_test", strain_type: "sativa" }, { transactionManager: {} })).rejects.toThrow(/transaction/i)
  expect(product.strain_profile.strain_type).toBe("hybrid")
})


it.each(["Products", "ProductCategories"])("covers core %s upserts used by product workflows", async (entity) => {
  const { product, products } = fixture()
  await products[`upsert${entity}`]([entity === "Products" ? { id: "prod_test", title: "Changed example" } : { id: "pcat_test", name: "Other" }])
  expect(product.strain_profile.effects).toEqual([])
})

it("clears AI provenance when the product was deleted before profile linking", async () => {
  const { container, product } = fixture()
  container.register(ContainerRegistrationKeys.QUERY, { resolve: () => ({ graph: async () => ({ data: [] }) }) } as never)
  const link = { create: jest.fn(async (_input: unknown) => undefined) }
  container.register(ContainerRegistrationKeys.LINK, { resolve: () => link } as never)
  installFeelingsWriteGuards(container)
  await link.create({ product: { product_id: "prod_test" }, strain: { strain_profile_id: "strp_test" } })
  expect(product.strain_profile).toMatchObject({ effects: [], effects_source: "staff", effects_model: null, effects_suggested_at: null })
})

it("keeps a concurrent metadata change from adding an unchecked product to a selector write", async () => {
  const { container, product, products } = fixture()
  const other = structuredClone(initial())
  other.id = "prod_other"
  other.handle = "other"
  other.strain_profile.id = "strp_other"
  const records = [product, other]
  let otherMatches = false
  products.listProducts = jest.fn(async () => [{ id: product.id }])
  products.updateProducts = jest.fn(async (selector: Row, data: Row) => {
    const ids = Array.isArray(selector.id) ? selector.id : [product.id, ...(otherMatches ? [other.id] : [])]
    const selected = records.filter((record) => ids.includes(record.id))
    for (const record of selected) record.title = data.title
    return selected
  })
  container.register(ContainerRegistrationKeys.QUERY, { resolve: () => ({ graph: async () => {
    // The photo writer only changes metadata and updated_at. It can make an
    // additional product match the original predicate after IDs were checked.
    otherMatches = true
    return { data: records.map((record) => structuredClone(record)) }
  } }) } as never)
  installFeelingsWriteGuards(container)
  await products.updateProducts({ updated_at: { $gte: "2026-10-15T00:00:00.000Z" } }, { title: "Changed example" })
  expect(product.title).toBe("Changed example")
  for (const record of records.filter((entry) => entry.title === "Changed example")) {
    expect(record.strain_profile).toMatchObject({ effects: [], effects_source: "staff", effects_model: null, effects_suggested_at: null })
  }
})

it("preserves AI feelings when an ID selector's additional predicates do not match", async () => {
  const { container, product, products } = fixture()
  product.status = "published"
  products.listProducts = jest.fn(async () => [])
  products.updateProducts = jest.fn(async (selector: Row, data: Row) => {
    const ids = Array.isArray(selector.id) ? selector.id : selector.status === product.status ? [product.id] : []
    if (ids.includes(product.id)) product.title = data.title
    return ids.map(() => product)
  })
  installFeelingsWriteGuards(container)
  await products.updateProducts({ id: product.id, status: "draft" }, { title: "Changed example" })
  expect(product.title).toBe("Example")
  expect(product.strain_profile).toMatchObject(initial().strain_profile)
})
