import { createStep, StepResponse } from "@medusajs/framework/workflows-sdk"
import {
  ContainerRegistrationKeys,
  MedusaError,
  Modules,
} from "@medusajs/framework/utils"
import { feelingsProvenance } from "../../../lib/ai/feelings/normalise"
import { dataSourceAfterEdit, shouldRestampDataSource, storedPotencyFields } from "../../../lib/lab-data/agent-signals"
import { buildChanges } from "../../../lib/lab-data/diff"
import { detectProductKind } from "../../../lib/lab-data/product-kind"
import { validateLabInput } from "../../../lib/lab-data/validate"
import { toDbValues } from "../../../lib/lab-data/profile"
import type { AppliedChange } from "../../../lib/lab-data/rollback"
import {
  META_FIELDS,
  type DataSource,
  type LabField,
  type LabPatch,
  type LabValue,
} from "../../../lib/lab-data/types"
import { STRAIN_MODULE } from "../../../modules/strain"
import type StrainModuleService from "../../../modules/strain/service"
import { withFeelingsWriteLock } from "../../../lib/ai/feelings/write-guard"
import { loadProducts } from "../load-products"
import { productFeelingsInput, verifiedFeelingsProvenance } from "../suggest-feelings"

export type LabChangeItem = {
  product_id: string
  // Only validated values. `null` erases a field.
  patch: LabPatch
  row?: number
  feelings?: ReturnType<typeof feelingsProvenance>
  feelings_generation_id?: string
}

export type ApplyLabChangesInput = {
  items: LabChangeItem[]
  actor_id: string | null
  data_source: DataSource
}

export type ApplyLabChangesResult = {
  applied: AppliedChange[]
  // Products that already had the requested values.
  unchanged: string[]
}

type Compensation = { applied: AppliedChange[] }

function strainService(container: { resolve: (key: string) => unknown }) {
  return container.resolve(STRAIN_MODULE) as StrainModuleService
}

// Writes validated lab values to strain profiles, creating and linking a
// profile when the product has none. Every write is recorded as before/after
// so the step can undo itself and an import can be rolled back later.
export const applyLabChangesStep = createStep(
  "apply-lab-changes",
  async (input: ApplyLabChangesInput, { container }) => {
    const ids = [...new Set(input.items.map((item) => item.product_id))]
    const apply = async () => {
      const service = strainService(container)
      const products = await loadProducts(container, ids)
      const byId = new Map(products.map((p) => [p.id, p]))
      const stamp = new Date().toISOString()

      const updates: Array<Record<string, unknown>> = []
      const creates: Array<{ product_id: string; row: Record<string, unknown>; change: AppliedChange }> = []
      const applied: AppliedChange[] = []
      const unchanged: string[] = []

      for (const item of input.items) {
        const product = byId.get(item.product_id)
        if (!product) {
          throw new MedusaError(
            MedusaError.Types.NOT_FOUND,
            `Product ${item.product_id} was not found`
          )
        }
        // Earlier validation may have raced another edit. Check the combined
        // values again against the profile loaded under this write lock.
        const validation = validateLabInput(item.patch, {
          kind: detectProductKind({ categories: product.categories, productType: product.product_type }),
          current: product.state,
        })
        if (validation.errors.length) {
          throw new MedusaError(MedusaError.Types.INVALID_DATA, validation.errors.map((issue) => issue.message).join(" "))
        }
        if (item.feelings?.effects_source === "ai_suggested" && Array.isArray(product.state.effects) && product.state.effects.length > 0) {
          throw new MedusaError(MedusaError.Types.CONFLICT, "Feelings were entered since this suggestion. Refresh and review the saved feelings first.")
        }
        const changes = buildChanges(product.state, item.patch)
        const invalidatesFeelings = product.meta.effects_source === "ai_suggested" && changes.some((change) => change.field === "strain_type") && item.patch.effects === undefined
        const touchesFeelings = item.patch.effects !== undefined || invalidatesFeelings
        if (invalidatesFeelings) changes.push({ field: "effects", before: product.state.effects, after: [], action: "clear" })
        let provenance = invalidatesFeelings ? feelingsProvenance([]) : touchesFeelings ? item.feelings ?? feelingsProvenance(Array.isArray(item.patch.effects) ? item.patch.effects : []) : null
        // Validation ran before the lock. Bind AI provenance to the fresh facts
        // and the effective strain type that this write will actually save.
        if (provenance?.effects_source === "ai_suggested") {
          provenance = await verifiedFeelingsProvenance(container, {
            terms: Array.isArray(item.patch.effects) ? item.patch.effects : [],
            source: provenance.effects_source,
            suggestion_id: item.feelings_generation_id,
            product_id: item.product_id,
            facts: productFeelingsInput(product, item.patch.strain_type === null ? null : typeof item.patch.strain_type === "string" ? item.patch.strain_type : undefined),
          })
        }
        if (provenance && !changes.some((c) => c.field === "effects") && Object.entries(provenance).some(([key, value]) => (product.meta[key as keyof typeof product.meta] ?? (key === "effects_source" ? "staff" : null)) !== value)) {
          changes.push({ field: "effects", before: product.state.effects, after: item.patch.effects ?? [], action: item.patch.effects === null ? "clear" : "set" })
        }
        const requested = Object.keys(item.patch).filter((k) => (item.patch as Record<string, unknown>)[k] !== undefined) as LabField[]
        const stored = storedPotencyFields(product.state, product.meta)
        const restamps = shouldRestampDataSource(product.meta.data_source, input.data_source, changes.map((c) => c.field), requested, stored)
        if (changes.length === 0 && !restamps) {
          unchanged.push(product.id)
          continue
        }
        const before: AppliedChange["before"] = {}
        const after: AppliedChange["after"] = {}
        const values: Record<string, LabValue | string | null> = {}
        for (const change of changes) {
          before[change.field] = change.before
          after[change.field] = change.after
          values[change.field] = change.after
        }
        const nextMeta = {
          ...product.meta,
          effects_source: product.meta.effects_source ?? "staff",
          ...provenance,
          data_source: dataSourceAfterEdit(product.meta.data_source, input.data_source, changes.map((c) => c.field), requested, stored),
          updated_by: input.actor_id,
          lab_updated_at: stamp,
        }
        const metaFields = META_FIELDS.filter((field) => touchesFeelings || !["effects_source", "effects_suggested_at", "effects_model"].includes(field))
        for (const field of metaFields) {
          before[field] = product.meta[field] ?? (field === "effects_source" ? "staff" : null)
          after[field] = nextMeta[field] ?? null
          values[field] = nextMeta[field] ?? null
        }
        const db = toDbValues(values)
        const change: AppliedChange = {
          product_id: product.id,
          strain_profile_id: product.profile_id ?? "",
          created: product.profile_id === null,
          row: item.row,
          before,
          after,
        }
        if (product.profile_id) {
          updates.push({ id: product.profile_id, ...db })
          applied.push(change)
        } else {
          creates.push({ product_id: product.id, row: db, change })
        }
      }

      const done: Compensation = { applied: [] }
      try {
        if (updates.length > 0) {
          await service.updateStrainProfiles(updates as never)
          done.applied.push(...applied)
        }
        if (creates.length > 0) {
          const created = (await service.createStrainProfiles(
            creates.map((c) => c.row) as never
          )) as unknown as Array<{ id: string }>
          const createdChanges = creates.map((c, i) => ({
            ...c.change,
            strain_profile_id: created[i].id,
          }))
          // Track the new profiles before linking so a failed link is undone.
          done.applied.push(...createdChanges)
          const link = container.resolve(ContainerRegistrationKeys.LINK)
          await link.create(
            createdChanges.map((c) => ({
              [Modules.PRODUCT]: { product_id: c.product_id },
              [STRAIN_MODULE]: { strain_profile_id: c.strain_profile_id },
            }))
          )
          applied.push(...createdChanges)
        }
      } catch (error) {
        await undoChanges(container, done.applied)
        throw error
      }

      return { applied, unchanged }
    }
    const result = await withFeelingsWriteLock(container, apply)
    return new StepResponse<ApplyLabChangesResult, Compensation>(result, { applied: result.applied })
  },
  async (compensation, { container }) => {
    if (compensation?.applied.length) {
      await undoChanges(container, compensation.applied)
    }
  }
)

// Unconditional undo used by workflow compensation: the values are known to be
// the ones this workflow just wrote. (Rolling back an old import goes through
// planRollback, which checks for later edits first.)
export async function undoChanges(
  container: { resolve: (key: string) => unknown },
  applied: AppliedChange[]
) {
  const service = strainService(container)
  const link = container.resolve(ContainerRegistrationKeys.LINK) as {
    dismiss: (data: unknown) => Promise<unknown>
  }
  const restores: Array<Record<string, unknown>> = []
  for (const change of applied) {
    if (!change.strain_profile_id) {
      continue
    }
    if (change.created) {
      await link
        .dismiss([
          {
            [Modules.PRODUCT]: { product_id: change.product_id },
            [STRAIN_MODULE]: { strain_profile_id: change.strain_profile_id },
          },
        ])
        .catch(() => undefined)
      await service.deleteStrainProfiles([change.strain_profile_id]).catch(() => undefined)
    } else {
      restores.push({
        id: change.strain_profile_id,
        ...toDbValues(change.before as Record<string, LabValue | string | null>),
      })
    }
  }
  if (restores.length > 0) {
    await service.updateStrainProfiles(restores as never)
  }
}
