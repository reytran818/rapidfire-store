import type { MedusaContainer } from "@medusajs/framework/types"
import { MedusaError } from "@medusajs/framework/utils"
import { suggestProducts, type MatchSuggestion } from "../../lib/ai/coa/matching"
import { knownLabDomains, type ProductContext } from "../../lib/ai/coa/mapping"
import { normaliseOutput, type CoaExtraction } from "../../lib/ai/coa/normalise"
import { buildPreview, type CoaPreview } from "../../lib/ai/coa/preview"
import { CoaOutputSchema } from "../../lib/ai/coa/schema"
import { detectProductKind } from "../../lib/lab-data/product-kind"
import { STRAIN_MODULE } from "../../modules/strain"
import type StrainModuleService from "../../modules/strain/service"
import { loadProducts, type LoadedProduct } from "./load-products"

// Read-only helpers shared by the COA reader's routes and workflows. Nothing
// in this file writes.

export type CoaRow = {
  id: string
  status: "running" | "succeeded" | "failed" | "applied"
  created_by: string | null
  product_id: string | null
  idempotency_key?: string | null
  file_id: string
  file_name: string
  file_url: string | null
  media_type: string | null
  file_size: number | null
  file_sha256: string | null
  model: string
  served_model: string | null
  prompt_version: string
  request_id: string | null
  stop_reason: string | null
  refusal_category: string | null
  input_tokens: number
  output_tokens: number
  cache_creation_input_tokens: number
  cache_read_input_tokens: number
  usage: unknown
  cost_usd: number
  reserved_usd: number
  price_table_date: string | null
  output: unknown
  error_code: string | null
  error: string | null
  applied_by: string | null
  applied_at: Date | string | null
  applied_product_id: string | null
  applied_changes: unknown
  created_at: Date | string
  updated_at?: Date | string
}

export function strainService(container: { resolve: (key: string) => unknown }): StrainModuleService {
  return container.resolve(STRAIN_MODULE) as StrainModuleService
}

export async function loadCoaRow(container: MedusaContainer, id: string): Promise<CoaRow> {
  const [row] = (await strainService(container).listCoaExtractions({ id }, { take: 1 })) as unknown as CoaRow[]
  if (!row) {
    throw new MedusaError(MedusaError.Types.NOT_FOUND, `Certificate reading ${id} was not found`)
  }
  return row
}

// The stored output is re-checked against the schema before use, so a row
// edited in the database cannot smuggle in a malformed value.
export function rowExtraction(row: Pick<CoaRow, "output">): CoaExtraction | null {
  if (!row.output) {
    return null
  }
  const parsed = CoaOutputSchema.safeParse(row.output)
  return parsed.success ? normaliseOutput(parsed.data) : null
}

export function batchIdsOf(product: LoadedProduct): string[] {
  const ids = [product.state.lab_batch_id, product.profile?.batch_id]
    .map((v) => (typeof v === "string" ? v.trim() : ""))
    .filter(Boolean)
  return [...new Set(ids)]
}

export function toProductContext(product: LoadedProduct): ProductContext {
  return {
    id: product.id,
    title: product.title,
    handle: product.handle,
    kind: detectProductKind({ categories: product.categories, productType: product.product_type }),
    state: product.state,
    batch_ids: batchIdsOf(product),
  }
}

export async function loadProductContext(
  container: MedusaContainer,
  productId: string
): Promise<{ product: LoadedProduct; context: ProductContext }> {
  const [product] = await loadProducts(container, [productId])
  if (!product) {
    throw new MedusaError(MedusaError.Types.NOT_FOUND, `Product ${productId} was not found`)
  }
  return { product, context: toProductContext(product) }
}

export async function previewForRow(
  container: MedusaContainer,
  row: CoaRow,
  productId: string | null,
  now?: Date
): Promise<CoaPreview | null> {
  const extraction = rowExtraction(row)
  if (!extraction) {
    return null
  }
  const context = productId ? (await loadProductContext(container, productId)).context : null
  return buildPreview(extraction, context, { now, stored_file_url: row.file_url, known_lab_domains: knownLabDomains() })
}

export async function suggestionsForRow(
  container: MedusaContainer,
  row: CoaRow
): Promise<MatchSuggestion[]> {
  const extraction = rowExtraction(row)
  if (!extraction || !extraction.is_coa) {
    return []
  }
  const products = await loadProducts(container)
  return suggestProducts(
    extraction,
    products.map((p) => ({ id: p.id, title: p.title, handle: p.handle, batch_ids: batchIdsOf(p) }))
  )
}
