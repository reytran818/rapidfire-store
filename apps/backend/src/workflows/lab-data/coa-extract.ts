import { createHash } from "crypto"
import {
  createStep,
  createWorkflow,
  StepResponse,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk"
import type { ILockingModule, MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, MedusaError, Modules } from "@medusajs/framework/utils"
import { aiModel, getAnthropic, isAiEnabled } from "../../lib/ai/client"
import {
  checkLimits,
  isStaleRunning,
  monthlyBudgetUsd,
  monthStart,
  reservationUsd,
  type LogRow,
} from "../../lib/ai/coa/budget"
import { extractCoa, mayHaveBeenBilled, type ExtractClient } from "../../lib/ai/coa/extract"
import { checkCoaFile, estimatePdfPages, type CoaMediaType } from "../../lib/ai/coa/file-type"
import { PRICE_TABLE } from "../../lib/ai/coa/pricing"
import { COA_PROMPT_VERSION } from "../../lib/ai/coa/prompt"
import { COA_LONG_EDGE, PhotoProcessingError, renderPhoto } from "../../lib/ai/listing/images"
import { deleteUpload, isProtectedFile, uploadFiles } from "../../lib/ai/uploads"
import { strainService, type CoaRow } from "./coa-shared"

export const AI_DISABLED_MESSAGE = "Set ANTHROPIC_API_KEY to enable the lab certificate reader."

// Reading a certificate takes up to a few minutes, longer than a proxy keeps
// a request open. So it runs in two parts:
// 1. coa-reserve-extraction (in the request): checks, the budget reservation
//    and a "running" log row. A retry with the same idempotency key (per
//    admin) returns the row it already made instead of paying for a second
//    read.
// 2. coa-run-extraction (in the background, started by startCoaExtraction):
//    the Claude call; the outcome, usage and cost go on the row whatever
//    happens. The admin polls GET /admin/lab-data/coa/extractions/:id.
// Writes NO product data: the result is a preview that staff confirm
// through coa-apply.

export type CoaExtractInput = {
  // Id of the certificate in Medusa's File module (POST /admin/uploads).
  file_id: string
  file_name?: string | null
  product_id?: string | null
  actor_id: string | null
  idempotency_key?: string | null
}

type PreparedFile = {
  file_id: string
  file_url: string | null
  media_type: CoaMediaType
  kind: "pdf" | "image"
  size: number
  sha256: string
  pages: number
  // A copy this reader stored (images): removed again if no row uses it.
  stored_copy: string | null
}

function sha256(buffer: Buffer): string {
  return createHash("sha256").update(buffer).digest("hex")
}

// The upload as the reader will keep and send it. A PDF is used as is. An
// image is re-encoded like a listing photo (upright, ALL metadata incl. GPS
// dropped, at most 2576 px, JPEG small enough for the API's image limit),
// the copy is stored, and the original upload is deleted whatever happens.
async function prepareCoaFile(container: MedusaContainer, fileId: string): Promise<PreparedFile> {
  const files = uploadFiles(container)
  const file = await files.retrieveFile(fileId).catch(() => null)
  if (!file) {
    throw new MedusaError(MedusaError.Types.NOT_FOUND, "The uploaded certificate was not found. Upload it again.")
  }
  if (await isProtectedFile(container, fileId)) {
    throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "This file is already in use. Upload the certificate itself.")
  }
  const buffer = await files.getAsBuffer(fileId)
  const check = checkCoaFile(buffer)
  if (check.ok && check.kind === "pdf") {
    return {
      file_id: fileId,
      file_url: file.url ?? null,
      media_type: check.media_type,
      kind: "pdf",
      size: buffer.length,
      sha256: sha256(buffer),
      pages: estimatePdfPages(buffer),
      stored_copy: null,
    }
  }
  try {
    if (!check.ok) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, check.message)
    }
    const rendered = await renderPhoto(buffer, { longEdge: COA_LONG_EDGE, format: "jpeg", name: "The certificate image" })
    const digest = sha256(rendered.data)
    const saved = await files.createFiles({
      filename: `coa-image-${digest.slice(0, 16)}.jpg`,
      mimeType: "image/jpeg",
      content: rendered.data.toString("base64"),
      access: "public",
    })
    return {
      file_id: saved.id,
      file_url: saved.url ?? null,
      media_type: "image/jpeg",
      kind: "image",
      size: rendered.bytes,
      sha256: digest,
      pages: 1,
      stored_copy: saved.id,
    }
  } catch (error) {
    if (error instanceof PhotoProcessingError) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, error.message)
    }
    throw error
  } finally {
    // Not a PDF: the original image (and anything unreadable) never stays.
    await deleteUpload(container, fileId)
  }
}

function lockingOf(container: MedusaContainer): ILockingModule | null {
  try {
    return container.resolve(Modules.LOCKING) as ILockingModule
  } catch {
    return null
  }
}

async function findByKey(container: MedusaContainer, actorId: string | null, key: string): Promise<CoaRow | null> {
  const [row] = (await strainService(container).listCoaExtractions(
    { created_by: actorId, idempotency_key: key },
    { take: 1 }
  )) as unknown as CoaRow[]
  return row ?? null
}

function sameRequest(row: CoaRow, input: CoaExtractInput): CoaRow {
  if ((row.product_id ?? null) !== (input.product_id ?? null)) {
    throw new MedusaError(MedusaError.Types.CONFLICT, "This request key was already used for another reading.")
  }
  return row
}

/**
 * A "running" row past the stale window: its process died or its call was
 * cut off. It is closed as failed, and since the call may have been billed,
 * its reservation is kept as its cost.
 */
export async function settleStaleCoaRows(container: MedusaContainer, rows: Array<Pick<CoaRow, "id" | "status" | "created_at" | "reserved_usd" | "cost_usd">>, now = new Date()): Promise<string[]> {
  const stale = rows.filter((row) => isStaleRunning(row, now))
  for (const row of stale) {
    await strainService(container).updateCoaExtractions({
      id: row.id,
      status: "failed",
      cost_usd: Math.max(row.cost_usd ?? 0, row.reserved_usd ?? 0),
      reserved_usd: 0,
      error_code: "interrupted",
      error: "The reading did not finish (the server stopped or the call timed out). Read the certificate again.",
    } as never)
  }
  return stale.map((row) => row.id)
}

type Reserved = {
  extraction_id: string
  model: string
  // False when the idempotency key matched an earlier request.
  created: boolean
}

// Checks AI is on, the file is a readable certificate, the admin's rate
// limit and the monthly budget, then logs a "running" row holding a
// worst-case reservation. The check and the insert run under one lock so
// parallel uploads cannot all pass the same remaining budget.
export const reserveCoaExtractionStep = createStep(
  "reserve-coa-extraction",
  async (input: CoaExtractInput, { container }) => {
    if (!isAiEnabled()) {
      throw new MedusaError(MedusaError.Types.NOT_ALLOWED, AI_DISABLED_MESSAGE)
    }
    const key = input.idempotency_key?.trim() || null
    if (key) {
      const existing = await findByKey(container, input.actor_id, key)
      if (existing) {
        sameRequest(existing, input)
        return new StepResponse<Reserved, string | null>({ extraction_id: existing.id, model: existing.model, created: false }, null)
      }
    }
    const prepared = await prepareCoaFile(container, input.file_id)
    const model = aiModel("coa")
    const reservation = reservationUsd(model, prepared.kind, prepared.pages)
    const service = strainService(container)

    const reserve = async (): Promise<{ id: string; created: boolean }> => {
      if (key) {
        // A retry that raced the first request.
        const existing = await findByKey(container, input.actor_id, key)
        if (existing) return { id: sameRequest(existing, input).id, created: false }
      }
      const now = new Date()
      const since = new Date(Math.min(monthStart(now).getTime(), now.getTime() - 60 * 60 * 1000))
      const rows = (await service.listCoaExtractions(
        { created_at: { $gte: since } },
        { select: ["id", "status", "cost_usd", "reserved_usd", "created_by", "created_at"], take: 100_000 }
      )) as unknown as Array<LogRow & { id: string }>
      const settled = new Set(await settleStaleCoaRows(container, rows as never, now))
      const current = rows.map((row) =>
        settled.has(row.id)
          ? { ...row, status: "failed", cost_usd: Math.max(row.cost_usd ?? 0, row.reserved_usd ?? 0), reserved_usd: 0 }
          : row
      )
      const limits = checkLimits({
        rows: current,
        actor_id: input.actor_id,
        now,
        limit_usd: monthlyBudgetUsd(),
        reservation_usd: reservation,
      })
      if (!limits.ok) {
        throw new MedusaError(MedusaError.Types.NOT_ALLOWED, limits.message)
      }
      const row = (await service.createCoaExtractions({
        status: "running",
        created_by: input.actor_id,
        product_id: input.product_id ?? null,
        idempotency_key: key,
        file_id: prepared.file_id,
        file_name: (input.file_name ?? "").trim().slice(0, 200) || input.file_id,
        file_url: prepared.file_url,
        media_type: prepared.media_type,
        file_size: prepared.size,
        file_sha256: prepared.sha256,
        model,
        prompt_version: COA_PROMPT_VERSION,
        reserved_usd: reservation,
        price_table_date: PRICE_TABLE.as_of,
      } as never)) as unknown as { id: string }
      return { id: row.id, created: true }
    }

    let row: { id: string; created: boolean }
    try {
      const locking = lockingOf(container)
      row = locking ? await locking.execute("coa-extraction-budget", reserve, { timeout: 15 }) : await reserve()
    } catch (error) {
      if (prepared.stored_copy) {
        await uploadFiles(container).deleteFiles([prepared.stored_copy]).catch(() => undefined)
      }
      throw error
    }
    if (!row.created && prepared.stored_copy) {
      await uploadFiles(container).deleteFiles([prepared.stored_copy]).catch(() => undefined)
    }
    return new StepResponse<Reserved, string | null>({ extraction_id: row.id, model, created: row.created }, row.created ? row.id : null)
  },
  async (extractionId, { container }) => {
    if (!extractionId) {
      return
    }
    const service = strainService(container)
    const [row] = (await service.listCoaExtractions({ id: extractionId }, { take: 1 })) as unknown as Array<{
      status: string
    }>
    if (row?.status === "running") {
      await service.updateCoaExtractions({
        id: extractionId,
        status: "failed",
        reserved_usd: 0,
        error_code: "aborted",
        error: "The reading was interrupted.",
      } as never)
    }
  }
)

export type RunCoaExtractionResult = {
  extraction_id: string
  ok: boolean
  code: string | null
  message: string | null
}

// Calls Claude with the stored certificate and records the outcome, usage
// and cost on the log row whatever happens (success, refusal, max_tokens,
// API error, timeout). Never throws for an expected failure.
export const runCoaExtractionStep = createStep(
  "run-coa-extraction",
  async (input: { extraction_id: string }, { container }) => {
    const service = strainService(container)
    const [row] = (await service.listCoaExtractions({ id: input.extraction_id }, { take: 1 })) as unknown as CoaRow[]
    if (!row) {
      throw new MedusaError(MedusaError.Types.NOT_FOUND, `Certificate reading ${input.extraction_id} was not found`)
    }
    if (row.status !== "running") {
      // Already finished (or settled as interrupted): never call twice.
      return new StepResponse<RunCoaExtractionResult>({
        extraction_id: row.id,
        ok: row.status === "succeeded" || row.status === "applied",
        code: row.error_code,
        message: row.error,
      })
    }
    const finish = async (data: Record<string, unknown>) => {
      await service.updateCoaExtractions({ id: row.id, reserved_usd: 0, ...data } as never)
    }
    let called = false
    try {
      const buffer = await uploadFiles(container).getAsBuffer(row.file_id)
      const check = checkCoaFile(buffer)
      if (!check.ok) {
        await finish({ status: "failed", error_code: check.code, error: check.message })
        return new StepResponse<RunCoaExtractionResult>({ extraction_id: row.id, ok: false, code: check.code, message: check.message })
      }
      called = true
      const result = await extractCoa({
        client: getAnthropic() as ExtractClient,
        model: row.model,
        file: { data: buffer, media_type: check.media_type, kind: check.kind },
      })
      const usage = result.usage
      // No usage back from a timeout or dropped connection, but the call may
      // have been billed: keep the worst case as its cost.
      const cost = usage ? usage.cost_usd : !result.ok && mayHaveBeenBilled(result.code) ? row.reserved_usd : 0
      await finish({
        status: result.ok ? "succeeded" : "failed",
        served_model: result.served_model,
        request_id: result.request_id,
        stop_reason: result.stop_reason,
        refusal_category: result.ok ? null : result.refusal_category,
        input_tokens: usage?.input_tokens ?? 0,
        output_tokens: usage?.output_tokens ?? 0,
        cache_creation_input_tokens: usage?.cache_creation_input_tokens ?? 0,
        cache_read_input_tokens: usage?.cache_read_input_tokens ?? 0,
        usage: (usage?.raw ?? null) as Record<string, unknown> | null,
        cost_usd: cost,
        output: result.ok ? (result.output as unknown as Record<string, unknown>) : null,
        error_code: result.ok ? null : result.code,
        error: result.ok ? null : result.message,
      })
      return new StepResponse<RunCoaExtractionResult>({
        extraction_id: row.id,
        ok: result.ok,
        code: result.ok ? null : result.code,
        message: result.ok ? null : result.message,
      })
    } catch (error) {
      const message = "The certificate could not be read. Try again."
      await finish({
        status: "failed",
        cost_usd: called ? row.reserved_usd : 0,
        error_code: "internal_error",
        error: message,
      })
      logError(container, `COA reading ${row.id} failed`, error)
      return new StepResponse<RunCoaExtractionResult>({ extraction_id: row.id, ok: false, code: "internal_error", message })
    }
  }
)

function logError(container: MedusaContainer, what: string, error: unknown) {
  try {
    container.resolve(ContainerRegistrationKeys.LOGGER).error(`${what}: ${(error as Error)?.message ?? String(error)}`)
  } catch {
    // no logger registered (tests)
  }
}

export const coaReserveExtractionWorkflow = createWorkflow("coa-reserve-extraction", (input: CoaExtractInput) => {
  return new WorkflowResponse(reserveCoaExtractionStep(input))
})

export const coaRunExtractionWorkflow = createWorkflow("coa-run-extraction", (input: { extraction_id: string }) => {
  return new WorkflowResponse(runCoaExtractionStep(input))
})

export type StartedCoaExtraction = {
  extraction_id: string
  created: boolean
  // Settles when the background read has finished (tests await it).
  done: Promise<void>
}

/**
 * Reserves (in the request) and starts the read in the background. A retry
 * with the same idempotency key starts nothing: it returns the first row.
 */
export async function startCoaExtraction(container: MedusaContainer, input: CoaExtractInput): Promise<StartedCoaExtraction> {
  const { result } = await coaReserveExtractionWorkflow(container).run({ input })
  if (!result.created) {
    return { extraction_id: result.extraction_id, created: false, done: Promise.resolve() }
  }
  const done = coaRunExtractionWorkflow(container)
    .run({ input: { extraction_id: result.extraction_id } })
    .then(() => undefined)
    .catch(async (error) => {
      logError(container, `COA reading ${result.extraction_id} stopped`, error)
      const [row] = (await strainService(container)
        .listCoaExtractions({ id: result.extraction_id }, { take: 1 })
        .catch(() => [])) as unknown as CoaRow[]
      if (row?.status === "running") {
        await strainService(container)
          .updateCoaExtractions({
            id: row.id,
            status: "failed",
            cost_usd: row.reserved_usd,
            reserved_usd: 0,
            error_code: "internal_error",
            error: "The certificate could not be read. Try again.",
          } as never)
          .catch(() => undefined)
      }
    })
  return { extraction_id: result.extraction_id, created: true, done }
}
