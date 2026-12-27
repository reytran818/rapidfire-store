import { MedusaError } from "@medusajs/framework/utils"
import { createHash } from "node:crypto"
import { suppressionHash } from "../email/suppression-hash"
import { RECORD_LINK_FIELDS } from "./inventory"
import type { Row } from "./privacy"

type Scope = { resolve(key: string): any }

// Separate unique keys prevent one email suppression from replacing another customer's tombstone.
// Record and import markers contain digests, never original emails or legacy ids.
export function recordKey(id: string, kind = "record"): string {
  return `erased-${kind}:${createHash("sha256").update(`rapidfire-erasure-${kind}:${id}`).digest("hex")}`
}

export async function hasErasureKey(scope: Scope, keys: string[]): Promise<boolean> {
  if (!keys.length) return false
  try {
    const rows = await scope.resolve("emailLifecycle").listEmailSuppressions({ email: [...new Set(keys)] }, { take: 1, withDeleted: true })
    return rows.length > 0
  } catch {
    // A failed lookup is a server fault (monitoring must see it), not a client error; the text stays plain.
    throw new MedusaError(MedusaError.Types.UNEXPECTED_STATE, "We could not check whether these changes are allowed. Please try again.")
  }
}

export async function assertIngestionAllowed(scope: Scope, row: Row): Promise<void> {
  const keys: string[] = []
  const seen = new WeakSet<object>()
  const collect = (value: any) => {
    // ORM relationships can use scalar ids or arrays as well as *_id fields and nested objects.
    // Exact opaque-id matches are checked in every position; arbitrary relation names cannot hide them.
    if (typeof value === "string" && value) {
      keys.push(recordKey(value))
      // Eligibility values and ORM relation arrays can carry emails without an email-named field.
      if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim())) keys.push(suppressionHash(value))
      return
    }
    if (!value || typeof value !== "object" || seen.has(value)) return
    seen.add(value)
    for (const field of new Set([...RECORD_LINK_FIELDS, ...Object.keys(value).filter((field) => field.endsWith("_id"))])) {
      if (typeof value[field] === "string" && value[field]) keys.push(recordKey(value[field]))
    }
    for (const field of ["email", "contactEmail", "customer_email", "attribute_value", "to"]) if (typeof value[field] === "string" && value[field].trim()) keys.push(suppressionHash(value[field]))
    if (typeof value.entity_id === "string") {
      if (value.provider === "emailpass" || value.entity_type === "email") keys.push(suppressionHash(value.entity_id))
      if (typeof value.provider === "string") keys.push(recordKey(`${value.provider}:${value.entity_id}`, "auth-provider"))
    }
    for (const field of ["legacy_user_id", "userId"]) if (typeof value[field] === "string" && value[field]) keys.push(recordKey(value[field], "legacy-user"))
    if (typeof value.legacy_order_id === "string" && value.legacy_order_id) keys.push(recordKey(value.legacy_order_id, "legacy-order"))
    for (const nested of Object.values(value)) collect(nested)
  }
  collect(row)
  if (await hasErasureKey(scope, keys)) throw new MedusaError(MedusaError.Types.INVALID_DATA, "This customer data has been removed. Please start a new cart without the removed account.", "shopper_refusal")
}

// Importers call this before creating profiles, addresses, identities, orders or report-file copies.
export async function importRowIsErased(scope: Scope, row: Row, kind: "user" | "order" = "user"): Promise<boolean> {
  const keys: string[] = []
  for (const id of [row.legacy_user_id, row.userId, row.metadata?.legacy_user_id, ...(kind === "user" ? [row._id] : [])]) if (typeof id === "string" && id) keys.push(recordKey(id, "legacy-user"))
  for (const id of [row.legacy_order_id, row.metadata?.legacy_order_id, ...(kind === "order" ? [row._id] : [])]) if (typeof id === "string" && id) keys.push(recordKey(id, "legacy-order"))
  for (const email of [row.email, row.contactEmail]) if (typeof email === "string" && email.trim()) keys.push(suppressionHash(email))
  return hasErasureKey(scope, keys)
}
