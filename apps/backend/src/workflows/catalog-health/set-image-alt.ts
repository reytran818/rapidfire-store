import { createStep, createWorkflow, StepResponse, WorkflowResponse } from "@medusajs/framework/workflows-sdk"
import type { MedusaContainer } from "@medusajs/framework/types"
import { MedusaError, Modules } from "@medusajs/framework/utils"
import { describeImages, planAltUpdates, type AltRequest, type AltUpdate, type ImageRow } from "../../lib/catalog-health/alt-text"
import { catalogNames } from "../../lib/ai/listing/draft"
import { loadCatalog } from "../listing/shared"
import { checkStaffTexts, ListingReviewError, manualWriterFacts } from "../listing/create-draft-product"

// Staff-typed alt text for a product's photos. The wording goes through the same compliance screen as other staff
// copy (blocks refuse, flags need acknowledging). Writes only image.metadata (alt, alt_source "staff", alt_hash).

export type SetImageAltInput = { product_id: string; images: AltRequest[]; acknowledge_flags: boolean }

type ProductImages = { productTitle: string; images: ImageRow[] }

async function productImages(container: MedusaContainer, productId: string): Promise<ProductImages> {
  const product = container.resolve(Modules.PRODUCT) as unknown as {
    retrieveProduct: (id: string, config: object) => Promise<{ title: string }>
    listProductImages: (filters: object, config: object) => Promise<ImageRow[]>
  }
  const found = await product.retrieveProduct(productId, { select: ["id", "title"] }).catch(() => null)
  if (!found) throw new MedusaError(MedusaError.Types.NOT_FOUND, "Product not found.")
  const images = await product.listProductImages({ product_id: productId }, { select: ["id", "url", "metadata"], take: 200 })
  return { productTitle: found.title, images }
}

export async function listProductImageAlts(container: MedusaContainer, productId: string) {
  return describeImages((await productImages(container, productId)).images)
}

export async function prepareImageAlts(container: MedusaContainer, input: SetImageAltInput): Promise<AltUpdate[]> {
  const { productTitle, images } = await productImages(container, input.product_id)
  let updates: AltUpdate[]
  try {
    updates = planAltUpdates(images, input.images)
  } catch (error) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, (error as Error).message)
  }
  const texts = updates.filter((u) => u.after).map((u) => ({ key: u.id, text: u.after as string }))
  if (texts.length) {
    const { vocab } = await loadCatalog(container)
    checkStaffTexts({
      facts: manualWriterFacts({ title: productTitle, brand: null, category: null, tier_label: null, strain_type: null, sizes: [] }),
      extra_facts: {},
      names: catalogNames({ brand: null, category: null, tier_label: null }, vocab),
      title: { text: productTitle, saved: false },
      strain_type: null,
      description: null,
      subtitle: null,
      alts: texts,
      acknowledge_flags: input.acknowledge_flags,
    })
  }
  return updates
}

export { ListingReviewError }

export const setImageAltStep = createStep(
  "set-image-alt",
  async (input: SetImageAltInput, { container }) => {
    const updates = await prepareImageAlts(container, input)
    if (!updates.length) return new StepResponse({ updated: 0 }, [] as Array<{ id: string; metadata: Record<string, unknown> | null }>)
    const { images } = await productImages(container, input.product_id)
    const before = updates.map((u) => ({ id: u.id, metadata: images.find((i) => i.id === u.id)?.metadata ?? null }))
    const service = container.resolve(Modules.PRODUCT) as unknown as { updateProductImages: (data: object[]) => Promise<unknown> }
    await service.updateProductImages(updates.map((u) => ({ id: u.id, metadata: u.metadata })))
    return new StepResponse({ updated: updates.length }, before)
  },
  async (before, { container }) => {
    if (!before?.length) return
    const service = container.resolve(Modules.PRODUCT) as unknown as { updateProductImages: (data: object[]) => Promise<unknown> }
    await service.updateProductImages(before.map((b) => ({ id: b.id, metadata: b.metadata ?? {} })))
  }
)

export const setImageAltWorkflow = createWorkflow("set-image-alt", (input: SetImageAltInput) => new WorkflowResponse(setImageAltStep(input)))
