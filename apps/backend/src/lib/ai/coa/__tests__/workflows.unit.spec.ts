import { createMedusaContainer, ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { setAnthropicForTesting } from "../../client"
import { coaApplyWorkflow } from "../../../../workflows/lab-data/coa-apply"
import sharp from "sharp"
import Anthropic from "@anthropic-ai/sdk"
import { startCoaExtraction, type CoaExtractInput } from "../../../../workflows/lab-data/coa-extract"
import { GET as previewRoute } from "../../../../api/admin/lab-data/coa/extractions/[id]/route"
import { flowerOutput } from "./fixtures"

// Runs the real workflows against an in-memory container: fake strain module
// (profiles + extraction log), fake query/link, fake File module, fake
// locking, and a fake Anthropic client. No database, no network.

const PDF = Buffer.from("%PDF-1.7\n<< /Type /Page >>\nSAMPLE COA - made-up lab\n%%EOF")
const originalEnv = { ...process.env }

type Row = Record<string, any>

function fakeStrain(initialRows: Row[] = []) {
  const extractions: Row[] = initialRows.map((r, i) => ({ id: `coaext_old_${i}`, ...r }))
  const profiles: Row[] = [
    { id: "sp_1", thc_percentage: 0, batch_id: "SAMPLE-B-0001", potency_unit: null, terpenes: [], effects: [] },
  ]
  let next = 1
  const matches = (row: Row, filters: Row) =>
    Object.entries(filters).every(([key, cond]) => {
      if (cond && typeof cond === "object" && "$gte" in cond) {
        return new Date(row[key]).getTime() >= new Date(cond.$gte).getTime()
      }
      return row[key] === cond
    })
  const service = {
    extractions,
    profiles,
    listCoaExtractions: jest.fn(async (filters: Row = {}) => extractions.filter((r) => matches(r, filters)).map((r) => ({ ...r }))),
    listAndCountCoaExtractions: jest.fn(async () => [extractions.map((r) => ({ ...r })), extractions.length]),
    createCoaExtractions: jest.fn(async (data: Row) => {
      const row = { id: `coaext_${next++}`, created_at: new Date(), cost_usd: 0, applied_changes: null, applied_at: null, applied_by: null, applied_product_id: null, ...data }
      extractions.push(row)
      return { ...row }
    }),
    updateCoaExtractions: jest.fn(async (data: Row) => {
      const row = extractions.find((r) => r.id === data.id)!
      Object.assign(row, data)
      return { ...row }
    }),
    updateStrainProfiles: jest.fn(async (rows: Row[]) => {
      for (const data of rows) {
        Object.assign(profiles.find((p) => p.id === data.id)!, data)
      }
      return rows
    }),
    createStrainProfiles: jest.fn(async () => {
      throw new Error("not expected in these tests")
    }),
    deleteStrainProfiles: jest.fn(async () => undefined),
  }
  return service
}

function scopeWith(strain: ReturnType<typeof fakeStrain>, files: Record<string, Buffer> = { file_1: PDF }) {
  const scope = createMedusaContainer()
  const products = [
    { id: "prod_1", handle: "gelato-41", title: "Gelato 41 - 3.5g", metadata: {}, categories: [{ id: "cat_1", name: "Flower", handle: "flower" }], variants: [{ sku: "G41-35" }] },
  ]
  const query = {
    graph: jest.fn(async ({ entity, filters }: { entity: string; filters: { id?: string[] } }) => ({
      data: entity === "product_image" ? [] : products
        .filter((p) => !filters.id || filters.id.includes(p.id))
        .map((p) => ({ ...p, strain_profile: strain.profiles[0] })),
    })),
  }
  let stored = 0
  const fileModule = {
    files,
    retrieveFile: jest.fn(async (id: string) => {
      if (!files[id]) throw new Error("not found")
      return { id, url: `http://localhost:9100/static/${id}.pdf` }
    }),
    getAsBuffer: jest.fn(async (id: string) => files[id]),
    createFiles: jest.fn(async (data: { filename: string; content: string }) => {
      const id = `${++stored}-${data.filename}`
      files[id] = Buffer.from(data.content, "base64")
      return { id, url: `http://localhost:9100/static/${id}` }
    }),
    deleteFiles: jest.fn(async (ids: string[] | string) => {
      for (const id of Array.isArray(ids) ? ids : [ids]) delete files[id]
    }),
  }
  scope.register("strain", { resolve: () => strain } as never)
  scope.register(ContainerRegistrationKeys.QUERY, { resolve: () => query } as never)
  scope.register(ContainerRegistrationKeys.LINK, { resolve: () => ({ create: jest.fn(), dismiss: jest.fn() }) } as never)
  scope.register(Modules.FILE, { resolve: () => fileModule } as never)
  scope.register(Modules.USER, { resolve: () => ({ listUsers: async () => [{ id: "user_a", email: "staff@example.test" }] }) } as never)
  scope.register(Modules.LOCKING, { resolve: () => ({ execute: (_k: string, job: () => Promise<unknown>) => job() }) } as never)
  return { scope, query, fileModule }
}

function fakeAnthropic(output = flowerOutput()) {
  const create = jest.fn(async () => ({
    id: "msg_1",
    type: "message",
    role: "assistant",
    model: "claude-opus-5-5",
    content: [{ type: "text", text: JSON.stringify(output) }],
    stop_reason: "end_turn",
    stop_details: null,
    usage: { input_tokens: 9000, output_tokens: 6000, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, iterations: null },
    _request_id: "req_1",
  }))
  setAnthropicForTesting({ beta: { messages: { create } } } as never)
  return create
}

// Reserve in the "request", then wait for the background read to finish.
async function extractNow(scope: ReturnType<typeof scopeWith>["scope"], input: CoaExtractInput) {
  const started = await startCoaExtraction(scope, input)
  await started.done
  const row = (await (scope.resolve("strain") as unknown as ReturnType<typeof fakeStrain>).listCoaExtractions({ id: started.extraction_id }))[0]
  return {
    started,
    result: { extraction_id: started.extraction_id, ok: row.status === "succeeded", code: row.error_code ?? null },
  }
}

async function failure(promise: Promise<unknown>) {
  try {
    await promise
  } catch (error) {
    return error as { message: string; type?: string }
  }
  throw new Error("expected the workflow to fail")
}

beforeEach(() => {
  process.env = { ...originalEnv, ANTHROPIC_API_KEY: "test-key-not-real", AI_MONTHLY_BUDGET_USD: "50" }
  delete process.env.AI_FEATURES
  delete process.env.AI_MODEL_COA
})
afterEach(() => setAnthropicForTesting(null))
afterAll(() => {
  process.env = originalEnv
})

describe("coa-extract workflow", () => {
  it("reads the file, logs usage and cost, and writes no product data (preview only)", async () => {
    const strain = fakeStrain()
    const { scope } = scopeWith(strain)
    const create = fakeAnthropic()
    const { result } = await extractNow(scope, { file_id: "file_1", file_name: "sample-coa.pdf", product_id: "prod_1", actor_id: "user_a" })
    expect(result).toMatchObject({ ok: true })
    expect(create).toHaveBeenCalledTimes(1)
    const row = strain.extractions[0]
    expect(row).toMatchObject({
      status: "succeeded",
      created_by: "user_a",
      model: "claude-opus-5-5",
      input_tokens: 9000,
      output_tokens: 6000,
      reserved_usd: 0,
      request_id: "req_1",
      file_name: "sample-coa.pdf",
      media_type: "application/pdf",
    })
    expect(row.cost_usd).toBeCloseTo(0.156, 6)
    expect(row.output.batch_id.value).toBe("SAMPLE-B-0001")
    expect(row.file_sha256).toMatch(/^[a-f0-9]{64}$/)
    // Preview never writes: no strain profile was touched.
    expect(strain.updateStrainProfiles).not.toHaveBeenCalled()
    expect(strain.createStrainProfiles).not.toHaveBeenCalled()
  })

  it("the preview route builds a review without writing anything", async () => {
    const strain = fakeStrain()
    const { scope } = scopeWith(strain)
    fakeAnthropic()
    const { result } = await extractNow(scope, { file_id: "file_1", actor_id: "user_a" })
    strain.updateCoaExtractions.mockClear()
    let payload: any
    await previewRoute(
      { scope, params: { id: result.extraction_id }, query: { product_id: "prod_1" } } as never,
      { json: (value: unknown) => (payload = value) } as never
    )
    expect(payload.preview.fields.find((f: any) => f.field === "thc_percentage")).toMatchObject({ current: 0, proposed: 24.62, selected: true })
    // The http:// local file URL is not used as a COA link.
    expect(payload.preview.warnings.map((w: any) => w.code)).toContain("coa_url_not_public")
    expect(strain.updateStrainProfiles).not.toHaveBeenCalled()
    expect(strain.createStrainProfiles).not.toHaveBeenCalled()
    expect(strain.updateCoaExtractions).not.toHaveBeenCalled()
    expect(strain.createCoaExtractions).toHaveBeenCalledTimes(1)
  })

  it("stops at the monthly budget cap before calling the API", async () => {
    const strain = fakeStrain([{ status: "succeeded", cost_usd: 49.9, reserved_usd: 0, created_by: "user_b", created_at: new Date() }])
    const { scope } = scopeWith(strain)
    const create = fakeAnthropic()
    const error = await failure(extractNow(scope, { file_id: "file_1", actor_id: "user_a" }))
    expect(error.message).toMatch(/monthly AI budget/)
    expect(create).not.toHaveBeenCalled()
    expect(strain.extractions).toHaveLength(1)
  })

  it("is off without a key, and calls nothing", async () => {
    delete process.env.ANTHROPIC_API_KEY
    const strain = fakeStrain()
    const { scope, fileModule } = scopeWith(strain)
    const create = fakeAnthropic()
    const error = await failure(extractNow(scope, { file_id: "file_1", actor_id: "user_a" }))
    expect(error.message).toMatch(/Set ANTHROPIC_API_KEY to enable/)
    expect(create).not.toHaveBeenCalled()
    expect(fileModule.getAsBuffer).not.toHaveBeenCalled()
  })

  it("is off with AI_FEATURES=off even when a key is set", async () => {
    process.env.AI_FEATURES = "off"
    const strain = fakeStrain()
    const { scope } = scopeWith(strain)
    const create = fakeAnthropic()
    await failure(extractNow(scope, { file_id: "file_1", actor_id: "user_a" }))
    expect(create).not.toHaveBeenCalled()
  })

  it("refuses a file that is not a PDF or image", async () => {
    const strain = fakeStrain()
    const { scope } = scopeWith(strain, { file_1: Buffer.from("name,thc\nx,1") })
    const create = fakeAnthropic()
    const error = await failure(extractNow(scope, { file_id: "file_1", actor_id: "user_a" }))
    expect(error.message).toMatch(/PDF or an image/)
    expect(create).not.toHaveBeenCalled()
  })

  it("records a refusal as failed, with its cost, and releases the reservation", async () => {
    const strain = fakeStrain()
    const { scope } = scopeWith(strain)
    const create = jest.fn(async () => ({
      model: "claude-opus-5-5",
      content: [],
      stop_reason: "refusal",
      stop_details: { type: "refusal", category: "cyber", explanation: null },
      usage: { input_tokens: 9000, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
    }))
    setAnthropicForTesting({ beta: { messages: { create } } } as never)
    const { result } = await extractNow(scope, { file_id: "file_1", actor_id: "user_a" })
    expect(result).toMatchObject({ ok: false, code: "refusal" })
    expect(strain.extractions[0]).toMatchObject({ status: "failed", error_code: "refusal", refusal_category: "cyber", reserved_usd: 0 })
    expect(strain.extractions[0].cost_usd).toBeCloseTo(0.036, 6)
  })
})

describe("coa-extract: background run, retries, images, timeouts", () => {
  it("a retry with the same idempotency key returns the same reading and never pays twice", async () => {
    const strain = fakeStrain()
    const { scope } = scopeWith(strain)
    const create = fakeAnthropic()
    const input = { file_id: "file_1", actor_id: "user_a", idempotency_key: "coa_key_123456" }
    const first = await startCoaExtraction(scope, input)
    const second = await startCoaExtraction(scope, input)
    await Promise.all([first.done, second.done])
    expect(second).toMatchObject({ extraction_id: first.extraction_id, created: false })
    expect(strain.extractions).toHaveLength(1)
    expect(create).toHaveBeenCalledTimes(1)
    // A third retry after it finished still returns it.
    const third = await startCoaExtraction(scope, input)
    expect(third).toMatchObject({ extraction_id: first.extraction_id, created: false })
    expect(create).toHaveBeenCalledTimes(1)
  })

  it("re-encodes a certificate photo (no EXIF or GPS), stores that copy, deletes the original and sends only the copy", async () => {
    const photo = await sharp({ create: { width: 4000, height: 3000, channels: 3, background: "#ffffff" } })
      .jpeg()
      .withExif({ IFD0: { Copyright: "phone owner" }, IFD3: { GPSLatitudeRef: "N", GPSLatitude: "37/1 46/1 0/1" } })
      .toBuffer()
    expect((await sharp(photo).metadata()).exif).toBeTruthy()
    const strain = fakeStrain()
    const { scope, fileModule } = scopeWith(strain, { upload_1: photo })
    const create = fakeAnthropic()
    await extractNow(scope, { file_id: "upload_1", actor_id: "user_a" })
    expect(fileModule.deleteFiles).toHaveBeenCalledWith(["upload_1"])
    expect(fileModule.files.upload_1).toBeUndefined()
    const row = strain.extractions[0]
    expect(row.file_id).toMatch(/coa-image-[0-9a-f]{16}\.jpg$/)
    expect(row.media_type).toBe("image/jpeg")
    const storedCopy = await sharp(fileModule.files[row.file_id]).metadata()
    expect(storedCopy.exif).toBeUndefined()
    expect(Math.max(storedCopy.width ?? 0, storedCopy.height ?? 0)).toBe(2576)
    const params = (create.mock.calls[0] as unknown[])[0] as Record<string, any>
    const image = params.messages[0].content.find((b: { type: string }) => b.type === "image")
    const sent = Buffer.from(image.source.data, "base64")
    expect((await sharp(sent).metadata()).exif).toBeUndefined()
    // The API's 5 MB image limit applies to the base64 text.
    expect(image.source.data.length).toBeLessThan(5 * 1024 * 1024)
  })

  it("deletes an unreadable certificate image too, and never deletes a product's image", async () => {
    const strain = fakeStrain()
    const broken = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64)])
    const { scope, fileModule, query } = scopeWith(strain, { upload_bad: broken, product_photo: broken })
    fakeAnthropic()
    await failure(extractNow(scope, { file_id: "upload_bad", actor_id: "user_a" }))
    expect(fileModule.files.upload_bad).toBeUndefined()
    query.graph.mockImplementation((async ({ entity }: { entity: string }) => ({ data: entity === "product_image" ? [{ id: "img_1" }] : [] })) as never)
    const error = await failure(extractNow(scope, { file_id: "product_photo", actor_id: "user_a" }))
    expect(error.message).toMatch(/already in use/)
    expect(fileModule.files.product_photo).toBeDefined()
  })

  it("keeps the reserved cost when the call times out (it may have been billed)", async () => {
    const strain = fakeStrain()
    const { scope } = scopeWith(strain)
    const create = jest.fn(async () => {
      throw new Anthropic.APIConnectionTimeoutError()
    })
    setAnthropicForTesting({ beta: { messages: { create } } } as never)
    await extractNow(scope, { file_id: "file_1", actor_id: "user_a" })
    const row = strain.extractions[0]
    expect(row).toMatchObject({ status: "failed", error_code: "timeout", reserved_usd: 0 })
    expect(row.cost_usd).toBeGreaterThan(0)
    // Explicit per-call timeout, retries and deadline signal.
    const options = (create.mock.calls[0] as unknown[])[1] as { timeout: number; maxRetries: number; signal: AbortSignal }
    expect(options).toMatchObject({ timeout: 6 * 60 * 1000, maxRetries: 1 })
    expect(options.signal).toBeInstanceOf(AbortSignal)
  })

  it("closes a reading stuck in running past the stale window, keeping its reservation as cost", async () => {
    const strain = fakeStrain([
      { status: "running", cost_usd: 0, reserved_usd: 0.5, created_by: "user_a", created_at: new Date(Date.now() - 60 * 60 * 1000), output: null, model: "claude-opus-5-5" },
    ])
    const { scope } = scopeWith(strain)
    let payload: any
    await previewRoute({ scope, params: { id: "coaext_old_0" }, query: {} } as never, { json: (v: unknown) => (payload = v) } as never)
    expect(payload.extraction.status).toBe("failed")
    expect(strain.extractions[0]).toMatchObject({ status: "failed", error_code: "interrupted", cost_usd: 0.5, reserved_usd: 0 })
  })
})

describe("coa-apply workflow", () => {
  async function extracted(output = flowerOutput()) {
    const strain = fakeStrain()
    const { scope } = scopeWith(strain)
    fakeAnthropic(output)
    const { result } = await extractNow(scope, { file_id: "file_1", product_id: "prod_1", actor_id: "user_a" })
    return { strain, scope, id: result.extraction_id }
  }

  it("saves the confirmed values through the lab-data write step with data_source coa_ai", async () => {
    const { strain, scope, id } = await extracted()
    const { result } = await coaApplyWorkflow(scope).run({
      input: {
        extraction_id: id,
        product_id: "prod_1",
        actor_id: "user_b",
        // Exactly as the reader proposed them (no edits): stamped coa_ai.
        values: { potency_unit: "percent", thc_percentage: 24.62, lab_name: "Example Analytical Labs (SAMPLE)" },
      },
    })
    expect(result.fields.sort()).toEqual(["lab_name", "potency_unit", "thc_percentage"])
    expect(strain.updateStrainProfiles).toHaveBeenCalledTimes(1)
    expect(strain.profiles[0]).toMatchObject({
      thc_percentage: 24.62,
      potency_unit: "percent",
      data_source: "coa_ai",
      updated_by: "user_b",
    })
    const row = strain.extractions.find((r) => r.id === id)!
    expect(row).toMatchObject({ status: "applied", applied_by: "user_b", applied_product_id: "prod_1" })
    expect(row.applied_changes[0].data_source).toBe("coa_ai")
    expect(row.applied_changes[0].changes).toEqual(
      expect.arrayContaining([{ field: "thc_percentage", before: 0, after: 24.62, source: "coa_ai" }])
    )
  })

  it("stamps data_source manual when staff changed a value, and logs which field was edited", async () => {
    const { strain, scope, id } = await extracted()
    await coaApplyWorkflow(scope).run({
      input: {
        extraction_id: id,
        product_id: "prod_1",
        actor_id: "user_b",
        // thc changed by hand; terpenes trimmed to two (also an edit).
        values: { thc_percentage: 22.5, terpenes: ["caryophyllene", "myrcene"], lab_name: "Example Analytical Labs (SAMPLE)" },
      },
    })
    expect(strain.profiles[0]).toMatchObject({ thc_percentage: 22.5, terpenes: ["caryophyllene", "myrcene"], data_source: "manual" })
    const log = strain.extractions.find((r) => r.id === id)!.applied_changes[0]
    expect(log.data_source).toBe("manual")
    expect(log.changes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ field: "thc_percentage", after: 22.5, source: "staff_edit" }),
        expect.objectContaining({ field: "terpenes", source: "staff_edit" }),
        expect.objectContaining({ field: "lab_name", source: "coa_ai" }),
      ])
    )
  })

  it("runs the normal lab-data validation (no write on invalid values)", async () => {
    const { strain, scope, id } = await extracted()
    const error = await failure(
      coaApplyWorkflow(scope).run({ input: { extraction_id: id, product_id: "prod_1", actor_id: "u", values: { thc_percentage: 140 } } })
    )
    expect(error.message).toMatch(/outside 0 to 100/)
    expect(strain.updateStrainProfiles).not.toHaveBeenCalled()
  })

  it("refuses fields a certificate cannot state (effects, strain type)", async () => {
    const { strain, scope, id } = await extracted()
    const error = await failure(
      coaApplyWorkflow(scope).run({ input: { extraction_id: id, product_id: "prod_1", actor_id: "u", values: { effects: ["relaxed"] } } })
    )
    expect(error.message).toMatch(/cannot set: effects/)
    expect(strain.updateStrainProfiles).not.toHaveBeenCalled()
  })

  it("needs an explicit acknowledgement when a safety panel failed", async () => {
    const output = flowerOutput()
    output.safety.microbials = { result: "fail", result_as_printed: "FAIL", page: 3, confidence: 0.98 }
    const { strain, scope, id } = await extracted(output)
    const error = await failure(
      coaApplyWorkflow(scope).run({ input: { extraction_id: id, product_id: "prod_1", actor_id: "u", values: { lab_name: "Example Analytical Labs (SAMPLE)" } } })
    )
    expect(error.message).toMatch(/critical warning/)
    expect(strain.updateStrainProfiles).not.toHaveBeenCalled()
    await coaApplyWorkflow(scope).run({
      input: { extraction_id: id, product_id: "prod_1", actor_id: "u", values: { lab_name: "Example Analytical Labs (SAMPLE)" }, acknowledge_critical: true },
    })
    expect(strain.updateStrainProfiles).toHaveBeenCalledTimes(1)
  })

  it("will not apply a failed reading", async () => {
    const strain = fakeStrain()
    const { scope } = scopeWith(strain)
    strain.extractions.push({ id: "coaext_failed", status: "failed", output: null, applied_changes: null })
    const error = await failure(
      coaApplyWorkflow(scope).run({ input: { extraction_id: "coaext_failed", product_id: "prod_1", actor_id: "u", values: { lab_name: "X" } } })
    )
    expect(error.message).toMatch(/no usable result/)
  })
})
