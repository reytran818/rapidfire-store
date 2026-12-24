import { model } from "@medusajs/framework/utils"

// One row per AI call made by the listing assistant (a product draft from
// photos, or a bulk photo-grouping scan). It is the audit trail behind every
// description, subtitle and alt text the assistant proposed: who asked, the
// photos (hashes), the model, request ids, tokens, cost, and the raw
// structured output. Rows are never deleted by the app; the monthly budget
// and per-admin rate limit are computed from them.
// Logic: src/lib/ai/listing, workflows: src/workflows/listing.
const ListingGeneration = model.define("listing_generation", {
  id: model.id({ prefix: "lgen" }).primaryKey(),
  // draft: photos of one product -> facts + copy. group: one bulk label scan
  // call (up to 40 photos). group_run: one bulk "sort these photos" request,
  // run in the background; its output is the grouping and its scan calls are
  // separate "group" rows (it costs nothing itself and is not a call).
  kind: model.enum(["draft", "group", "group_run", "feelings"]).default("draft"),
  // running: reserved, call in flight. succeeded: draft stored, nothing saved.
  // failed: no usable output. applied: staff saved it to a product (created a
  // draft product or updated an existing one). discarded: staff threw it away.
  status: model.enum(["running", "succeeded", "failed", "applied", "discarded"]),
  created_by: model.text().nullable(),
  // Existing product the widget was opened from; null on the new-product page.
  product_id: model.text().nullable(),
  // Bulk upload this draft belongs to (client-generated id), for the queue.
  batch_id: model.text().nullable(),
  // Client-supplied key for one "generate" request. A retry with the same key
  // (per admin) returns this row instead of paying for a second generation.
  idempotency_key: model.text().nullable(),

  // [{ file_id, url, file_name, sha256_original, sha256_sent, width, height,
  //    bytes_sent, media_type_original }] in the order sent to the model.
  images: model.json().nullable(),
  image_count: model.number().default(0),

  model: model.text(),
  served_model: model.text().nullable(),
  prompt_version: model.text(),
  // Extraction (vision) call, then the copy-writing (text only) call.
  request_id: model.text().nullable(),
  write_request_id: model.text().nullable(),
  stop_reason: model.text().nullable(),
  refusal_category: model.text().nullable(),

  // Token usage summed over every call and attempt.
  input_tokens: model.number().default(0),
  output_tokens: model.number().default(0),
  cache_creation_input_tokens: model.number().default(0),
  cache_read_input_tokens: model.number().default(0),
  // Raw usage objects per call ({ extract, write } or { group }).
  usage: model.json().nullable(),
  cost_usd: model.float().default(0),
  // Worst-case cost held against the monthly budget while the call runs.
  reserved_usd: model.float().default(0),
  price_table_date: model.text().nullable(),

  // The structured outputs exactly as the model returned them.
  output: model.json().nullable(),
  write_output: model.json().nullable(),
  // What the deterministic checks did with the copy (removed sentences,
  // violations) and the photo warnings, as shown to staff.
  compliance: model.json().nullable(),
  error_code: model.text().nullable(),
  error: model.text().nullable(),

  applied_by: model.text().nullable(),
  applied_at: model.dateTime().nullable(),
  applied_product_id: model.text().nullable(),
  // "created_draft" | "updated_existing"
  applied_action: model.text().nullable(),
  // [{ field, before, after }] as written.
  applied_changes: model.json().nullable(),
  // Staff confirmed they reviewed the photo compliance warnings.
  warnings_reviewed_by: model.text().nullable(),
  warnings_reviewed_at: model.dateTime().nullable(),
}).indexes([
  { on: ["created_at"] },
  { on: ["product_id"] },
  { on: ["applied_product_id"] },
  { on: ["created_by", "idempotency_key"] },
])

export default ListingGeneration
