import { createWorkflow, WorkflowResponse } from "@medusajs/framework/workflows-sdk"
import { updateListingStrainProfileStep } from "../../../../workflows/listing/apply-to-product"
import { createMedusaContainer, ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { installFeelingsWriteGuards } from "../write-guard"
import { setAnthropicForTesting } from "../../client"
import { updateLabDataWorkflow } from "../../../../workflows/lab-data/update-lab-data"
import { suggestFeelingsWorkflow, verifiedFeelingsProvenance } from "../../../../workflows/lab-data/suggest-feelings"

const savedEnv = { ...process.env }
const facts = { title: "Example", strain_type: "hybrid" as const, brand: null, category: null, lineage: null, subcategory: null }
const answer = { model: "claude-opus-5-5", stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify({ terms: ["happy", "relaxed"] }) }], usage: { input_tokens: 100, output_tokens: 20 } }
const create = jest.fn(async () => answer)
const rows: Array<Record<string, any>> = []
const update = jest.fn(async (data) => Object.assign(rows.find((row) => row.id === data.id)!, data))
function scope(effects: string[] = [], lineage: string | null = null) {
  const container = createMedusaContainer()
  container.register("listingAssistant", { resolve: () => ({
    listListingGenerations: async (filter: any) => rows.filter((row) => !filter.id || row.id === filter.id),
    createListingGenerations: async (data: any) => { const row = { id: `lgen_${rows.length}`, created_at: new Date(), cost_usd: 0, ...data }; rows.push(row); return row },
    updateListingGenerations: update,
  }) } as never)
  container.register(ContainerRegistrationKeys.QUERY, { resolve: () => ({ graph: async () => ({ data: [{ id: "prod_test", title: "Example", handle: "example", categories: [], strain_profile: { id: "strp_test", strain_type: "hybrid", lineage, effects } }] }) }) } as never)
  container.register(Modules.LOCKING, { resolve: () => ({ execute: async (_key: string, fn: () => Promise<unknown>) => fn() }) } as never)
  return container
}

beforeEach(() => {
  process.env.ANTHROPIC_API_KEY = "test-only"
  process.env.AI_FEATURES = "test"
  process.env.AI_LISTING_MONTHLY_BUDGET_USD = "50"
  rows.length = 0
  create.mockReset().mockResolvedValue(answer)
  update.mockClear()
  setAnthropicForTesting({ beta: { messages: { create } } } as never)
})
afterEach(() => { process.env = { ...savedEnv }; setAnthropicForTesting(null) })

it("makes no call and no reservation when AI is off or the key is missing", async () => {
  for (const mode of ["off", "missing-key"]) {
    if (mode === "off") process.env.AI_FEATURES = "off"
    else { process.env.AI_FEATURES = "test"; delete process.env.ANTHROPIC_API_KEY }
    const { result } = await suggestFeelingsWorkflow(scope()).run({ input: { product_id: "prod_test", actor_id: "usr_test" } })
    expect(result.terms).toEqual([])
    expect(result.message).toMatch(/ANTHROPIC_API_KEY/)
  }
  expect(rows).toHaveLength(0)
  expect(create).not.toHaveBeenCalled()
})
it("never replaces entered feelings or calls the model for them", async () => {
  const { result } = await suggestFeelingsWorkflow(scope(["creative"])).run({ input: { product_id: "prod_test", actor_id: "usr_test" } })
  expect(result.terms).toEqual([])
  expect(create).not.toHaveBeenCalled()
})
it("logs inputs, output and real usage against the listing budget without saving a profile", async () => {
  const { result } = await suggestFeelingsWorkflow(scope()).run({ input: { product_id: "prod_test", actor_id: "usr_test" } })
  expect(result.terms).toEqual(["happy", "relaxed"])
  expect(rows[0]).toMatchObject({ kind: "feelings", status: "succeeded", reserved_usd: 0, created_by: "usr_test", compliance: { inputs: facts }, output: { terms: result.terms }, input_tokens: 100, output_tokens: 20 })
  expect(rows[0].cost_usd).toBeGreaterThan(0)
})
it("honours the shared budget before any paid call", async () => {
  process.env.AI_LISTING_MONTHLY_BUDGET_USD = "0"
  await expect(suggestFeelingsWorkflow(scope()).run({ input: { product_id: "prod_test", actor_id: "usr_test" } })).rejects.toBeDefined()
  expect(create).not.toHaveBeenCalled()
})
it("verifies provenance independent of JSONB key ordering and refuses another target or edited terms", async () => {
  rows.push({ id: "lgen_suggestion", kind: "feelings", status: "succeeded", product_id: "prod_test", batch_id: null, model: "test-model", created_at: "2026-10-15T00:00:00Z", compliance: { inputs: { subcategory: null, lineage: null, category: null, brand: null, strain_type: "hybrid", title: "Example" } }, output: { terms: ["happy", "relaxed"] } })
  const input = { terms: ["happy", "relaxed"], source: "ai_suggested", suggestion_id: "lgen_suggestion", product_id: "prod_test", facts }
  expect((await verifiedFeelingsProvenance(scope(), input)).effects_source).toBe("ai_suggested")
  await expect(verifiedFeelingsProvenance(scope(), { ...input, product_id: "prod_other" })).rejects.toBeDefined()
  expect((await verifiedFeelingsProvenance(scope(), { ...input, terms: ["happy", "creative"] })).effects_source).toBe("staff")
  await expect(verifiedFeelingsProvenance(scope(), { ...input, facts: { ...facts, strain_type: "sativa" } })).rejects.toBeDefined()
  await expect(verifiedFeelingsProvenance(scope(), { ...input, suggestion_id: undefined })).rejects.toBeDefined()
})

it("saves a lineage-grounded suggestion when staff explicitly clears strain type", async () => {
  const container = scope([], "Example A x Example B")
  const updateProfiles = jest.fn(async (data) => data)
  container.register("strain", { resolve: () => ({ updateStrainProfiles: updateProfiles }) } as never)
  rows.push({ id: "lgen_lineage", kind: "feelings", status: "succeeded", product_id: "prod_test", batch_id: null, model: "test-model", created_at: "2026-10-15T00:00:00Z", compliance: { inputs: { ...facts, strain_type: null, lineage: "Example A x Example B" } }, output: { terms: ["happy", "relaxed"] } })
  await updateLabDataWorkflow(container).run({ input: { product_id: "prod_test", actor_id: "usr_test", values: { strain_type: null, effects: ["happy", "relaxed"], effects_source: "ai_suggested", effects_generation_id: "lgen_lineage" } } })
  expect(updateProfiles.mock.calls[0][0][0]).toMatchObject({ strain_type: null, effects_source: "ai_suggested", effects: ["happy", "relaxed"] })
})

it.each<[string, (product: any) => void]>([
  ["strain type", (product: any) => { product.strain_profile.strain_type = "sativa" }],
  ["title", (product: any) => { product.title = "Changed example" }],
  ["brand", (product: any) => { product.strain_profile.brands = ["Example brand"] }],
  ["category", (product: any) => { product.categories = [{ id: "pcat_test", name: "Flower" }] }],
  ["lineage", (product: any) => { product.strain_profile.lineage = "Example A x Example B" }],
  ["subcategory", (product: any) => { product.strain_profile.subcategory = "Flower" }],
])("rejects a suggestion when %s changes between validation and the locked write", async (_field, changeProduct) => {
  const container = scope()
  const product = { id: "prod_test", title: "Example", handle: "example", categories: [], strain_profile: { id: "strp_test", strain_type: "hybrid", lineage: null, effects: [] } }
  const updateProfiles = jest.fn(async (data) => data)
  // The warehouse lookup (stock_location) is a graph read too; only product reads count here.
  const graph = jest.fn(async (args: { entity: string }) =>
    args.entity === "stock_location" ? { data: [{ id: "sloc_test", name: "Rapidfire Warehouse" }] } : { data: [structuredClone(product)] })
  const productReads = () => graph.mock.calls.filter(([args]) => args.entity === "product").length
  container.register("strain", { resolve: () => ({ updateStrainProfiles: updateProfiles }) } as never)
  container.register(ContainerRegistrationKeys.QUERY, { resolve: () => ({ graph }) } as never)
  const execute = jest.fn(async (keys: string[], fn: () => Promise<unknown>) => {
    if (typeof keys === "string") return fn()
    expect(keys).toEqual(["lab-data:grounding"])
    expect(productReads()).toBe(1)
    // A second writer commits after validation but before this request gets the lock.
    changeProduct(product)
    return fn()
  })
  container.register(Modules.LOCKING, { resolve: () => ({ execute }) } as never)
  rows.push({ id: "lgen_suggestion", kind: "feelings", status: "succeeded", product_id: "prod_test", batch_id: null, model: "test-model", created_at: "2026-10-15T00:00:00Z", compliance: { inputs: facts }, output: { terms: ["happy", "relaxed"] } })
  await expect(updateLabDataWorkflow(container).run({ input: { product_id: "prod_test", actor_id: "usr_test", values: { effects: ["happy", "relaxed"], effects_source: "ai_suggested", effects_generation_id: "lgen_suggestion" } } })).rejects.toMatchObject({ message: expect.stringContaining("This suggestion no longer matches the product") })
  expect(execute).toHaveBeenCalledTimes(2)
  expect(productReads()).toBe(2)
  expect(updateProfiles).not.toHaveBeenCalled()
})


it("queues a listing fact write started after the locked read until feelings persistence finishes", async () => {
  const container = scope()
  const profile = { id: "strp_test", strain_type: "hybrid", effects: [] as string[] }
  const events: string[] = []
  let releaseRead!: () => void
  let observedRead!: () => void
  const paused = new Promise<void>((resolve) => { releaseRead = resolve })
  const read = new Promise<void>((resolve) => { observedRead = resolve })
  const tails = new Map<string, Promise<void>>()
  let locked = false
  container.register(Modules.LOCKING, { resolve: () => ({ execute: async (_keys: unknown, fn: () => Promise<unknown>) => {
    const key = JSON.stringify(_keys)
    const prior = tails.get(key) ?? Promise.resolve()
    let release!: () => void
    tails.set(key, new Promise<void>((resolve) => { release = resolve }))
    await prior
    const isGrounding = Array.isArray(_keys)
    if (isGrounding) locked = true
    try {
      return await fn()
    } finally {
      if (isGrounding) locked = false
      release()
    }
  } }) } as never)
  container.register(ContainerRegistrationKeys.QUERY, { resolve: () => ({ graph: async () => {
    const product = { id: "prod_test", title: "Example", handle: "example", categories: [], strain_profile: structuredClone(profile) }
    if (locked) {
      observedRead()
      await paused
    }
    return { data: [product] }
  } }) } as never)
  const service = {
    listStrainProfiles: async () => [structuredClone(profile)],
    updateStrainProfiles: async (input: any) => {
      const patch = Array.isArray(input) ? input[0] : input
      events.push(patch.strain_type ? "listing" : patch.effects_source === "staff" ? "invalidate" : "feelings")
      Object.assign(profile, patch)
      return input
    },
  }
  container.register("strain", { resolve: () => service } as never)
  container.register(Modules.PRODUCT, { resolve: () => ({}) } as never)
  container.register(ContainerRegistrationKeys.LINK, { resolve: () => ({}) } as never)
  installFeelingsWriteGuards(container)
  rows.push({ id: "lgen_suggestion", kind: "feelings", status: "succeeded", product_id: "prod_test", batch_id: null, model: "test-model", created_at: "2026-10-15T00:00:00Z", compliance: { inputs: facts }, output: { terms: ["happy", "relaxed"] } })
  const save = updateLabDataWorkflow(container).run({ input: { product_id: "prod_test", actor_id: "usr_test", values: { effects: ["happy", "relaxed"], effects_source: "ai_suggested", effects_generation_id: "lgen_suggestion" } } })
  await read
  const listing = createWorkflow("test-interleaved-listing-facts", (input: any) => new WorkflowResponse(updateListingStrainProfileStep(input)))
  const edit = listing(container).run({ input: { product_id: "prod_test", profile_id: "strp_test", strain: { strain_type: "sativa" } } })
  // Flush the workflow's promise continuations without timing-dependent sleeps.
  await new Promise<void>((resolve) => setImmediate(resolve))
  const duringRead = [...events]
  releaseRead()
  await Promise.all([save, edit])
  expect(duringRead).toEqual([])
  expect(events).toEqual(["feelings", "invalidate", "listing"])
  expect(profile).toMatchObject({ strain_type: "sativa", effects: [], effects_source: "staff", effects_model: null, effects_suggested_at: null })
})
