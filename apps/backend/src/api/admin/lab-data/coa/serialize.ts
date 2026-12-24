import { Modules } from "@medusajs/framework/utils"
import { rowExtraction, type CoaRow } from "../../../../workflows/lab-data/coa-shared"

function iso(value: Date | string | null | undefined): string | null {
  if (!value) {
    return null
  }
  const date = value instanceof Date ? value : new Date(value)
  return Number.isNaN(date.getTime()) ? null : date.toISOString()
}

// What the admin sees of a reading. `extraction` is the normalised reading
// (values as printed, pages, confidence); the raw model output stays in the
// database for audits.
export function serializeCoaRow(row: CoaRow, emails: Map<string, string> = new Map(), withExtraction = true) {
  return {
    id: row.id,
    status: row.status,
    created_at: iso(row.created_at),
    created_by_email: row.created_by ? (emails.get(row.created_by) ?? null) : null,
    product_id: row.product_id,
    file: {
      id: row.file_id,
      name: row.file_name,
      url: row.file_url,
      media_type: row.media_type,
      size: row.file_size,
    },
    model: row.model,
    served_model: row.served_model,
    prompt_version: row.prompt_version,
    usage: {
      input_tokens: row.input_tokens,
      output_tokens: row.output_tokens,
      cache_creation_input_tokens: row.cache_creation_input_tokens,
      cache_read_input_tokens: row.cache_read_input_tokens,
      cost_usd: row.cost_usd,
      price_table_date: row.price_table_date,
    },
    error: row.error ? { code: row.error_code, message: row.error, refusal_category: row.refusal_category } : null,
    applied: row.applied_at
      ? {
          at: iso(row.applied_at),
          by_email: row.applied_by ? (emails.get(row.applied_by) ?? null) : null,
          product_id: row.applied_product_id,
        }
      : null,
    extraction: withExtraction ? rowExtraction(row) : undefined,
  }
}

export async function userEmails(
  scope: { resolve: (key: string) => unknown },
  ids: Array<string | null | undefined>
): Promise<Map<string, string>> {
  const unique = [...new Set(ids.filter((v): v is string => !!v))]
  if (!unique.length) {
    return new Map()
  }
  const userModule = scope.resolve(Modules.USER) as {
    listUsers: (filters: unknown, config: unknown) => Promise<Array<{ id: string; email: string }>>
  }
  const users = await userModule.listUsers({ id: unique }, { select: ["id", "email"] })
  return new Map(users.map((u) => [u.id, u.email]))
}
