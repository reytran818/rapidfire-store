import { readAllPages } from "../../../lib/catalog-health/paging"
import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"
import type { ZodType } from "@medusajs/framework/zod"
import { isCertificateBackedLab } from "../../../lib/catalog-health/rules"
import { coaAgeDays, effectsNote, effectsSourceOf, isPlaceholderPotency } from "../../../lib/lab-data/agent-signals"
import { computeCompleteness } from "../../../lib/lab-data/completeness"
import { detectProductKind } from "../../../lib/lab-data/product-kind"
import { strainService } from "../../../workflows/lab-data/coa-shared"
import type { LoadedProduct } from "../../../workflows/lab-data/load-products"

export function parseOrThrow<T>(schema: ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value)
  if (!result.success) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      result.error.issues
        .map((issue) => `${issue.path.join(".") || "body"}: ${issue.message}`)
        .join("; ")
    )
  }
  return result.data
}

export function actorId(req: AuthenticatedMedusaRequest): string | null {
  return req.auth_context?.actor_id ?? null
}

// Product ids that have a certificate reading applied to them (one query for the whole page).
export async function appliedCoaProductIds(
  scope: { resolve: (key: string) => unknown },
  productIds: string[]
): Promise<Set<string>> {
  if (productIds.length === 0) {
    return new Set()
  }
  const service = strainService(scope)
  const rows = await readAllPages(
    async (skip, take) =>
      (await service.listCoaExtractions(
        { status: "applied", applied_product_id: productIds },
        { select: ["id", "applied_product_id"], order: { id: "ASC" }, skip, take }
      )) as unknown as Array<{ applied_product_id: string | null }>
  )
  return new Set(rows.map((r) => r.applied_product_id).filter((id): id is string => !!id))
}

export function serializeProduct(product: LoadedProduct, options: { appliedCoa?: ReadonlySet<string>; now?: Date } = {}) {
  const kind = detectProductKind({
    categories: product.categories,
    productType: product.product_type,
  })
  // The certificate rule every surface shares (lib/catalog-health/rules): certificate backing AND a potency number.
  const coaBacked = isCertificateBackedLab({ ...product.state, ...product.meta }, options.appliedCoa?.has(product.id) ?? false)
  return {
    product_id: product.id,
    handle: product.handle,
    title: product.title,
    thumbnail: product.thumbnail,
    status: product.status,
    created_at: product.created_at,
    // Units available at the warehouse (one count per inventory item), null when stock is not tracked.
    available_total: product.available_total,
    // cutout | original | none: the studio photo the product shows (read-only; set by the studio script).
    photo_state: product.photo_state,
    legacy_id: product.legacy_id,
    skus: product.skus.slice(0, 3),
    sku_count: product.skus.length,
    categories: product.categories,
    product_type: product.product_type,
    expected_unit: kind.kind,
    expected_unit_reason: kind.reason,
    profile_id: product.profile_id,
    lab: product.state,
    // effects_source is always present (default staff) so an absent value is never ambiguous.
    lab_meta: { ...product.meta, effects_source: effectsSourceOf(product.meta) },
    // Only when true may a draft call this product's numbers certified (see CLAUDE.md "Lab data").
    coa_backed: coaBacked,
    coa_age_days: coaAgeDays(typeof product.state.lab_tested_at === "string" ? product.state.lab_tested_at : null, options.now),
    // OD2 is pending: require certificate backing and explicit staff provenance, never the display fallback.
    // Feelings remain staff descriptions, not certificate findings or health claims.
    effects_ok_to_quote: coaBacked && product.meta.effects_source === "staff" && Array.isArray(product.state.effects) && product.state.effects.some((effect) => effect.trim().length > 0),
    // True when `lab` carries the 0 the old import wrote (not a measured value): never quote it.
    placeholder_potency: isPlaceholderPotency(product.state, product.meta),
    effects_note: effectsNote(effectsSourceOf(product.meta)),
    completeness: computeCompleteness({ ...product.state, ...product.meta }, kind, { coaBacked }),
  }
}

export type SerializedProduct = ReturnType<typeof serializeProduct>

export function sendIssues(
  res: MedusaResponse,
  message: string,
  errors: unknown[],
  warnings: unknown[]
) {
  res.status(400).json({ type: "invalid_data", message, errors, warnings })
}
