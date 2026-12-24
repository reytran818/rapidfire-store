// What an admin request may have changed in stock, from its method, path and
// body alone (pure; the middleware in request-hooks.ts does the lookups).

export type RequestTargets = {
  item_ids: string[]
  order_id: string | null
  reservation_id: string | null
  return_id: string | null
  /** A reason that is certain from the route; otherwise the ledger works it out. */
  reason: "staff_edit" | null
}

const EMPTY: RequestTargets = { item_ids: [], order_id: null, reservation_id: null, return_id: null, reason: null }

function collect(value: unknown, into: Set<string>, depth = 0) {
  if (depth > 4 || value === null || typeof value !== "object") return
  if (Array.isArray(value)) {
    for (const v of value.slice(0, 500)) collect(v, into, depth + 1)
    return
  }
  const record = value as Record<string, unknown>
  const id = record.inventory_item_id
  if (typeof id === "string" && id.length < 80) into.add(id)
  for (const v of Object.values(record)) collect(v, into, depth + 1)
}

export function targetsFromRequest(method: string, path: string, body: unknown): RequestTargets {
  const m = method.toUpperCase()
  if (m !== "POST" && m !== "DELETE" && m !== "PUT") return EMPTY
  const parts = path.split("?")[0].split("/").filter(Boolean)
  if (parts[0] !== "admin") return EMPTY

  if (parts[1] === "inventory-items") {
    const ids = new Set<string>()
    if (parts[2] && parts[2] !== "location-levels" && parts[2] !== "export") ids.add(parts[2])
    collect(body, ids)
    return { ...EMPTY, item_ids: [...ids], reason: "staff_edit" }
  }
  if (parts[1] === "reservations") {
    const ids = new Set<string>()
    collect(body, ids)
    return { ...EMPTY, item_ids: [...ids], reservation_id: parts[2] ?? null }
  }
  if (parts[1] === "orders" && parts[2]) {
    return { ...EMPTY, order_id: parts[2] }
  }
  if (parts[1] === "returns" && parts[2]) {
    return { ...EMPTY, return_id: parts[2] }
  }
  return EMPTY
}
