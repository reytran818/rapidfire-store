import { createStep, StepResponse } from "@medusajs/framework/workflows-sdk"
import {
  ContainerRegistrationKeys,
  MedusaError,
  Modules,
} from "@medusajs/framework/utils"
import {
  evaluateRows,
  summariseRows,
  type PreviewRow,
} from "../../../lib/lab-data/import-rows"
import { changesToPatch } from "../../../lib/lab-data/diff"
import { withFeelingsWriteLock } from "../../../lib/ai/feelings/write-guard"
import { onlyLabData, profileToMeta, profileToState, toDbValues } from "../../../lib/lab-data/profile"
import {
  planRollback,
  type AppliedChange,
  type CurrentProfile,
} from "../../../lib/lab-data/rollback"
import type { ParsedSheet, SheetRow } from "../../../lib/lab-data/sheet"
import { STRAIN_MODULE } from "../../../modules/strain"
import type StrainModuleService from "../../../modules/strain/service"
import { loadProducts } from "../load-products"
import {
  PREVIEW_TTL_MS,
  type RollbackReportEntry,
  type StoredCounts,
  type StoredPreview,
} from "../import-types"
import type { LabChangeItem } from "./apply-lab-changes"

type Resolvable = { resolve: (key: string) => unknown }
const strain = (container: Resolvable) => container.resolve(STRAIN_MODULE) as StrainModuleService

// ---- preview ---------------------------------------------------------------

export type BuildPreviewInput = {
  file_name: string
  file_type: "csv" | "xlsx"
  sheet: ParsedSheet
  actor_id: string | null
}

export type BuildPreviewResult = {
  import_id: string
  file_name: string
  counts: StoredCounts
  ignored_columns: string[]
  lab_columns: string[]
  rows: PreviewRow[]
}

// Parses nothing and writes no product data: it matches the uploaded rows to
// products, validates them and stores the dry-run so Apply can re-check it.
export const buildImportPreviewStep = createStep(
  "build-import-preview",
  async (input: BuildPreviewInput, { container }) => {
    const service = strain(container)
    const products = await loadProducts(container)
    const rows = evaluateRows(input.sheet.rows, products)
    const counts = summariseRows(rows)

    // Previews nobody applied are only useful for a day.
    const stale = await service.listLabImports(
      {
        status: "previewed",
        created_at: { $lt: new Date(Date.now() - PREVIEW_TTL_MS) },
      },
      { select: ["id"], take: 500 }
    )
    if (stale.length > 0) {
      await service.deleteLabImports(stale.map((s) => s.id))
    }

    const stored: StoredPreview = {
      ignored_columns: input.sheet.ignored_columns,
      lab_columns: input.sheet.lab_columns,
      rows,
    }
    const created = await service.createLabImports({
      file_name: input.file_name.slice(0, 200),
      file_type: input.file_type,
      status: "previewed",
      created_by: input.actor_id,
      counts: counts as never,
      rows: stored as never,
    })
    return new StepResponse<BuildPreviewResult, string>(
      {
        import_id: created.id,
        file_name: created.file_name,
        counts,
        ignored_columns: stored.ignored_columns,
        lab_columns: stored.lab_columns,
        rows,
      },
      created.id
    )
  },
  async (importId, { container }) => {
    if (importId) {
      await strain(container).deleteLabImports([importId])
    }
  }
)

// ---- apply -----------------------------------------------------------------

export type ClaimImportInput = { import_id: string }

export type ClaimedImport = {
  import_id: string
  preview: StoredPreview
  counts: StoredCounts
}

export const claimImportStep = createStep(
  "claim-import",
  async (input: ClaimImportInput, { container }) => {
    const service = strain(container)
    const record = await service.retrieveLabImport(input.import_id).catch(() => null)
    if (!record) {
      throw new MedusaError(MedusaError.Types.NOT_FOUND, "Import preview not found. Upload the file again.")
    }
    if (record.status !== "previewed") {
      throw new MedusaError(
        MedusaError.Types.NOT_ALLOWED,
        record.status === "applied"
          ? "This import was already applied."
          : `This import cannot be applied (status: ${record.status}).`
      )
    }
    if (Date.now() - new Date(record.created_at).getTime() > PREVIEW_TTL_MS) {
      throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "This preview has expired. Upload the file again.")
    }
    await service.updateLabImports({ id: record.id, status: "applying" })
    return new StepResponse<ClaimedImport, string>(
      {
        import_id: record.id,
        preview: record.rows as unknown as StoredPreview,
        counts: record.counts as unknown as StoredCounts,
      },
      record.id
    )
  },
  async (importId, { container }) => {
    if (importId) {
      await strain(container).updateLabImports({ id: importId, status: "previewed" })
    }
  }
)

export type RevalidateInput = { claimed: ClaimedImport; selected_rows: number[] }
export type RevalidateResult = {
  items: LabChangeItem[]
  skipped: Array<{ row: number; reason: string }>
}

// Re-runs matching and validation on the stored cells against the catalog as
// it is now. Only rows the user kept, that had no errors at preview and still
// have none, are written.
export const revalidateImportStep = createStep(
  "revalidate-import",
  async (input: RevalidateInput, { container }) => {
    const stored = input.claimed.preview.rows
    const sheetRows: SheetRow[] = stored.map((r) => ({ row: r.row, key: r.key, input: r.input }))
    const products = await loadProducts(container)
    const fresh = evaluateRows(sheetRows, products)
    const freshByRow = new Map(fresh.map((r) => [r.row, r]))
    const storedByRow = new Map(stored.map((r) => [r.row, r]))

    const items: LabChangeItem[] = []
    const skipped: Array<{ row: number; reason: string }> = []
    const selected = new Set(input.selected_rows)

    for (const row of input.selected_rows) {
      const before = storedByRow.get(row)
      const now = freshByRow.get(row)
      if (!before || !now) {
        skipped.push({ row, reason: "Row is not part of this upload." })
      } else if (before.status !== "ready") {
        skipped.push({
          row,
          reason:
            before.status === "no_change"
              ? "Nothing to change."
              : before.status === "unmatched"
                ? "No matching product."
                : "Row has errors.",
        })
      } else if (now.status !== "ready" || !now.match) {
        skipped.push({
          row,
          reason:
            now.status === "no_change"
              ? "Already up to date."
              : now.errors[0]?.message ?? "Row no longer validates.",
        })
      } else {
        items.push({ product_id: now.match.product_id, patch: changesToPatch(now.changes), row })
      }
    }
    for (const row of stored) {
      if (!selected.has(row.row) && row.status === "ready") {
        skipped.push({ row: row.row, reason: "Excluded by the reviewer." })
      }
    }
    return new StepResponse<RevalidateResult>({ items, skipped })
  }
)

export type FinalizeInput = {
  import_id: string
  actor_id: string | null
  counts: StoredCounts
  applied: AppliedChange[]
  skipped: number
  unchanged: number
}

export const finalizeImportStep = createStep(
  "finalize-import",
  async (input: FinalizeInput, { container }) => {
    const service = strain(container)
    const counts: StoredCounts = {
      ...input.counts,
      applied: input.applied.length,
      skipped: input.skipped,
      unchanged: input.unchanged,
    }
    const updated = await service.updateLabImports({
      id: input.import_id,
      status: "applied",
      applied_by: input.actor_id,
      applied_at: new Date(),
      counts: counts as never,
      changes: input.applied as never,
    })
    return new StepResponse({ import_id: updated.id, counts }, input.import_id)
  },
  async (importId, { container }) => {
    if (importId) {
      await strain(container).updateLabImports({
        id: importId,
        status: "previewed",
        applied_by: null,
        applied_at: null,
        changes: null,
      })
    }
  }
)

// ---- rollback --------------------------------------------------------------

export const planImportRollbackStep = createStep(
  "plan-import-rollback",
  async (input: { import_id: string }, { container }) => {
    const service = strain(container)
    const record = await service.retrieveLabImport(input.import_id).catch(() => null)
    if (!record) {
      throw new MedusaError(MedusaError.Types.NOT_FOUND, "Import not found.")
    }
    if (record.status !== "applied") {
      throw new MedusaError(
        MedusaError.Types.NOT_ALLOWED,
        record.status === "rolled_back"
          ? "This import was already rolled back."
          : `Only applied imports can be rolled back (status: ${record.status}).`
      )
    }
    const changes = ((record.changes as unknown as AppliedChange[]) ?? []).filter(
      (c) => c.strain_profile_id
    )
    return new StepResponse({
      import_id: record.id,
      changes,
    })
  }
)

type RollbackCompensation = {
  restored: Array<{ id: string; previous: Record<string, unknown> }>
  deleted: Array<{ product_id: string; profile: Record<string, unknown> }>
}

export const executeImportRollbackStep = createStep(
  "execute-import-rollback",
  async (
    input: { changes: AppliedChange[] },
    { container }
  ) => {
    const result = await withFeelingsWriteLock(container, async () => {
      const service = strain(container)
      // The import lock alone does not block staff saves. Read and plan only
      // after taking the shared write boundary, and hold it through all writes.
      const profiles = input.changes.length
        ? await service.listStrainProfiles(
            { id: input.changes.map((change) => change.strain_profile_id) },
            { take: null }
          )
        : []
      const current = new Map<string, CurrentProfile | null>()
      for (const profile of profiles) {
        const row = profile as unknown as Record<string, unknown>
        current.set(profile.id, {
          state: profileToState(row),
          meta: profileToMeta(row),
          only_lab_data: onlyLabData(row),
        })
      }
      const plan = planRollback(input.changes, current)
      const profilesById = Object.fromEntries(profiles.map((profile) => [profile.id, profile]))
      const link = container.resolve(ContainerRegistrationKeys.LINK)
      const compensation: RollbackCompensation = { restored: [], deleted: [] }
      const report: RollbackReportEntry[] = []

      try {
        const updates: Array<Record<string, unknown>> = []
        for (const action of plan) {
          const entry: RollbackReportEntry = {
            product_id: action.product_id,
            strain_profile_id: action.strain_profile_id,
            outcome: action.kind,
            restored: action.restored,
            conflicts: action.conflicts,
            reason: action.kind === "skip" ? action.reason : undefined,
          }
          report.push(entry)
          if (action.kind === "restore") {
            const profile = profilesById[action.strain_profile_id] ?? {}
            const previous: Record<string, unknown> = {}
            for (const key of Object.keys(action.set)) {
              previous[key] = profile[key] ?? null
            }
            compensation.restored.push({ id: action.strain_profile_id, previous })
            updates.push({ id: action.strain_profile_id, ...toDbValues(action.set) })
          }
        }
        if (updates.length > 0) {
          await service.updateStrainProfiles(updates as never)
        }
        for (const action of plan) {
          if (action.kind !== "delete_profile") {
            continue
          }
          const profile = profilesById[action.strain_profile_id]
          if (profile) {
            compensation.deleted.push({ product_id: action.product_id, profile })
          }
          await link.dismiss([
            {
              [Modules.PRODUCT]: { product_id: action.product_id },
              [STRAIN_MODULE]: { strain_profile_id: action.strain_profile_id },
            },
          ])
          await service.deleteStrainProfiles([action.strain_profile_id])
        }
      } catch (error) {
        await restoreAfterFailedRollback(container, compensation)
        throw error
      }

      const done = report.filter((r) => r.outcome !== "skip").length
      if (done === 0 && report.some((r) => r.conflicts.length > 0)) {
        throw new MedusaError(
          MedusaError.Types.NOT_ALLOWED,
          "Nothing could be rolled back: every product was edited after the import."
        )
      }
      return { report, compensation }
    })
    return new StepResponse(result.report, result.compensation)
  },
  async (compensation, { container }) => {
    if (compensation) {
      await restoreAfterFailedRollback(container, compensation)
    }
  }
)

async function restoreAfterFailedRollback(
  container: Resolvable,
  compensation: RollbackCompensation
) {
  const service = strain(container)
  const link = container.resolve(ContainerRegistrationKeys.LINK) as {
    create: (data: unknown) => Promise<unknown>
  }
  if (compensation.restored.length > 0) {
    await service.updateStrainProfiles(
      compensation.restored.map((r) => ({ id: r.id, ...r.previous })) as never
    )
  }
  for (const { product_id, profile } of compensation.deleted) {
    const { created_at, updated_at, deleted_at, ...row } = profile
    void created_at
    void updated_at
    void deleted_at
    await service.createStrainProfiles(row as never)
    await link.create([
      {
        [Modules.PRODUCT]: { product_id },
        [STRAIN_MODULE]: { strain_profile_id: String(profile.id) },
      },
    ])
  }
}

export const markImportRolledBackStep = createStep(
  "mark-import-rolled-back",
  async (
    input: { import_id: string; actor_id: string | null; report: RollbackReportEntry[] },
    { container }
  ) => {
    const service = strain(container)
    await service.updateLabImports({
      id: input.import_id,
      status: "rolled_back",
      rolled_back_by: input.actor_id,
      rolled_back_at: new Date(),
      rollback_report: input.report as never,
    })
    return new StepResponse({ import_id: input.import_id, report: input.report }, input.import_id)
  },
  async (importId, { container }) => {
    if (importId) {
      await strain(container).updateLabImports({
        id: importId,
        status: "applied",
        rolled_back_by: null,
        rolled_back_at: null,
        rollback_report: null,
      })
    }
  }
)
