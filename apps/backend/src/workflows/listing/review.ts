import type { MedusaContainer } from "@medusajs/framework/types"
import type { CatalogVocab } from "../../lib/ai/listing/catalog"
import {
  buildDraft,
  buildWriterFacts,
  catalogNames,
  proposeProduct,
  type ListingDraft,
  type WriterFacts,
} from "../../lib/ai/listing/draft"
import { photoWarnings, type PhotoWarning } from "../../lib/ai/listing/compliance"
import { findDuplicates, type CatalogEntry, type DuplicateCandidate } from "../../lib/ai/listing/duplicates"
import { normaliseExtraction, type ListingFactsRead } from "../../lib/ai/listing/normalise"
import { ListingCopySchema, ListingExtractionSchema } from "../../lib/ai/listing/schema"
import { loadCatalog, loadExistingProduct, type GenerationRow, type LoadedExisting } from "./shared"

// Rebuilds the review for a logged generation. Deterministic from the stored
// model outputs and the writer facts saved with them (so the compliance and
// number checks judge the copy against exactly what the writer was given),
// plus the live catalog (duplicates, categories, the product's current copy).
// Read-only.

export type ListingReview = {
  read: ListingFactsRead
  draft: ListingDraft
  duplicates: DuplicateCandidate[]
  existing: LoadedExisting | null
  vocab: CatalogVocab
  catalog: CatalogEntry[]
}

export async function reviewForRow(
  container: MedusaContainer,
  row: GenerationRow,
  productId: string | null = row.product_id
): Promise<ListingReview | null> {
  if (row.kind !== "draft" || !row.output) {
    return null
  }
  const parsed = ListingExtractionSchema.safeParse(row.output)
  if (!parsed.success) {
    return null
  }
  const read = normaliseExtraction(parsed.data, row.image_count || row.images?.length || 0)
  const { vocab, products } = await loadCatalog(container)
  const existing = productId ? await loadExistingProduct(container, productId, vocab).catch(() => null) : null
  const proposal = proposeProduct(read, vocab, new Set(products.map((p) => p.handle)))
  const stored = (row.compliance as { writer_facts?: WriterFacts } | null)?.writer_facts
  const facts = stored ?? buildWriterFacts({ read, proposal, vocab, existing })
  const copy = row.write_output ? ListingCopySchema.safeParse(row.write_output) : null
  const draft = buildDraft({
    read,
    proposal,
    facts,
    copy: copy?.success ? copy.data : null,
    existing,
    catalog_names: catalogNames(facts, vocab),
  })
  const duplicates = existing
    ? []
    : findDuplicates(
        { title: proposal.title, handle: proposal.base_handle, brand_slug: proposal.brand?.slug ?? null },
        products
      )
  return { read, draft, duplicates, existing, vocab, catalog: products }
}

export async function catalogFor(container: MedusaContainer) {
  return loadCatalog(container)
}

/** Photo warnings recomputed from the stored reading (never from a cache). */
export function warningsForRow(row: Pick<GenerationRow, "kind" | "output" | "image_count" | "images">): PhotoWarning[] {
  if (row.kind !== "draft" || !row.output) return []
  const parsed = ListingExtractionSchema.safeParse(row.output)
  return parsed.success ? photoWarnings(normaliseExtraction(parsed.data, row.image_count || row.images?.length || 0)) : []
}
