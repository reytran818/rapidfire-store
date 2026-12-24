import {
  createStep,
  createWorkflow,
  StepResponse,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk"
import type { MedusaContainer } from "@medusajs/framework/types"
import { MedusaError } from "@medusajs/framework/utils"
import { aiModel, getAnthropic, isAiEnabled } from "../../lib/ai/client"
import { mayHaveBeenBilled } from "../../lib/ai/coa/extract"
import { PRICE_TABLE } from "../../lib/ai/coa/pricing"
import { listingReservationUsd } from "../../lib/ai/listing/budget"
import { LISTING_PROMPT_VERSION, scanPhotos, type ListingClient } from "../../lib/ai/listing/extract"
import { groupPhotos, type GroupPhoto, type PhotoGroup } from "../../lib/ai/listing/grouping"
import {
  checkPhoto,
  MAX_PHOTOS_PER_BATCH,
  renderPhoto,
  SCAN_LONG_EDGE,
  sha256,
  visualSignature,
  type RenderedPhoto,
} from "../../lib/ai/listing/images"
import type { PhotoScan } from "../../lib/ai/listing/schema"
import {
  failIfStillRunning,
  findByIdempotencyKey,
  logError,
  reserveWithLimits,
  type StartedRun,
} from "./generate-listing"
import { fileModule, listingService, lockingOf, type GenerationRow } from "./shared"

// Bulk upload: sorts prepared photos into products. Without AI (or when the
// scan fails) it groups by file name and visual similarity only; with AI it
// first asks the model to read the labels on small copies of the photos (40
// per call, each call its own "group" row, logged and budgeted like a draft).
// The result is only a suggestion: staff move photos between groups before
// any draft is made.
//
// A scan of 80 photos takes minutes (more than Cloudflare's 100 s), so the
// request only records a "group_run" row (reserve-listing-group-run) and the
// work runs in the background (run-listing-group-run); the admin polls
// GET /admin/listing-assistant/groups/:id. A retry with the same idempotency
// key returns the same run.

export const SCAN_CHUNK = 40

export type GroupPhotosInput = {
  photos: Array<{ file_id: string; file_name?: string | null }>
  batch_id?: string | null
  use_ai: boolean
  actor_id: string | null
  idempotency_key?: string | null
}

export type GroupPhotosResult = {
  groups: PhotoGroup[]
  used_ai: boolean
  message: string | null
  generation_ids: string[]
}

export const reserveListingGroupRunStep = createStep(
  "reserve-listing-group-run",
  async (input: GroupPhotosInput, { container }) => {
    if (!input.photos.length || input.photos.length > MAX_PHOTOS_PER_BATCH) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, `Use 1 to ${MAX_PHOTOS_PER_BATCH} photos.`)
    }
    const key = input.idempotency_key?.trim() || null
    const fileIds = input.photos.map((p) => p.file_id)
    const same = (row: GenerationRow) => {
      const stored = (row.images ?? []).map((img) => img.file_id)
      if (stored.join("\n") !== fileIds.join("\n")) {
        throw new MedusaError(MedusaError.Types.CONFLICT, "This request key was already used for other photos.")
      }
      return row
    }
    const create = async (): Promise<{ id: string; created: boolean }> => {
      if (key) {
        const existing = await findByIdempotencyKey(container, input.actor_id, key, "group_run")
        if (existing) return { id: same(existing).id, created: false }
      }
      const row = (await listingService(container).createListingGenerations({
        kind: "group_run",
        status: "running",
        created_by: input.actor_id,
        batch_id: input.batch_id ?? null,
        idempotency_key: key,
        images: input.photos.map((p) => ({ file_id: p.file_id, file_name: (p.file_name ?? "").slice(0, 200) })),
        image_count: input.photos.length,
        model: input.use_ai && isAiEnabled() ? aiModel("listing") : "none",
        prompt_version: LISTING_PROMPT_VERSION,
        output: { use_ai: input.use_ai },
      } as never)) as unknown as { id: string }
      return { id: row.id, created: true }
    }
    const locking = lockingOf(container)
    const run = locking ? await locking.execute("listing-assistant-group-run", create, { timeout: 15 }) : await create()
    return new StepResponse(run)
  }
)

type ScanChunkResult = { ok: true; scan: PhotoScan } | { ok: false; message: string }

// One scan call for up to 40 photos, on its own budgeted "group" row. A
// failure anywhere after the reservation (rendering, the call, saving) marks
// the row failed and releases the reservation; a timeout keeps the
// reservation as the cost (the call may have been billed).
async function scanChunk(
  container: MedusaContainer,
  input: { actor_id: string | null; batch_id: string | null; model: string },
  photos: Array<{ file_id: string; file_name: string }>,
  buffers: Buffer[]
): Promise<{ row_id: string | null; result: ScanChunkResult }> {
  const service = listingService(container)
  let small: RenderedPhoto[]
  try {
    small = await Promise.all(buffers.map((b) => renderPhoto(b, { longEdge: SCAN_LONG_EDGE, format: "jpeg" })))
  } catch (error) {
    return { row_id: null, result: { ok: false, message: `${(error as Error).message} Photos were grouped by file name and look only.` } }
  }
  const reservation = listingReservationUsd(input.model, "group", buffers.length)
  let rowId: string
  try {
    rowId = (
      await reserveWithLimits(container, { actor_id: input.actor_id, reservation }, async () =>
        (await service.createListingGenerations({
          kind: "group",
          status: "running",
          created_by: input.actor_id,
          batch_id: input.batch_id,
          images: photos.map((p) => ({ file_id: p.file_id, file_name: p.file_name })),
          image_count: buffers.length,
          model: input.model,
          prompt_version: LISTING_PROMPT_VERSION,
          reserved_usd: reservation,
          price_table_date: PRICE_TABLE.as_of,
        } as never)) as unknown as { id: string }
      )
    ).id
  } catch (error) {
    return { row_id: null, result: { ok: false, message: `${(error as Error).message} Photos were grouped by file name and look only.` } }
  }
  let called = false
  try {
    const client = getAnthropic() as ListingClient
    called = true
    const result = await scanPhotos({
      client,
      model: input.model,
      images: small.map((r) => ({ data: r.data, media_type: "image/jpeg" as const })),
    })
    const usage = result.usage
    const cost = usage ? usage.cost_usd : !result.ok && mayHaveBeenBilled(result.code) ? reservation : 0
    await service.updateListingGenerations({
      id: rowId,
      status: result.ok ? "succeeded" : "failed",
      images: photos.map((p, i) => ({
        file_id: p.file_id,
        file_name: p.file_name,
        sha256_stored: sha256(buffers[i]),
        sha256_sent: sha256(small[i].data),
        width: small[i].width,
        height: small[i].height,
        bytes_sent: small[i].bytes,
      })),
      served_model: result.served_model,
      request_id: result.request_id,
      stop_reason: result.stop_reason,
      refusal_category: result.ok ? null : result.refusal_category,
      input_tokens: usage?.input_tokens ?? 0,
      output_tokens: usage?.output_tokens ?? 0,
      cache_creation_input_tokens: usage?.cache_creation_input_tokens ?? 0,
      cache_read_input_tokens: usage?.cache_read_input_tokens ?? 0,
      usage: { group: usage?.raw ?? null },
      cost_usd: cost,
      reserved_usd: 0,
      output: result.ok ? (result.output as unknown as Record<string, unknown>) : null,
      error_code: result.ok ? null : result.code,
      error: result.ok ? null : result.message,
    } as never)
    return result.ok
      ? { row_id: rowId, result: { ok: true, scan: result.output } }
      : { row_id: rowId, result: { ok: false, message: `${result.message} Photos were grouped by file name and look only.` } }
  } catch (error) {
    logError(container, `Photo scan ${rowId} failed`, error)
    await service
      .updateListingGenerations({
        id: rowId,
        status: "failed",
        cost_usd: called ? reservation : 0,
        reserved_usd: 0,
        error_code: "internal_error",
        error: "The photo scan failed.",
      } as never)
      .catch(() => undefined)
    return { row_id: rowId, result: { ok: false, message: "The label scan failed. Photos were grouped by file name and look only." } }
  }
}

export const runListingGroupRunStep = createStep(
  "run-listing-group-run",
  async (input: { run_id: string }, { container }) => {
    const service = listingService(container)
    const [run] = (await service.listListingGenerations({ id: input.run_id }, { take: 1 })) as unknown as GenerationRow[]
    if (!run || run.kind !== "group_run") {
      throw new MedusaError(MedusaError.Types.NOT_FOUND, `Grouping ${input.run_id} was not found`)
    }
    if (run.status !== "running") {
      return new StepResponse({ run_id: run.id, ok: run.status === "succeeded" })
    }
    const entries = (run.images ?? []).map((img) => ({ file_id: img.file_id, file_name: (img.file_name ?? "").slice(0, 200) }))
    const files = fileModule(container)
    const buffers: Buffer[] = []
    const photos: GroupPhoto[] = []
    for (const p of entries) {
      const buffer = await files.getAsBuffer(p.file_id).catch(() => null)
      if (!buffer || !checkPhoto(buffer).ok) {
        await service.updateListingGenerations({
          id: run.id,
          status: "failed",
          error_code: "invalid_photo",
          error: `Photo ${p.file_name || p.file_id} could not be read. Remove it and try again.`,
        } as never)
        return new StepResponse({ run_id: run.id, ok: false })
      }
      buffers.push(buffer)
      photos.push({ id: p.file_id, file_name: p.file_name, signature: await visualSignature(buffer).catch(() => null) })
    }

    const useAi = Boolean((run.output as { use_ai?: boolean } | null)?.use_ai)
    let scan: PhotoScan | null = null
    let message: string | null = null
    const generationIds: string[] = []
    if (useAi && isAiEnabled()) {
      const model = run.model !== "none" ? run.model : aiModel("listing")
      const combined: PhotoScan = { photos: [] }
      for (let start = 0; start < photos.length; start += SCAN_CHUNK) {
        const chunk = await scanChunk(
          container,
          { actor_id: run.created_by, batch_id: run.batch_id, model },
          entries.slice(start, start + SCAN_CHUNK),
          buffers.slice(start, start + SCAN_CHUNK)
        )
        if (chunk.row_id) generationIds.push(chunk.row_id)
        if (!chunk.result.ok) {
          message = chunk.result.message
          break
        }
        // Photo numbers become positions in the whole upload; keys are made
        // unique per call (the same key in two calls is not the same product).
        const size = Math.min(SCAN_CHUNK, photos.length - start)
        for (const entry of chunk.result.scan.photos) {
          if (entry.image >= 1 && entry.image <= size) {
            combined.photos.push({
              ...entry,
              image: entry.image + start,
              group: entry.group.trim().toLowerCase() === "unknown" ? "unknown" : `c${start}-${entry.group}`,
            })
          }
        }
      }
      // Calls that succeeded before a failure still help.
      scan = combined.photos.length ? combined : null
    } else if (useAi) {
      message = "AI is not configured, so photos were grouped by file name and look only."
    }

    const result: GroupPhotosResult = {
      groups: groupPhotos(photos, scan),
      used_ai: scan !== null,
      message,
      generation_ids: generationIds,
    }
    await service.updateListingGenerations({
      id: run.id,
      status: "succeeded",
      output: { use_ai: useAi, ...result } as unknown as Record<string, unknown>,
    } as never)
    return new StepResponse({ run_id: run.id, ok: true })
  }
)

export const reserveListingGroupRunWorkflow = createWorkflow("reserve-listing-group-run", (input: GroupPhotosInput) => {
  return new WorkflowResponse(reserveListingGroupRunStep(input))
})

export const runListingGroupRunWorkflow = createWorkflow("run-listing-group-run", (input: { run_id: string }) => {
  return new WorkflowResponse(runListingGroupRunStep(input))
})

/** Records the run (in the request) and sorts the photos in the background. */
export async function startListingGroupRun(container: MedusaContainer, input: GroupPhotosInput): Promise<StartedRun> {
  const { result } = await reserveListingGroupRunWorkflow(container).run({ input })
  if (!result.created) {
    return { id: result.id, created: false, done: Promise.resolve() }
  }
  const done = runListingGroupRunWorkflow(container)
    .run({ input: { run_id: result.id } })
    .then(() => undefined)
    .catch(async (error) => {
      logError(container, `Photo grouping ${result.id} stopped`, error)
      await failIfStillRunning(container, result.id, "The photos could not be sorted. Try again.")
    })
  return { id: result.id, created: true, done }
}

/** What the admin polls: the run's state and, once done, the groups. */
export function serializeGroupRun(row: GenerationRow) {
  const output = (row.output ?? {}) as Partial<GroupPhotosResult>
  return {
    id: row.id,
    status: row.status,
    groups: row.status === "succeeded" ? output.groups ?? [] : [],
    used_ai: Boolean(output.used_ai),
    message: output.message ?? null,
    error: row.error ? { code: row.error_code, message: row.error } : null,
  }
}
