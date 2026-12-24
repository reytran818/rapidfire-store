import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { startListingGeneration } from "../../../../workflows/listing/generate-listing"
import { listingService, loadGeneration, type GenerationRow } from "../../../../workflows/listing/shared"
import { serializeGeneration, userEmails } from "../serialize"
import { actorId, GenerateSchema, ListQuerySchema, parseOrThrow } from "../validators"

// GET /admin/listing-assistant/generations: the log (newest first).
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const query = parseOrThrow(ListQuerySchema, req.query)
  const filters: Record<string, unknown> = {}
  if (query.batch_id) filters.batch_id = query.batch_id
  if (query.kind) filters.kind = query.kind
  if (query.status) filters.status = query.status
  if (query.new_products) {
    filters.product_id = null
    filters.kind = "draft"
  }
  const [rows, count] = (await listingService(req.scope).listAndCountListingGenerations(filters, {
    order: { created_at: "DESC" },
    skip: query.offset,
    take: query.limit,
  })) as unknown as [GenerationRow[], number]
  const emails = await userEmails(req.scope, rows.flatMap((r) => [r.created_by, r.applied_by]))
  res.json({ generations: rows.map((r) => serializeGeneration(r, emails)), count, offset: query.offset, limit: query.limit })
}

// POST /admin/listing-assistant/generations {photos, product_id?, batch_id?, idempotency_key?}
// Starts drafting the listing for ONE product's photos and answers at once
// (202) with the "running" generation; the two model calls run in the
// background (they take longer than Cloudflare's 100 s limit) and the admin
// polls GET .../generations/:id for the review. A retry with the same
// idempotency_key returns the same generation instead of paying again.
// Nothing is written to any product.
export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const body = parseOrThrow(GenerateSchema, req.body)
  const started = await startListingGeneration(req.scope, {
    photos: body.photos,
    product_id: body.product_id ?? null,
    batch_id: body.batch_id ?? null,
    actor_id: actorId(req),
    idempotency_key: body.idempotency_key ?? null,
  })
  const row = await loadGeneration(req.scope, started.id)
  res.status(202).json({ generation: serializeGeneration(row), created: started.created })
}
