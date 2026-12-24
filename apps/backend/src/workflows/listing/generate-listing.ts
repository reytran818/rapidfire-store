import {
  createStep,
  createWorkflow,
  StepResponse,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk"
import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, MedusaError } from "@medusajs/framework/utils"
import { aiModel, getAnthropic, isAiEnabled } from "../../lib/ai/client"
import { isStaleRunning, monthStart } from "../../lib/ai/coa/budget"
import { mayHaveBeenBilled } from "../../lib/ai/coa/extract"
import { PRICE_TABLE } from "../../lib/ai/coa/pricing"
import {
  checkListingLimits,
  listingBudgetUsd,
  listingReservationUsd,
  writerReservationUsd,
  type LogRow,
} from "../../lib/ai/listing/budget"
import { roundUsd } from "../../lib/ai/coa/pricing"
import { buildDraft, buildWriterFacts, catalogNames, proposeProduct, type WriterFacts } from "../../lib/ai/listing/draft"
import {
  addUsage,
  extractListing,
  writeListingCopy,
  LISTING_PROMPT_VERSION,
  type ListingClient,
} from "../../lib/ai/listing/extract"
import {
  API_LONG_EDGE,
  checkPhoto,
  MAX_PHOTOS_PER_PRODUCT,
  PhotoProcessingError,
  renderPhoto,
  sha256,
} from "../../lib/ai/listing/images"
import { normaliseExtraction } from "../../lib/ai/listing/normalise"
import {
  AI_DISABLED_MESSAGE,
  fileModule,
  listingService,
  loadCatalog,
  loadExistingProduct,
  lockingOf,
  publicFileUrl,
  type GenerationImage,
  type GenerationRow,
} from "./shared"

// Photos of ONE product -> a reviewed-later draft listing. Two Claude calls:
// the extraction reads the packaging (photos only), the writer drafts copy
// from the facts (text only, never the photos). Then the deterministic
// compliance check cleans the copy. Everything is logged on one
// listing_generation row. NOTHING is written to any product here: staff
// review the draft and save it through create-draft-product or
// apply-to-product.
//
// The calls take minutes, longer than Cloudflare keeps a proxied request open
// (100 s), so the work is split:
// 1. reserve-listing-generation (in the request): checks, the budget
//    reservation and a "running" row. A retry with the same idempotency key
//    (per admin) returns that row; it never starts a second paid run.
// 2. run-listing-generation (in the background, startListingGeneration).
// The admin polls GET /admin/listing-assistant/generations/:id.

export type GenerateListingInput = {
  photos: Array<{ file_id: string; file_name?: string | null }>
  // Set when the widget on an existing product runs it.
  product_id?: string | null
  batch_id?: string | null
  actor_id: string | null
  idempotency_key?: string | null
}

export function logError(container: MedusaContainer, what: string, error: unknown) {
  try {
    container.resolve(ContainerRegistrationKeys.LOGGER).error(`${what}: ${(error as Error)?.message ?? String(error)}`)
  } catch {
    // no logger registered (tests)
  }
}

type LimitRow = LogRow & { id: string; kind?: string }

export async function recentLogRows(container: MedusaContainer, now: Date): Promise<LimitRow[]> {
  const since = new Date(Math.min(monthStart(now).getTime(), now.getTime() - 60 * 60 * 1000))
  const rows = (await listingService(container).listListingGenerations(
    { created_at: { $gte: since } },
    { select: ["id", "kind", "status", "cost_usd", "reserved_usd", "created_by", "created_at"], take: 100_000 }
  )) as unknown as LimitRow[]
  // A grouping run is a container for its scan calls, not a call itself.
  return rows.filter((row) => row.kind !== "group_run")
}

/**
 * Closes "running" rows past the stale window (crashed process or a call cut
 * off). The call may have been billed, so the reservation becomes the cost.
 */
export async function settleStaleListingRows(
  container: MedusaContainer,
  rows: Array<Pick<GenerationRow, "id" | "status" | "created_at" | "reserved_usd" | "cost_usd">>,
  now = new Date()
): Promise<string[]> {
  const stale = rows.filter((row) => isStaleRunning(row, now))
  for (const row of stale) {
    await listingService(container).updateListingGenerations({
      id: row.id,
      status: "failed",
      cost_usd: Math.max(row.cost_usd ?? 0, row.reserved_usd ?? 0),
      reserved_usd: 0,
      error_code: "interrupted",
      error: "This did not finish (the server stopped or the call timed out). Try again.",
    } as never)
  }
  return stale.map((row) => row.id)
}

export async function reserveWithLimits(
  container: MedusaContainer,
  input: { actor_id: string | null; reservation: number },
  create: () => Promise<{ id: string }>
): Promise<{ id: string }> {
  const reserve = async () => {
    const now = new Date()
    const rows = await recentLogRows(container, now)
    const settled = new Set(await settleStaleListingRows(container, rows as never, now))
    const limits = checkListingLimits({
      rows: rows.map((row) =>
        settled.has(row.id)
          ? { ...row, status: "failed", cost_usd: Math.max(row.cost_usd ?? 0, row.reserved_usd ?? 0), reserved_usd: 0 }
          : row
      ),
      actor_id: input.actor_id,
      now,
      limit_usd: listingBudgetUsd(),
      reservation_usd: input.reservation,
    })
    if (!limits.ok) {
      throw new MedusaError(MedusaError.Types.NOT_ALLOWED, limits.message)
    }
    return create()
  }
  const locking = lockingOf(container)
  return locking ? locking.execute("listing-assistant-budget", reserve, { timeout: 15 }) : reserve()
}

export async function findByIdempotencyKey(
  container: MedusaContainer,
  actorId: string | null,
  key: string,
  kind: GenerationRow["kind"]
): Promise<GenerationRow | null> {
  const [row] = (await listingService(container).listListingGenerations(
    { created_by: actorId, idempotency_key: key, kind },
    { take: 1 }
  )) as unknown as GenerationRow[]
  return row ?? null
}

/** Same key, different photos or product: the client reused a key by mistake. */
export function assertSameRequest(row: GenerationRow, fileIds: string[], productId: string | null): GenerationRow {
  const stored = (row.images ?? []).map((img) => img.file_id)
  if ((row.product_id ?? null) !== productId || stored.join("\n") !== fileIds.join("\n")) {
    throw new MedusaError(MedusaError.Types.CONFLICT, "This request key was already used for other photos.")
  }
  return row
}

type Reserved = { generation_id: string; created: boolean }

export const reserveListingGenerationStep = createStep(
  "reserve-listing-generation",
  async (input: GenerateListingInput, { container }) => {
    if (!isAiEnabled()) {
      throw new MedusaError(MedusaError.Types.NOT_ALLOWED, AI_DISABLED_MESSAGE)
    }
    if (!input.photos.length || input.photos.length > MAX_PHOTOS_PER_PRODUCT) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        `Use 1 to ${MAX_PHOTOS_PER_PRODUCT} photos of one product.`
      )
    }
    const key = input.idempotency_key?.trim() || null
    const fileIds = input.photos.map((p) => p.file_id)
    const productId = input.product_id ?? null
    if (key) {
      const existing = await findByIdempotencyKey(container, input.actor_id, key, "draft")
      if (existing) {
        assertSameRequest(existing, fileIds, productId)
        return new StepResponse<Reserved, string | null>({ generation_id: existing.id, created: false }, null)
      }
    }
    const files = fileModule(container)
    const images: GenerationImage[] = []
    for (const photo of input.photos) {
      const stored = await files.retrieveFile(photo.file_id).catch(() => null)
      if (!stored) {
        throw new MedusaError(MedusaError.Types.NOT_FOUND, "A photo was not found. Upload it again.")
      }
      images.push({
        file_id: photo.file_id,
        url: publicFileUrl(stored.url),
        file_name: (photo.file_name ?? "").trim().slice(0, 200) || photo.file_id,
        sha256_stored: null,
        sha256_sent: null,
        width: null,
        height: null,
        bytes_sent: null,
      })
    }
    const model = aiModel("listing")
    const reservation = listingReservationUsd(model, "draft", images.length)
    const service = listingService(container)
    let created = true
    const row = await reserveWithLimits(container, { actor_id: input.actor_id, reservation }, async () => {
      if (key) {
        // A retry that raced the first request.
        const existing = await findByIdempotencyKey(container, input.actor_id, key, "draft")
        if (existing) {
          created = false
          return assertSameRequest(existing, fileIds, productId)
        }
      }
      return (await service.createListingGenerations({
        kind: "draft",
        status: "running",
        created_by: input.actor_id,
        product_id: productId,
        batch_id: input.batch_id ?? null,
        idempotency_key: key,
        images,
        image_count: images.length,
        model,
        prompt_version: LISTING_PROMPT_VERSION,
        reserved_usd: reservation,
        price_table_date: PRICE_TABLE.as_of,
      } as never)) as unknown as { id: string }
    })
    return new StepResponse<Reserved, string | null>({ generation_id: row.id, created }, created ? row.id : null)
  },
  async (generationId, { container }) => {
    if (!generationId) return
    const service = listingService(container)
    const [row] = (await service.listListingGenerations({ id: generationId }, { take: 1 })) as unknown as Array<{ status: string }>
    if (row?.status === "running") {
      await service.updateListingGenerations({
        id: generationId,
        status: "failed",
        reserved_usd: 0,
        error_code: "aborted",
        error: "The generation was interrupted.",
      } as never)
    }
  }
)

export type RunListingResult = {
  generation_id: string
  ok: boolean
  code: string | null
  message: string | null
}

export const runListingGenerationStep = createStep(
  "run-listing-generation",
  async (input: { generation_id: string }, { container }) => {
    const service = listingService(container)
    const files = fileModule(container)
    const id = input.generation_id
    const [row] = (await service.listListingGenerations({ id }, { take: 1 })) as unknown as GenerationRow[]
    if (!row) {
      throw new MedusaError(MedusaError.Types.NOT_FOUND, `Listing draft ${id} was not found`)
    }
    if (row.status !== "running") {
      // Already finished (or settled as interrupted): never call twice.
      return new StepResponse<RunListingResult>({
        generation_id: id,
        ok: row.status !== "failed",
        code: row.error_code,
        message: row.error,
      })
    }
    const images = (row.images ?? []).map((img) => ({ ...img }))
    const model = row.model
    // What may already be billed if something goes wrong from here on.
    let billedIfUnknown = 0

    const finishFailed = async (code: string, message: string, extra: Record<string, unknown> = {}) => {
      await service.updateListingGenerations({ id, status: "failed", reserved_usd: 0, error_code: code, error: message, images, ...extra } as never)
      const failed: RunListingResult = { generation_id: id, ok: false, code, message }
      return failed
    }

    let extracted: Awaited<ReturnType<typeof extractListing>> | null = null
    let written: Awaited<ReturnType<typeof writeListingCopy>> | null = null
    try {
      // 1. Photos -> API-sized JPEGs (re-encoded, no metadata).
      const apiImages: Array<{ data: Buffer; media_type: "image/jpeg" }> = []
      for (const img of images) {
        const buffer = await files.getAsBuffer(img.file_id)
        const check = checkPhoto(buffer, img.file_name)
        if (!check.ok) {
          return new StepResponse<RunListingResult>(await finishFailed(check.code, check.message))
        }
        try {
          const rendered = await renderPhoto(buffer, { longEdge: API_LONG_EDGE, format: "jpeg", name: img.file_name })
          img.sha256_stored = sha256(buffer)
          img.sha256_sent = sha256(rendered.data)
          img.width = rendered.width
          img.height = rendered.height
          img.bytes_sent = rendered.bytes
          apiImages.push({ data: rendered.data, media_type: "image/jpeg" })
        } catch (error) {
          if (error instanceof PhotoProcessingError) {
            return new StepResponse<RunListingResult>(await finishFailed(error.code, error.message))
          }
          throw error
        }
      }

      const client = getAnthropic() as ListingClient

      // 2. Read the packaging (photos only).
      billedIfUnknown = roundUsd(row.reserved_usd - writerReservationUsd(model))
      extracted = await extractListing({ client, model, images: apiImages })
      if (!extracted.ok) {
        const usage = extracted.usage
        const cost = usage ? usage.cost_usd : mayHaveBeenBilled(extracted.code) ? billedIfUnknown : 0
        return new StepResponse<RunListingResult>(await finishFailed(extracted.code, extracted.message, {
          served_model: extracted.served_model,
          request_id: extracted.request_id,
          stop_reason: extracted.stop_reason,
          refusal_category: extracted.refusal_category,
          input_tokens: usage?.input_tokens ?? 0,
          output_tokens: usage?.output_tokens ?? 0,
          cache_creation_input_tokens: usage?.cache_creation_input_tokens ?? 0,
          cache_read_input_tokens: usage?.cache_read_input_tokens ?? 0,
          usage: { extract: usage?.raw ?? null },
          cost_usd: cost,
        }))
      }
      billedIfUnknown = extracted.usage.cost_usd

      // 3. Facts for the writer: catalog vocabulary + what the label says.
      const read = normaliseExtraction(extracted.output, apiImages.length)
      const catalog = await loadCatalog(container)
      const existing = row.product_id ? await loadExistingProduct(container, row.product_id, catalog.vocab) : null
      const proposal = proposeProduct(read, catalog.vocab, new Set(catalog.products.map((p) => p.handle)))
      const facts: WriterFacts = buildWriterFacts({ read, proposal, vocab: catalog.vocab, existing })

      // 4. Copy from the facts only (text, never the photos). Skipped when
      //    the photos are not product packaging: there is nothing to say.
      if (read.is_product_packaging) {
        billedIfUnknown = roundUsd(extracted.usage.cost_usd + writerReservationUsd(model))
        written = await writeListingCopy({ client, model, facts })
      }
      const copy = written?.ok ? written.output : null
      const draft = buildDraft({ read, proposal, facts, copy, existing, catalog_names: catalogNames(facts, catalog.vocab) })
      const total = addUsage(extracted.usage, written?.usage ?? null)
      const writerUnbilled = written && !written.ok && !written.usage && mayHaveBeenBilled(written.code)
      const cost = writerUnbilled ? roundUsd(total.cost_usd + writerReservationUsd(model)) : total.cost_usd

      await service.updateListingGenerations({
        id,
        status: "succeeded",
        images,
        served_model: extracted.served_model,
        request_id: extracted.request_id,
        write_request_id: written?.request_id ?? null,
        stop_reason: extracted.stop_reason,
        input_tokens: total.input_tokens,
        output_tokens: total.output_tokens,
        cache_creation_input_tokens: total.cache_creation_input_tokens,
        cache_read_input_tokens: total.cache_read_input_tokens,
        usage: { extract: extracted.usage.raw, write: written?.usage?.raw ?? null },
        cost_usd: cost,
        reserved_usd: 0,
        output: extracted.output as unknown as Record<string, unknown>,
        write_output: copy as unknown as Record<string, unknown> | null,
        compliance: {
          writer_facts: facts,
          writer_error: written && !written.ok ? { code: written.code, message: written.message } : null,
          description: {
            removed: draft.description.removed,
            violations: draft.description.violations,
            fallback_used: draft.description.fallback_used,
          },
          subtitle: {
            removed: draft.subtitle.removed,
            violations: draft.subtitle.violations,
            fallback_used: draft.subtitle.fallback_used,
          },
          alt_texts: draft.alt_texts,
          title_violations: draft.title_violations,
          warnings: draft.warnings,
        },
        error_code: written && !written.ok ? `write_${written.code}` : null,
        error:
          written && !written.ok
            ? `The description could not be written (${written.message}); a plain one built from the facts is shown instead.`
            : null,
      } as never)
    } catch (error) {
      // Anything billed so far is recorded before giving up.
      const total = addUsage(extracted?.usage ?? null, written?.usage ?? null)
      logError(container, `Listing generation ${id} failed`, error)
      const message = "The draft could not be assembled. Try again."
      await finishFailed("internal_error", message, {
        served_model: extracted?.served_model ?? null,
        request_id: extracted?.request_id ?? null,
        write_request_id: written?.request_id ?? null,
        input_tokens: total.input_tokens,
        output_tokens: total.output_tokens,
        cache_creation_input_tokens: total.cache_creation_input_tokens,
        cache_read_input_tokens: total.cache_read_input_tokens,
        usage: { extract: extracted?.usage?.raw ?? null, write: written?.usage?.raw ?? null },
        cost_usd: Math.max(total.cost_usd, billedIfUnknown),
        output: extracted?.ok ? (extracted.output as unknown as Record<string, unknown>) : null,
      })
      return new StepResponse<RunListingResult>({ generation_id: id, ok: false, code: "internal_error", message })
    }

    return new StepResponse<RunListingResult>({ generation_id: id, ok: true, code: null, message: null })
  }
)

export const reserveListingGenerationWorkflow = createWorkflow("reserve-listing-generation", (input: GenerateListingInput) => {
  return new WorkflowResponse(reserveListingGenerationStep(input))
})

export const runListingGenerationWorkflow = createWorkflow("run-listing-generation", (input: { generation_id: string }) => {
  return new WorkflowResponse(runListingGenerationStep(input))
})

export type StartedRun = {
  id: string
  created: boolean
  // Settles when the background work has finished (tests await it).
  done: Promise<void>
}

/** Marks a row that is still "running" after its background work died. */
export async function failIfStillRunning(container: MedusaContainer, id: string, message: string): Promise<void> {
  const service = listingService(container)
  const [row] = (await service.listListingGenerations({ id }, { take: 1 }).catch(() => [])) as unknown as GenerationRow[]
  if (row?.status === "running") {
    await service
      .updateListingGenerations({
        id,
        status: "failed",
        cost_usd: Math.max(row.cost_usd ?? 0, row.reserved_usd ?? 0),
        reserved_usd: 0,
        error_code: "internal_error",
        error: message,
      } as never)
      .catch(() => undefined)
  }
}

/**
 * Reserves (in the request) and starts the generation in the background. A
 * retry with the same idempotency key starts nothing: it returns the first row.
 */
export async function startListingGeneration(container: MedusaContainer, input: GenerateListingInput): Promise<StartedRun> {
  const { result } = await reserveListingGenerationWorkflow(container).run({ input })
  if (!result.created) {
    return { id: result.generation_id, created: false, done: Promise.resolve() }
  }
  const done = runListingGenerationWorkflow(container)
    .run({ input: { generation_id: result.generation_id } })
    .then(() => undefined)
    .catch(async (error) => {
      logError(container, `Listing generation ${result.generation_id} stopped`, error)
      await failIfStillRunning(container, result.generation_id, "The draft could not be assembled. Try again.")
    })
  return { id: result.generation_id, created: true, done }
}
