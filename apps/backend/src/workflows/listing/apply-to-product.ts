import {
  createStep,
  createWorkflow,
  StepResponse,
  transform,
  when,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk"
import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, MedusaError, Modules } from "@medusajs/framework/utils"
import { updateProductsWorkflow } from "@medusajs/medusa/core-flows"
import { buildExistingUpdate, type ExistingSelections, type ExistingUpdate } from "../../lib/ai/listing/apply"
import { toMedusaHandle } from "../../lib/ai/listing/catalog"
import { catalogNames } from "../../lib/ai/listing/draft"
import { withFeelingsWriteLock } from "../../lib/ai/feelings/write-guard"
import { STRAIN_MODULE } from "../../modules/strain"
import { checkStaffTexts, markListingGenerationAppliedStep, type CheckedTexts } from "./create-draft-product"
import { reviewForRow } from "./review"
import { loadGeneration, strainService, type GenerationRow } from "./shared"

// The product-page widget: save the ticked parts of a reviewed draft to an
// EXISTING product. Copy follows the human-edit protection in
// lib/ai/listing/apply.ts (a human-written or since-edited description is
// never replaced unless staff explicitly choose to); attributes are only the
// ticked ones (brand, strain type, format, tier, net weight, pack size; never
// effects); new photos go to the gallery with their alt text in the image
// metadata. Lab data is never written here.

export type ApplyToProductRequest = {
  generation_id: string
  product_id: string
  actor_id: string | null
  description: string | null
  subtitle: string | null
  overwrite_human_copy: boolean
  attributes: ExistingSelections["attributes"]
  add_images: Array<{ file_id: string; alt_text: string | null }>
  acknowledge_flags: boolean
}

type PreparedApply = ExistingUpdate & {
  product_id: string
  profile_id: string | null
  violations: CheckedTexts["violations"]
}

export async function prepareApply(
  container: MedusaContainer,
  input: ApplyToProductRequest,
  row: GenerationRow
): Promise<PreparedApply> {
  if (row.kind !== "draft" || row.status !== "succeeded") {
    throw new MedusaError(
      MedusaError.Types.NOT_ALLOWED,
      row.status === "applied" ? "This draft was already saved." : "This draft cannot be saved (it failed or was discarded)."
    )
  }
  const review = await reviewForRow(container, row, input.product_id)
  if (!review?.existing) {
    throw new MedusaError(MedusaError.Types.NOT_FOUND, "The product or the stored reading was not found.")
  }
  const existing = review.existing
  if (input.attributes.brand && toMedusaHandle(input.attributes.brand) !== input.attributes.brand) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "The brand must be a slug (lowercase letters, numbers and dashes).")
  }
  const photos = new Map((row.images ?? []).map((img, i) => [img.file_id, { ...img, index: i + 1 }]))
  for (const img of input.add_images) {
    if (!photos.has(img.file_id)) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, "A gallery photo is not one of this draft's photos.")
    }
  }
  const checked = checkStaffTexts({
    facts: review.draft.writer_facts,
    extra_facts: { current_sizes: existing.size_labels },
    names: catalogNames(
      {
        brand: existing.brand?.name ?? null,
        category: existing.category?.name ?? null,
        tier_label: existing.category
          ? review.vocab.categories.find((c) => c.id === existing.category?.id)?.tiers.find((t) => t.slug === existing.tier)?.name ?? null
          : null,
      },
      review.vocab
    ),
    // The product's current title is not changed here: it is only masked
    // (once) when it passes its own check.
    title: { text: existing.title, saved: false },
    strain_type: input.attributes.strain_type ?? existing.strain_type,
    description: input.description,
    subtitle: input.subtitle,
    alts: input.add_images.filter((i) => i.alt_text).map((i) => ({ key: i.file_id, text: i.alt_text as string })),
    acknowledge_flags: input.acknowledge_flags,
  })
  const draftAlt = (fileId: string) =>
    review.draft.alt_texts.find((a) => a.image === photos.get(fileId)?.index)?.text ?? ""
  const update = buildExistingUpdate(
    existing,
    {
      description: input.description === null ? null : { text: checked.description, drafted: review.draft.description.text },
      subtitle: input.subtitle === null || !checked.subtitle ? null : { text: checked.subtitle, drafted: review.draft.subtitle.text },
      overwrite_human_copy: input.overwrite_human_copy,
      attributes: input.attributes,
      add_images: input.add_images.map((img) => ({
        url: photos.get(img.file_id)!.url as string,
        alt: checked.alts.has(img.file_id) ? { text: checked.alts.get(img.file_id) as string, drafted: draftAlt(img.file_id) } : null,
      })),
    },
    new Date().toISOString()
  )
  return { ...update, product_id: existing.id, profile_id: existing.profile_id, violations: checked.violations }
}

export const validateListingApplyStep = createStep(
  "validate-listing-apply",
  async (input: ApplyToProductRequest, { container }) => {
    const row = await loadGeneration(container, input.generation_id)
    if (row.product_id && row.product_id !== input.product_id) {
      throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "This draft was made for a different product.")
    }
    return new StepResponse(await prepareApply(container, input, row))
  }
)

type StrainUndo = { profile_id: string; before: Record<string, unknown> | null; created: boolean; product_id: string }

export const updateListingStrainProfileStep = createStep(
  "update-listing-strain-profile",
  async (input: { product_id: string; profile_id: string | null; strain: Record<string, unknown> | null }, { container }) => {
    const strain = input.strain
    if (!strain) {
      return new StepResponse(null, null as StrainUndo | null)
    }
    const outcome = await withFeelingsWriteLock(container, async () => {
      const service = strainService(container)
      if (input.profile_id) {
        const [current] = (await service.listStrainProfiles({ id: input.profile_id }, { take: 1 })) as unknown as Array<Record<string, unknown>>
        const before = Object.fromEntries(Object.keys(strain).map((k) => [k, current?.[k] ?? null]))
        await service.updateStrainProfiles({ id: input.profile_id, ...strain } as never)
        return { profile_id: input.profile_id, compensation: { profile_id: input.profile_id, before, created: false, product_id: input.product_id } }
      }
      const profile = (await service.createStrainProfiles(strain as never)) as unknown as { id: string }
      await container.resolve(ContainerRegistrationKeys.LINK).create({
        [Modules.PRODUCT]: { product_id: input.product_id },
        [STRAIN_MODULE]: { strain_profile_id: profile.id },
      })
      return { profile_id: profile.id, compensation: { profile_id: profile.id, before: null, created: true, product_id: input.product_id } }
    })
    return new StepResponse({ profile_id: outcome.profile_id }, outcome.compensation)
  },
  async (undo, { container }) => {
    if (!undo) return
    await withFeelingsWriteLock(container, async () => {
      const service = strainService(container)
      if (undo.created) {
        await container
          .resolve(ContainerRegistrationKeys.LINK)
          .dismiss({
            [Modules.PRODUCT]: { product_id: undo.product_id },
            [STRAIN_MODULE]: { strain_profile_id: undo.profile_id },
          })
          .catch(() => undefined)
        await service.deleteStrainProfiles(undo.profile_id)
      } else if (undo.before) {
        await service.updateStrainProfiles({ id: undo.profile_id, ...undo.before } as never)
      }
    })
  }
)

export const listingApplyToProductWorkflow = createWorkflow("listing-apply-to-product", (input: ApplyToProductRequest) => {
  const prepared = validateListingApplyStep(input)
  when({ prepared }, ({ prepared }) => prepared.product !== null).then(() => {
    const updateInput = transform({ prepared }, ({ prepared }) => ({
      selector: { id: prepared.product_id },
      update: prepared.product as Record<string, unknown>,
    }))
    updateProductsWorkflow.runAsStep({ input: updateInput as never })
  })
  const strainInput = transform({ prepared }, ({ prepared }) => ({
    product_id: prepared.product_id,
    profile_id: prepared.profile_id,
    strain: prepared.strain,
  }))
  updateListingStrainProfileStep(strainInput)
  const markInput = transform({ prepared, input }, ({ prepared, input }) => ({
    generation_id: input.generation_id,
    actor_id: input.actor_id,
    product_id: prepared.product_id,
    action: "updated_existing" as const,
    changes: { changes: prepared.changes, skipped: prepared.skipped },
    violations: prepared.violations,
  }))
  markListingGenerationAppliedStep(markInput)
  const result = transform({ prepared }, ({ prepared }) => ({
    product_id: prepared.product_id,
    changes: prepared.changes,
    skipped: prepared.skipped,
  }))
  return new WorkflowResponse(result)
})
