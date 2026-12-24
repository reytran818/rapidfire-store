import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import type { ListingReview } from "../../../workflows/listing/review"
import type { GenerationRow } from "../../../workflows/listing/shared"

// What the admin sees of a generation. The raw model output stays in the
// log; the review is rebuilt from it (src/workflows/listing/review.ts).

function iso(value: Date | string | null | undefined): string | null {
  if (!value) return null
  const date = value instanceof Date ? value : new Date(value)
  return Number.isNaN(date.getTime()) ? null : date.toISOString()
}

export async function userEmails(container: MedusaContainer, ids: Array<string | null>): Promise<Map<string, string>> {
  const unique = [...new Set(ids.filter((v): v is string => Boolean(v)))]
  if (!unique.length) return new Map()
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const { data } = (await query.graph({ entity: "user", fields: ["id", "email"], filters: { id: unique } }).catch(() => ({
    data: [],
  }))) as unknown as { data: Array<{ id: string; email: string }> }
  return new Map(data.map((u) => [u.id, u.email]))
}

// A short name for lists: the printed strain or product name, if any.
function labelOf(output: unknown): string | null {
  const o = output as { strain_name?: { found?: boolean; value?: string }; product_name?: { found?: boolean; value?: string } } | null
  const pick = (f?: { found?: boolean; value?: string }) => (f?.found && f.value ? f.value.slice(0, 120) : null)
  return pick(o?.strain_name) ?? pick(o?.product_name)
}

export function serializeGeneration(row: GenerationRow, emails: Map<string, string> = new Map()) {
  return {
    id: row.id,
    label: row.kind === "draft" ? labelOf(row.output) : null,
    kind: row.kind,
    status: row.status,
    created_at: iso(row.created_at),
    created_by_email: row.created_by ? emails.get(row.created_by) ?? null : null,
    product_id: row.product_id,
    batch_id: row.batch_id,
    images: (row.images ?? []).map((img, i) => ({
      index: i + 1,
      file_id: img.file_id,
      url: img.url,
      file_name: img.file_name,
      sha256_sent: img.sha256_sent ?? null,
    })),
    model: row.model,
    served_model: row.served_model,
    prompt_version: row.prompt_version,
    request_id: row.request_id,
    usage: {
      input_tokens: row.input_tokens,
      output_tokens: row.output_tokens,
      cache_read_input_tokens: row.cache_read_input_tokens,
      cost_usd: row.cost_usd,
      price_table_date: row.price_table_date,
    },
    error: row.error ? { code: row.error_code, message: row.error, refusal_category: row.refusal_category } : null,
    applied: row.applied_at
      ? {
          at: iso(row.applied_at),
          by_email: row.applied_by ? emails.get(row.applied_by) ?? null : null,
          product_id: row.applied_product_id,
          action: row.applied_action,
        }
      : null,
    warnings_reviewed_at: iso(row.warnings_reviewed_at),
  }
}

export function serializeReview(review: ListingReview) {
  const { draft, existing } = review
  return {
    facts: draft.facts,
    proposal: draft.proposal,
    description: {
      text: draft.description.text,
      removed: draft.description.removed,
      violations: draft.description.violations,
      fallback_used: draft.description.fallback_used,
    },
    subtitle: {
      text: draft.subtitle.text,
      removed: draft.subtitle.removed,
      violations: draft.subtitle.violations,
      fallback_used: draft.subtitle.fallback_used,
    },
    alt_texts: draft.alt_texts,
    attributes: draft.attributes,
    lab_suggestions: draft.lab_suggestions,
    warnings: draft.warnings,
    notes: draft.notes,
    title_violations: draft.title_violations,
    is_product_packaging: review.read.is_product_packaging,
    duplicates: review.duplicates,
    existing: existing
      ? {
          id: existing.id,
          title: existing.title,
          handle: existing.handle,
          status: existing.status,
          description: existing.description,
          subtitle: existing.subtitle,
          description_source:
            typeof existing.metadata?.description_source === "string" ? existing.metadata.description_source : null,
          image_count: existing.images.length,
          brand: existing.brand,
          strain_type: existing.strain_type,
        }
      : null,
    catalog: {
      categories: review.vocab.categories,
      brands: review.vocab.brands,
    },
  }
}
