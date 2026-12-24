import { checkCopy } from "../ai/listing/compliance"

// What a shopper may see of a product's lab profile (store product responses). Pure: no Medusa, no database.
// Numbers and certificate details only when the product is certified (`lab_certified`, set by the lab writes
// from the certificate facts, see agent-signals.ts isCoaBacked). Imported free text only after the listing
// compliance screen. Feelings (`effects`) are not touched: they have their own provenance rules.

export const LAB_NUMBER_FIELDS = [
  "thc_percentage",
  "cbd_percentage",
  "total_cannabinoids_percentage",
  "potency_unit",
  "thc_mg_per_unit",
  "cbd_mg_per_unit",
  "thc_mg_total",
  "cbd_mg_total",
  "terpenes",
  "lab_name",
  "lab_tested_at",
  "coa_url",
] as const

export const FREE_TEXT_FIELDS = ["potency_profile", "consumption"] as const
export const FREE_TEXT_LIST_FIELDS = ["flavor_notes"] as const

/**
 * Plain text the shopper may read: no violation of any kind under the listing rules, with the model's strict
 * reading (any number must come from the facts, and there are none here). Anything else is dropped.
 */
export function screenFreeText(text: unknown): string | null {
  if (typeof text !== "string") return null
  const trimmed = text.trim()
  if (!trimmed) return null
  const violations = checkCopy(trimmed, "description", { facts: {}, names: [], source: "model" })
  return violations.length === 0 ? trimmed : null
}

type Profile = Record<string, unknown>

/** The lab view a shopper may see of one strain profile. Null in, null out. */
export function publicLabView(profile: Profile | null | undefined): Profile | null {
  if (!profile) return null
  const certified = profile.lab_certified === true
  const view: Profile = { ...profile, lab_certified: certified }
  for (const field of LAB_NUMBER_FIELDS) {
    if (!certified) view[field] = field === "terpenes" ? [] : null
  }
  for (const field of FREE_TEXT_FIELDS) {
    view[field] = screenFreeText(profile[field])
  }
  for (const field of FREE_TEXT_LIST_FIELDS) {
    const list = Array.isArray(profile[field]) ? (profile[field] as unknown[]) : []
    view[field] = list.map(screenFreeText).filter((item): item is string => item !== null)
  }
  return view
}

/** Applies the lab view to a store product response body (`products` list or one `product`). */
export function publicLabBody(body: unknown): unknown {
  if (!body || typeof body !== "object") return body
  const out = { ...(body as Record<string, unknown>) }
  const view = (product: unknown) => {
    if (!product || typeof product !== "object") return product
    const p = product as Record<string, unknown>
    if (!("strain_profile" in p)) return product
    return { ...p, strain_profile: publicLabView(p.strain_profile as Profile | null) }
  }
  if (Array.isArray(out.products)) out.products = out.products.map(view)
  if (out.product) out.product = view(out.product)
  return out
}
