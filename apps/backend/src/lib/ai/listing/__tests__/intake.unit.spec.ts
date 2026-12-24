import sharp from "sharp"
import Anthropic from "@anthropic-ai/sdk"
import { createMedusaContainer, ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { setAnthropicForTesting } from "../../client"
import { STALE_RUNNING_MS } from "../../coa/budget"
import { isOwnCopy } from "../../uploads"
import { prepareListingPhotosWorkflow, type PreparedPhoto } from "../../../../workflows/listing/prepare-photos"
import { startListingGroupRun } from "../../../../workflows/listing/group-photos"
import { listingDiscardGenerationWorkflow } from "../../../../workflows/listing/generation-status"
import { loadGeneration } from "../../../../workflows/listing/shared"

// Photo intake (prepare-photos), bulk grouping runs and stuck rows, against
// an in-memory container: fake File module, fake listing log, fake query.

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
      const row = { id: `lgen_${next++}`, created_at: new Date(), cost_usd: 0, reserved_usd: 0, ...data }
      rows.push(row)
      return { ...row }
    }),
    updateListingGenerations: jest.fn(async (data: Row) => {
      Object.assign(rows.find((r) => r.id === data.id)!, data)
      return data
    }),
  }
}

async function setup(files: Record<string, Buffer>, opts: { productImages?: string[]; listing?: ReturnType<typeof fakeListing> } = {}) {
  const listing = opts.listing ?? fakeListing()
  let n = 0
  const fileModule = {
    files,
    retrieveFile: jest.fn(async (id: string) => {
      if (!files[id]) throw new Error("not found")
      return { id, url: `http://localhost:9100/static/${id}` }
    }),
    getAsBuffer: jest.fn(async (id: string) => {
      if (!files[id]) throw new Error("not found")
      return files[id]
    }),
    createFiles: jest.fn(async (data: { filename: string; content: string }) => {
      const id = `${Date.now()}${++n}-${data.filename}`
      files[id] = Buffer.from(data.content, "base64")
      return { id, url: `http://localhost:9100/static/${id}` }
    }),
    deleteFiles: jest.fn(async (ids: string[] | string) => {
      for (const id of Array.isArray(ids) ? ids : [ids]) delete files[id]
    }),
  }
  const s = createMedusaContainer()
  s.register("listingAssistant", { resolve: () => listing } as never)
  s.register(Modules.FILE, { resolve: () => fileModule } as never)
  s.register(ContainerRegistrationKeys.QUERY, {
    resolve: () => ({
      graph: jest.fn(async ({ entity, filters }: { entity: string; filters: { url?: { $like: string } } }) => {
        if (entity !== "product_image") return { data: [] }
        const suffix = (filters.url?.$like ?? "").replace(/^%\//, "").replace(/\\(.)/g, "$1")
        return { data: (opts.productImages ?? []).includes(suffix) ? [{ id: "img_1" }] : [] }
      }),
    }),
  } as never)
  return { s, fileModule, listing }
}

const jpegWithGps = () =>
  sharp({ create: { width: 2400, height: 160, channels: 3, background: "#336699" } })
    .jpeg()
    .withExif({ IFD0: { Copyright: "phone owner" }, IFD3: { GPSLatitudeRef: "N", GPSLatitude: "37/1 46/1 0/1" } })
    .toBuffer()

beforeEach(() => {
  process.env = { ...originalEnv, ANTHROPIC_API_KEY: "test-key", AI_FEATURES: "", AI_LISTING_MONTHLY_BUDGET_USD: "50" }
  delete process.env.AI_MODEL_LISTING
})
afterEach(() => {
  setAnthropicForTesting(null)
  process.env = { ...originalEnv }
})

describe("prepare-photos: the original upload never stays", () => {
  it("stores a metadata-free copy and deletes the original on success", async () => {
    const { s, fileModule } = await setup({ up_ok: await jpegWithGps() })
    const { result } = await prepareListingPhotosWorkflow(s).run({ input: { files: [{ file_id: "up_ok", file_name: "a.jpg" }] } })
    const photo = result[0] as Extract<PreparedPhoto, { ok: true }>
    expect(photo.ok).toBe(true)
    expect(fileModule.files.up_ok).toBeUndefined()
    expect((await sharp(fileModule.files[photo.photo_id]).metadata()).exif).toBeUndefined()
    expect(isOwnCopy(photo.photo_id)).toBe(true)
  })

  it.each([
    ["a HEIC this server cannot decode (Chrome, Firefox)", Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypheic"), Buffer.alloc(64)]), "heic_unsupported"],
    ["a damaged JPEG", Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64)]), "unreadable"],
    ["a file that is not a photo", Buffer.from("not a photo at all"), "unsupported_type"],
    ["an empty file", Buffer.alloc(0), "empty_file"],
  ])("deletes the original of %s", async (_label, buffer, code) => {
    const { s, fileModule } = await setup({ up_bad: buffer })
    const { result } = await prepareListingPhotosWorkflow(s).run({ input: { files: [{ file_id: "up_bad", file_name: "x" }] } })
    expect(result[0]).toMatchObject({ ok: false, code })
    expect(fileModule.deleteFiles).toHaveBeenCalledWith(["up_bad"])
    expect(fileModule.files.up_bad).toBeUndefined()
  })

  it("deletes the original when storing the copy fails", async () => {
    const { s, fileModule } = await setup({ up_ok: await jpegWithGps() })
    fileModule.createFiles.mockRejectedValueOnce(new Error("storage down"))
    const { result } = await prepareListingPhotosWorkflow(s).run({ input: { files: [{ file_id: "up_ok" }] } })
    expect(result[0]).toMatchObject({ ok: false, code: "internal_error" })
    expect(fileModule.files.up_ok).toBeUndefined()
  })

  it("deletes nothing for an id that was not found", async () => {
    const { s, fileModule } = await setup({})
    const { result } = await prepareListingPhotosWorkflow(s).run({ input: { files: [{ file_id: "gone" }] } })
    expect(result[0]).toMatchObject({ ok: false, code: "not_found" })
    expect(fileModule.deleteFiles).not.toHaveBeenCalled()
  })

  it("refuses, and never deletes, a file that is a product image or one of its own copies", async () => {
    const photo = await jpegWithGps()
    const { s, fileModule } = await setup(
      { "17000-live-product.jpg": photo, "17001-listing-photo-0123456789abcdef.webp": photo },
      { productImages: ["17000-live-product.jpg"] }
    )
    const { result } = await prepareListingPhotosWorkflow(s).run({
      input: { files: [{ file_id: "17000-live-product.jpg" }, { file_id: "17001-listing-photo-0123456789abcdef.webp" }] },
    })
    expect(result.map((r) => (r.ok ? "ok" : r.code))).toEqual(["in_use", "in_use"])
    expect(fileModule.deleteFiles).not.toHaveBeenCalled()
    expect(Object.keys(fileModule.files)).toHaveLength(2)
  })
})

describe("bulk grouping runs in the background", () => {
  it("returns a run at once, sorts in the background, and a retry with the same key returns the same run", async () => {
    delete process.env.ANTHROPIC_API_KEY
    const photo = await sharp({ create: { width: 400, height: 300, channels: 3, background: "#336699" } }).jpeg().toBuffer()
    const { s, listing } = await setup({ p1: photo, p2: photo })
    const input = {
      photos: [
        { file_id: "p1", file_name: "moon-melon-1.jpg" },
        { file_id: "p2", file_name: "moon-melon-2.jpg" },
      ],
      use_ai: true,
      actor_id: "user_a",
      idempotency_key: "group_key_12345",
    }
    const first = await startListingGroupRun(s, input)
    const second = await startListingGroupRun(s, input)
    expect(second).toMatchObject({ id: first.id, created: false })
    await first.done
    const run = await loadGeneration(s, first.id)
    expect(run).toMatchObject({ kind: "group_run", status: "succeeded" })
    expect((run.output as { groups: unknown[] }).groups).toHaveLength(1)
    expect(listing.rows).toHaveLength(1)
  })

  it("a scan that times out marks its row failed, releases the reservation and keeps it as the cost", async () => {
    const photo = await sharp({ create: { width: 400, height: 300, channels: 3, background: "#336699" } }).jpeg().toBuffer()
    const { s, listing } = await setup({ p1: photo })
    setAnthropicForTesting({
      beta: {
        messages: {
          create: jest.fn(async () => {
            throw new Anthropic.APIConnectionTimeoutError()
          }),
        },
      },
    } as never)
    const started = await startListingGroupRun(s, { photos: [{ file_id: "p1", file_name: "a.jpg" }], use_ai: true, actor_id: "user_a" })
    await started.done
    const scan = listing.rows.find((r) => r.kind === "group")!
    expect(scan).toMatchObject({ status: "failed", error_code: "timeout", reserved_usd: 0 })
    expect(scan.cost_usd).toBeGreaterThan(0)
    // The run itself still finishes, grouped by name and look.
    expect(listing.rows.find((r) => r.kind === "group_run")).toMatchObject({ status: "succeeded" })
  })
})

describe("stuck rows", () => {
  it("a draft stuck in running past the stale window can be discarded; its reservation becomes its cost", async () => {
    const listing = fakeListing([
      { kind: "draft", status: "running", reserved_usd: 0.4, cost_usd: 0, created_by: "user_a", created_at: new Date(Date.now() - STALE_RUNNING_MS - 1000) },
      { kind: "draft", status: "running", reserved_usd: 0.4, cost_usd: 0, created_by: "user_a", created_at: new Date() },
    ])
    const { s } = await setup({}, { listing })
    await listingDiscardGenerationWorkflow(s).run({ input: { generation_id: "lgen_old_0" } })
    expect(listing.rows[0]).toMatchObject({ status: "discarded", reserved_usd: 0, cost_usd: 0.4, error_code: "interrupted" })
    // One that may still be running cannot.
    await expect(listingDiscardGenerationWorkflow(s).run({ input: { generation_id: "lgen_old_1" } })).rejects.toMatchObject({
      message: expect.stringMatching(/still being generated/),
    })
  })
})
