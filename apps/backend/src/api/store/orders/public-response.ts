import type { MedusaNextFunction, MedusaRequest, MedusaResponse } from "@medusajs/framework/http"

// Core getOrderDetailWorkflow adds fulfillments.* even for fields=id. Apply this at
// serialization too, across list/detail, transfer and native cart completion responses.
const FULFILLMENT_FIELDS = ["id", "created_at", "updated_at", "packed_at", "shipped_at", "delivered_at", "canceled_at", "requires_shipping"]
const ITEM_FIELDS = ["id", "line_item_id", "title", "sku", "barcode", "quantity"]

const isScalar = (value: unknown) => value === null || ["string", "number", "boolean"].includes(typeof value) || value instanceof Date

// Decimal values (Medusa BigNumber) are objects with toJSON; keep them as plain numbers.
function scalarOf(value: unknown): { ok: boolean; value?: unknown } {
  if (isScalar(value)) return { ok: true, value }
  if (value && typeof value === "object" && typeof (value as { toJSON?: unknown }).toJSON === "function") {
    const plain = (value as { toJSON: () => unknown }).toJSON()
    if (plain === null || typeof plain === "number" || typeof plain === "string") return { ok: true, value: plain }
  }
  if (value && typeof value === "object" && typeof (value as { numeric?: unknown }).numeric === "number") {
    return { ok: true, value: (value as { numeric: number }).numeric }
  }
  return { ok: false }
}

function pickScalars(row: Record<string, unknown>, fields: string[]) {
  const picked: Record<string, unknown> = {}
  for (const key of fields) {
    if (!(key in row)) continue
    const scalar = scalarOf(row[key])
    if (scalar.ok) picked[key] = scalar.value
  }
  return picked
}

function publicFulfillment(value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null
  const row = value as Record<string, unknown>
  const projected = pickScalars(row, FULFILLMENT_FIELDS)
  if (Array.isArray(row.items)) {
    projected.items = row.items.filter((item) => item && typeof item === "object").map((item) => pickScalars(item, ITEM_FIELDS))
  }
  return projected
}

function publicOrderBody(value: unknown): unknown {
  if (Array.isArray(value)) {
    const items = value.map(publicOrderBody)
    return items.some((item, index) => item !== value[index]) ? items : value
  }
  if (!value || typeof value !== "object" || value instanceof Date) return value
  // Preserve framework scalar objects (for example decimal values with toJSON).
  // Clone only ancestors of a fulfillment relation that actually changes.
  const entries = Object.entries(value).map(([key, item]) => [
    key, key === "fulfillments" ? (Array.isArray(item) ? item.map(publicFulfillment) : null) : publicOrderBody(item),
  ])
  return entries.some(([key, item]) => item !== (value as Record<string, unknown>)[key as string])
    ? Object.fromEntries(entries) : value
}

export function publicOrderResponse(_req: MedusaRequest, res: MedusaResponse, next: MedusaNextFunction) {
  const json = res.json.bind(res)
  res.json = (body) => json(publicOrderBody(body))
  next()
}
