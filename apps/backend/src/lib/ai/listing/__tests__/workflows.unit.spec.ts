import sharp from "sharp"
import Anthropic from "@anthropic-ai/sdk"
import { createMedusaContainer, ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { setAnthropicForTesting } from "../../client"
import { startListingGeneration, type GenerateListingInput } from "../../../../workflows/listing/generate-listing"
import { prepareDraftProduct, type CreateDraftRequest } from "../../../../workflows/listing/create-draft-product"
import { loadGeneration } from "../../../../workflows/listing/shared"
import { cartExtraction, goodCopy } from "./fixtures"

// Runs the real workflows against an in-memory container: fake listing log,
// fake File module (real generated JPEGs), fake query, and a fake Anthropic
// client. No database, no network.

const originalEnv = { ...process.env }
type Row = Record<string, any>

function fakeListing(initial: Row[] = []) {
  const rows: Row[] = initial.map((r, i) => ({ id: `lgen_old_${i}`, ...r }))
  let next = 1
  const matches = (row: Row, filters: Row) =>
    Object.entries(filters).every(([key, cond]) =>
      cond && typeof cond === "object" && "$gte" in cond ? new Date(row[key]).getTime() >= new Date(cond.$gte).getTime() : row[key] === cond
    )
  return {
    rows,
    listListingGenerations: jest.fn(async (filters: Row = {}) => rows.filter((r) => matches(r, filters)).map((r) => ({ ...r }))),
    createListingGenerations: jest.fn(async (data: Row) => {
      const row = { id: `lgen_${next++}`, created_at: new Date(), cost_usd: 0, compliance: null, write_output: null, ...data }
      rows.push(row)
      return { ...row }
    }),
    updateListingGenerations: jest.fn(async (data: Row) => {
      const row = rows.find((r) => r.id === data.id)!
      Object.assign(row, data)
      return { ...row }
    }),
  }
}

const catalog = {
  product_category: [
    {
      id: "pcat_vapes",
      handle: "vapes",
      name: "Vapes",
      parent_category_id: null,
      metadata: {
        brands: [{ slug: "samplebrand", name: "SampleBrand" }],
        subcategories: [{ slug: "cartridge", name: "Cartridge" }],
        tiers: [{ slug: "cured-resin", name: "Cured Resin" }],
      },
    },
  ],
  product: [
    { id: "prod_old", title: "Sun Berry", handle: "samplebrand-1g-cartridge-sun-berry", status: "published", thumbnail: null, categories: [], strain_profile: { brands: ["samplebrand"] } },
  ],
  store: [{ id: "store_1", default_sales_channel_id: "sc_1", supported_currencies: [{ currency_code: "usd" }] }],
  region: [{ id: "reg_1" }],
  shipping_profile: [{ id: "sp_1" }],
}

// One encode for the whole file: the bytes are identical every time, and re-encoding
// a 6-megapixel JPEG in every test only made the suite slow on a loaded machine.
let sourceJpeg: Promise<Buffer> | null = null
const photoBytes = () =>
  (sourceJpeg ??= sharp({ create: { width: 3000, height: 2000, channels: 3, background: "#336699" } }).jpeg().toBuffer())

async function scope(listing: ReturnType<typeof fakeListing>, products = catalog.product) {
  const jpeg = await photoBytes()
  const files: Record<string, Buffer> = { photo_1: jpeg, photo_2: jpeg }
  const s = createMedusaContainer()
  s.register("listingAssistant", { resolve: () => listing } as never)
  s.register(ContainerRegistrationKeys.QUERY, {
    resolve: () => ({
      graph: jest.fn(async ({ entity }: { entity: keyof typeof catalog }) => ({
        data: entity === "product" ? products : catalog[entity] ?? [],
      })),
    }),
  } as never)
  s.register(Modules.FILE, {
    resolve: () => ({
      retrieveFile: jest.fn(async (id: string) => {
        if (!files[id]) throw new Error("not found")
        return { id, url: `http://localhost:9100/static/${id}.webp` }
      }),
      getAsBuffer: jest.fn(async (id: string) => files[id]),
    }),
  } as never)
  return s
}

// Every generation a test starts. A test that times out keeps running after Jest
// moves on, possibly while its reservation step is still running. The start promise
// itself is recorded BEFORE it is awaited, so settleInFlight (afterEach) waits for the
// reservation and then for the background run it starts, whether or not the test got
// as far as the start resolving. A start that rejects is settled and ignored. Only the
// starts made through begin() are covered: never call startListingGeneration directly.
const inFlight = new Set<Promise<unknown>>()
function begin(s: Awaited<ReturnType<typeof scope>>, data: GenerateListingInput) {
  const starting = startListingGeneration(s, data)
  inFlight.add(starting.then((started) => started.done, () => undefined))
  return starting
}
async function settleInFlight() {
  while (inFlight.size) {
    const pending = [...inFlight]
    inFlight.clear()
    await Promise.allSettled(pending)
  }
}

// Reserve in the "request", then wait for the background run to finish.
async function generateNow(s: Awaited<ReturnType<typeof scope>>, data: GenerateListingInput) {
  const started = await begin(s, data)
  await started.done
  const row = await loadGeneration(s, started.id)
  return { started, result: { generation_id: started.id, ok: row.status === "succeeded", code: row.error_code } }
}

function apiMessage(body: unknown, requestId: string, usage = { input_tokens: 6000, output_tokens: 2000 }) {
  return {
    id: "msg",
    type: "message",
    role: "assistant",
    model: "claude-opus-5-5",
    content: [{ type: "text", text: JSON.stringify(body) }],
    stop_reason: "end_turn",
    stop_details: null,
    usage: { ...usage, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, iterations: null },
    _request_id: requestId,
  }
}

function fakeClaude(replies: unknown[]) {
  const create = jest.fn(async () => replies.shift())
  setAnthropicForTesting({ beta: { messages: { create } } } as never)
  return create
}

const input = (over: Record<string, unknown> = {}) => ({
  photos: [
    { file_id: "photo_1", file_name: "moon-melon-front.jpg" },
    { file_id: "photo_2", file_name: "moon-melon-back.jpg" },
  ],
  actor_id: "user_a",
  ...over,
})

beforeEach(() => {
  process.env = { ...originalEnv, ANTHROPIC_API_KEY: "test-key", AI_FEATURES: "", AI_LISTING_MONTHLY_BUDGET_USD: "50" }
  delete process.env.AI_MODEL_LISTING
})
afterEach(async () => {
  await settleInFlight()
  setAnthropicForTesting(null)
  process.env = { ...originalEnv }
})

describe("generate-listing workflow", () => {
  it("is off without an API key and says how to enable it", async () => {
    delete process.env.ANTHROPIC_API_KEY
    const listing = fakeListing()
    await expect(generateNow(await scope(listing), input())).rejects.toMatchObject({ message: expect.stringMatching(/Set ANTHROPIC_API_KEY/) })
    expect(listing.rows).toHaveLength(0)
  })

  it("reads the photos, writes the copy from facts only, and logs who, hashes, model, request ids, tokens, cost and raw output", async () => {
    const listing = fakeListing()
    const create = fakeClaude([apiMessage(cartExtraction(), "req_extract"), apiMessage(goodCopy(), "req_write", { input_tokens: 2500, output_tokens: 800 })])
    const { result } = await generateNow(await scope(listing), input())
    expect(result.ok).toBe(true)
    expect(create).toHaveBeenCalledTimes(2)
    // Call 1: photos, resized to 1568 px JPEG.
    const extractParams = (create.mock.calls[0] as unknown[])[0] as Record<string, any>
    const imageBlocks = extractParams.messages[0].content.filter((b: { type: string }) => b.type === "image")
    expect(imageBlocks).toHaveLength(2)
    const sent = await sharp(Buffer.from(imageBlocks[0].source.data, "base64")).metadata()
    expect([sent.width, sent.height]).toEqual([1568, 1045])
    // Call 2: text only, no potency.
    const writeParams = (create.mock.calls[1] as unknown[])[0] as Record<string, any>
    expect(writeParams.messages[0].content.every((b: { type: string }) => b.type === "text")).toBe(true)
    expect(JSON.stringify(writeParams)).not.toMatch(/86\.4|SB-0001/)

    const row = listing.rows[0]
    expect(row).toMatchObject({
      kind: "draft",
      status: "succeeded",
      created_by: "user_a",
      model: "claude-opus-5-5",
      request_id: "req_extract",
      write_request_id: "req_write",
      input_tokens: 8500,
      output_tokens: 2800,
      reserved_usd: 0,
      image_count: 2,
    })
    expect(row.cost_usd).toBeCloseTo((8500 * 4 + 2800 * 20) / 1_000_000, 6)
    expect(row.output.brand.value).toBe("SAMPLEBRAND")
    expect(row.images[0].sha256_sent).toMatch(/^[a-f0-9]{64}$/)
    expect(row.images[0].sha256_stored).toMatch(/^[a-f0-9]{64}$/)
    expect(row.compliance.writer_facts.title).toBe("Moon Melon")
  })

  it("refuses over the monthly budget without calling the API", async () => {
    const listing = fakeListing([{ status: "succeeded", cost_usd: 49.9, reserved_usd: 0, created_by: "user_b", created_at: new Date() }])
    const create = fakeClaude([])
    await expect(generateNow(await scope(listing), input())).rejects.toMatchObject({ message: expect.stringMatching(/monthly budget/) })
    expect(create).not.toHaveBeenCalled()
  })

  it("refuses an admin over the hourly rate limit", async () => {
    const recent = Array.from({ length: 60 }, () => ({ status: "succeeded", cost_usd: 0, reserved_usd: 0, created_by: "user_a", created_at: new Date() }))
    const listing = fakeListing(recent)
    const create = fakeClaude([])
    await expect(generateNow(await scope(listing), input())).rejects.toMatchObject({ message: expect.stringMatching(/last hour/) })
    expect(create).not.toHaveBeenCalled()
  })

  it("a retry with the same idempotency key returns the same generation and never pays twice", async () => {
    const listing = fakeListing()
    const create = fakeClaude([apiMessage(cartExtraction(), "req_extract"), apiMessage(goodCopy(), "req_write")])
    const s = await scope(listing)
    const data = input({ idempotency_key: "listing_key_1234" })
    const first = await begin(s, data)
    const second = await begin(s, data)
    await Promise.all([first.done, second.done])
    expect(second).toMatchObject({ id: first.id, created: false })
    expect(listing.rows).toHaveLength(1)
    expect(create).toHaveBeenCalledTimes(2) // extraction + writer, once
    // The same key with other photos is a client bug, not a new run.
    await expect(begin(s, { ...data, photos: [data.photos[0]] })).rejects.toMatchObject({ message: expect.stringMatching(/already used/) })
  })

  it("keeps the reserved cost of a timed-out extraction (it may have been billed)", async () => {
    const listing = fakeListing()
    const create = jest.fn(async () => {
      throw new Anthropic.APIConnectionTimeoutError()
    })
    setAnthropicForTesting({ beta: { messages: { create } } } as never)
    const { result } = await generateNow(await scope(listing), input())
    expect(result).toMatchObject({ ok: false, code: "timeout" })
    expect(listing.rows[0]).toMatchObject({ status: "failed", reserved_usd: 0 })
    expect(listing.rows[0].cost_usd).toBeGreaterThan(0)
    const options = (create.mock.calls[0] as unknown[])[1] as { timeout: number; maxRetries: number }
    expect(options).toMatchObject({ timeout: 5 * 60 * 1000, maxRetries: 1 })
  })

  it("logs a refusal as failed, with its cost, and releases the reservation", async () => {
    const listing = fakeListing()
    fakeClaude([{ ...apiMessage({}, "req_x"), stop_reason: "refusal", stop_details: { category: "cyber" }, content: [] }])
    const { result } = await generateNow(await scope(listing), input())
    expect(result).toMatchObject({ ok: false, code: "refusal" })
    expect(listing.rows[0]).toMatchObject({ status: "failed", error_code: "refusal", reserved_usd: 0, refusal_category: "cyber" })
    expect(listing.rows[0].cost_usd).toBeGreaterThan(0)
  })

  it("afterEach waits for a start whose reservation has not finished yet", async () => {
    const listing = fakeListing()
    fakeClaude([apiMessage(cartExtraction(), "req_extract"), apiMessage(goodCopy(), "req_write")])
    const s = await scope(listing)
    // Hold the reservation: its first read of the log waits until released.
    let release!: () => void
    const held = new Promise<void>((resolve) => (release = resolve))
    const list = listing.listListingGenerations.getMockImplementation()!
    listing.listListingGenerations.mockImplementationOnce(async (...args) => {
      await held
      return list(...args)
    })
    void begin(s, input()) // never awaited, like a test cut off by its timeout
    let settled = false
    const settling = settleInFlight().then(() => (settled = true))
    for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r))
    expect(listing.listListingGenerations).toHaveBeenCalled()
    expect(settled).toBe(false)
    release()
    await settling
    expect(listing.rows).toHaveLength(1)
    expect(listing.rows[0].status).toBe("succeeded")
  })
})

describe("create as draft", () => {
  // These tests are about saving a draft, not about generating one (the describe
  // above covers that). The real generation (two photo resizes, both calls) runs
  // ONCE here instead of once per test: per test it was about 0.5 s quiet and
  // passed Jest's 5 s default on a loaded machine. prepareDraftProduct only reads
  // the generation row, so every test gets its own copy and a fresh container.
  let shared: { listing: ReturnType<typeof fakeListing>; row: Awaited<ReturnType<typeof loadGeneration>> }
  // One real generation is bounded work (two image resizes and two faked calls); the
  // hook's limit covers it on a loaded machine without widening any test's limit.
  beforeAll(async () => {
    const saved = { ...process.env }
    process.env = { ...originalEnv, ANTHROPIC_API_KEY: "test-key", AI_FEATURES: "", AI_LISTING_MONTHLY_BUDGET_USD: "50" }
    delete process.env.AI_MODEL_LISTING
    try {
      const listing = fakeListing()
      fakeClaude([apiMessage(cartExtraction(), "req_extract"), apiMessage(goodCopy(), "req_write")])
      const s = await scope(listing)
      const { result } = await generateNow(s, input())
      expect(result.ok).toBe(true)
      shared = { listing, row: await loadGeneration(s, result.generation_id) }
    } finally {
      setAnthropicForTesting(null)
      process.env = saved
    }
  }, 60_000)

  async function generated(products = catalog.product) {
    const s = await scope(shared.listing, products)
    return { s, listing: shared.listing, row: structuredClone(shared.row) }
  }

  const request = (over: Partial<CreateDraftRequest> = {}): CreateDraftRequest => ({
    generation_id: "",
    actor_id: "user_a",
    title: "Moon Melon",
    handle: "samplebrand-1g-cartridge-moon-melon",
    description: "Moon Melon is a vape cartridge from SampleBrand, listed as a hybrid. Each cartridge holds 1 g.",
    subtitle: "Hybrid vape cartridge · 1 g",
    category_id: "pcat_vapes",
    brand_slug: "samplebrand",
    strain_type: "hybrid",
    subcategory: "cartridge",
    tier: "cured-resin",
    sizes: { unit: "unit", inventory_mode: "shared", denominations: [1, 3, 5], net_weight: 1, net_weight_unit: "g", pack_size: null },
    images: [{ file_id: "photo_1", alt_text: "Front of the Moon Melon cartridge box by SampleBrand" }],
    acknowledge_flags: false,
    acknowledge_duplicates: false,
    ...over,
  })

  it("prepares an unpublished draft with no prices and nothing in stock", async () => {
    const { s, row } = await generated()
    const prepared = await prepareDraftProduct(s, { ...request(), generation_id: row.id }, row)
    expect(prepared.product.status).toBe("draft")
    expect(prepared.product.variants.map((v) => v.prices)).toEqual([[], [], []])
    expect(prepared.product.sales_channels).toEqual([{ id: "sc_1" }])
    expect(prepared.product.shipping_profile_id).toBe("sp_1")
    expect(prepared.stock.items).toEqual([{ sku: "samplebrand-1g-cartridge-moon-melon-pool", title: "Moon Melon (shared stock)", stocked_quantity: 0 }])
    expect(prepared.product.images[0]).toMatchObject({ url: "http://localhost:9100/static/photo_1.webp", metadata: { alt: "Front of the Moon Melon cartridge box by SampleBrand" } })
  })

  it.each([
    ["g", [1, 3.5, 7], [2, 7, 14]],
    ["oz", [0.125, 0.25, 1], [7, 14, 56]],
  ] as const)("prepares exact %s weight pools through draft creation", async (unit, denominations, required) => {
    const { s, row } = await generated()
    const prepared = await prepareDraftProduct(s, { ...request({ sizes: { unit, inventory_mode: "shared", denominations: [...denominations], net_weight: null, net_weight_unit: null, pack_size: null } }), generation_id: row.id }, row)
    expect(prepared.stock.links.map((link) => link.required_quantity)).toEqual([...required])
    expect(prepared.stock.items[0]).toMatchObject({ stock_unit: "half_gram", stocked_quantity: 0 })
  })

  it("refuses sizes that cannot consume exact half-grams", async () => {
    const { s, row } = await generated()
    await expect(prepareDraftProduct(s, { ...request({ sizes: { unit: "g", inventory_mode: "shared", denominations: [0.3, 1], net_weight: null, net_weight_unit: null, pack_size: null } }), generation_id: row.id }, row)).rejects.toMatchObject({ type: "invalid_data", message: expect.stringMatching(/half-gram/) })
  })

  it("refuses staff copy that breaks a block rule, whatever the acknowledgement", async () => {
    const { s, row } = await generated()
    await expect(
      prepareDraftProduct(s, { ...request({ description: "Moon Melon is a potent, relaxing cartridge.", acknowledge_flags: true }), generation_id: row.id }, row)
    ).rejects.toMatchObject({ violations: expect.arrayContaining([expect.objectContaining({ rule: "potency_claim" })]) })
  })

  it("needs an acknowledgement for flagged wording", async () => {
    const { s, row } = await generated()
    const text = "Moon Melon is an indoor vape cartridge from SampleBrand."
    await expect(prepareDraftProduct(s, { ...request({ description: text }), generation_id: row.id }, row)).rejects.toThrow(/confirm/)
    await expect(prepareDraftProduct(s, { ...request({ description: text, acknowledge_flags: true }), generation_id: row.id }, row)).resolves.toBeTruthy()
  })

  it("stops on a possible duplicate until staff confirm, and refuses a taken handle outright", async () => {
    const existing = [
      ...catalog.product,
      { id: "prod_dup", title: "Moon Melon", handle: "samplebrand-moon-melon", status: "published", thumbnail: null, categories: [], strain_profile: { brands: ["samplebrand"] } },
    ]
    const { s, row } = await generated(existing)
    await expect(prepareDraftProduct(s, { ...request(), generation_id: row.id }, row)).rejects.toMatchObject({
      duplicates: [expect.objectContaining({ product_id: "prod_dup" })],
    })
    await expect(prepareDraftProduct(s, { ...request({ acknowledge_duplicates: true }), generation_id: row.id }, row)).resolves.toBeTruthy()
    await expect(
      prepareDraftProduct(s, { ...request({ handle: "samplebrand-moon-melon", acknowledge_duplicates: true }), generation_id: row.id }, row)
    ).rejects.toThrow(/already used/)
  })

  it("refuses the reviewer's title: the title is checked with every rule, not masked", async () => {
    const { s, row } = await generated()
    const bad = "Sleepy Relief Calming Gummies 100mg THC Best"
    const error = await prepareDraftProduct(s, { ...request({ title: bad, acknowledge_flags: true }), generation_id: row.id }, row).catch((e) => e)
    expect(error.violations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ field: "title", rule: "health_claim", severity: "block" }),
        expect.objectContaining({ field: "title", rule: "potency_claim", severity: "block" }),
        expect.objectContaining({ field: "title", rule: "superlative", severity: "block" }),
      ])
    )
  })

  it('"<title> is a gummy from Acme." does not get past the gate, whatever the title field says', async () => {
    const { s, row } = await generated()
    const bad = "Sleepy Relief Calming Gummies 100mg THC Best"
    const error = await prepareDraftProduct(
      s,
      { ...request({ description: `${bad} is a gummy from Acme.`, acknowledge_flags: true }), generation_id: row.id },
      row
    ).catch((e) => e)
    expect(error.violations.filter((v: { field: string; severity: string }) => v.field === "description" && v.severity === "block").length).toBeGreaterThan(0)
  })

  it("allows a branded strain name once as the title, after staff confirm the flag", async () => {
    const { s, row } = await generated()
    const over = {
      title: "Purple Nerds",
      handle: "samplebrand-1g-cartridge-purple-nerds",
      description: "Purple Nerds is a vape cartridge from SampleBrand, listed as a hybrid. Each cartridge holds 1 g.",
      images: [],
    }
    await expect(prepareDraftProduct(s, { ...request(over), generation_id: row.id }, row)).rejects.toMatchObject({
      violations: [expect.objectContaining({ field: "title", rule: "other_brand", severity: "flag" })],
    })
    await expect(prepareDraftProduct(s, { ...request({ ...over, acknowledge_flags: true }), generation_id: row.id }, row)).resolves.toBeTruthy()
    // Stated twice is not "once": the second mention is caught.
    const twice = "Purple Nerds is a vape cartridge from SampleBrand. Purple Nerds holds 1 g."
    await expect(
      prepareDraftProduct(s, { ...request({ ...over, description: twice, acknowledge_flags: true }), generation_id: row.id }, row)
    ).rejects.toThrow(/compliance rules/)
  })

  it("refuses a photo that is not one of the draft's photos, and a second save", async () => {
    const { s, row } = await generated()
    await expect(
      prepareDraftProduct(s, { ...request({ images: [{ file_id: "someone_elses_file", alt_text: null }] }), generation_id: row.id }, row)
    ).rejects.toThrow(/not one of this draft's photos/)
    await expect(prepareDraftProduct(s, { ...request(), generation_id: row.id }, { ...row, status: "applied" })).rejects.toThrow(/already saved/)
  })
})
