import { model } from "@medusajs/framework/utils"

// One row per AI read of a lab certificate (COA). It is the audit trail that
// ties every value saved with data_source "coa_ai" back to the file, the model
// that read it, what it cost and exactly what it returned. Rows are never
// deleted by the app. Logic: src/lib/ai/coa, workflows/lab-data/coa-*.
const CoaExtraction = model.define("coa_extraction", {
  id: model.id({ prefix: "coaext" }).primaryKey(),
  // running: reserved, call in flight. succeeded: output stored, nothing saved.
  // failed: no usable output (refusal, max_tokens, bad file, API error).
  // applied: staff saved selected values to a product.
  status: model.enum(["running", "succeeded", "failed", "applied"]),
  created_by: model.text().nullable(),
  // Product the reader was opened from (single mode); null in bulk mode.
  product_id: model.text().nullable(),
  // Client-supplied key for one "read this certificate" request. A retry
  // with the same key (per admin) returns this row instead of paying for a
  // second read.
  idempotency_key: model.text().nullable(),

  // The uploaded certificate in Medusa's File module.
  file_id: model.text(),
  file_name: model.text(),
  file_url: model.text().nullable(),
  media_type: model.text().nullable(),
  file_size: model.number().nullable(),
  file_sha256: model.text().nullable(),

  // Model requested, model that produced the answer (differs after a
  // server-side refusal fallback), prompt version and API request id.
  model: model.text(),
  served_model: model.text().nullable(),
  prompt_version: model.text(),
  request_id: model.text().nullable(),
  stop_reason: model.text().nullable(),
  refusal_category: model.text().nullable(),

  // Token usage summed over every attempt (usage.iterations when present).
  input_tokens: model.number().default(0),
  output_tokens: model.number().default(0),
  cache_creation_input_tokens: model.number().default(0),
  cache_read_input_tokens: model.number().default(0),
  // Raw usage object from the API, for audits.
  usage: model.json().nullable(),
  // Estimated cost in USD from usage x the price table (src/lib/ai/coa/pricing.ts).
  cost_usd: model.float().default(0),
  // Worst-case cost held against the monthly budget while the call runs.
  reserved_usd: model.float().default(0),
  price_table_date: model.text().nullable(),

  // The structured output exactly as the model returned it (schema-valid JSON).
  output: model.json().nullable(),
  error_code: model.text().nullable(),
  error: model.text().nullable(),

  applied_by: model.text().nullable(),
  applied_at: model.dateTime().nullable(),
  applied_product_id: model.text().nullable(),
  // [{ field, before, after }] as written by the apply workflow.
  applied_changes: model.json().nullable(),
}).indexes([{ on: ["created_by", "idempotency_key"] }])

export default CoaExtraction
