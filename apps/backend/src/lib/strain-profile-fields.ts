import type { MedusaNextFunction, MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { publicLabBody } from "./lab-data/public-view"

// Store product routes accept `fields=*strain_profile` (the linked cannabis
// attributes). A wildcard would also return internal columns (updated_by,
// data_source, lab_updated_at, lab_batch_id, legacy_id, batch_id, ...), so the
// store middleware rewrites any request for the relation into this explicit
// list of public fields, and drops any other `strain_profile.<field>`.

export const PUBLIC_STRAIN_PROFILE_FIELDS = [
  "id",
  "strain_type",
  "lineage",
  "tier",
  "base",
  "subcategory",
  "thc_percentage",
  "cbd_percentage",
  "potency_unit",
  "thc_mg_per_unit",
  "cbd_mg_per_unit",
  "thc_mg_total",
  "cbd_mg_total",
  "total_cannabinoids_percentage",
  "effects",
  "effects_source",
  "terpenes",
  "flavor_notes",
  "brands",
  "brand_collaborators",
  "potency_profile",
  "consumption",
  "rating",
  "limited",
  "featured",
  "lab_name",
  "lab_tested_at",
  "coa_url",
  "lab_certified",
] as const

const PUBLIC = new Set<string>(PUBLIC_STRAIN_PROFILE_FIELDS)
const RELATION = "strain_profile"

function rewriteToken(token: string): string[] {
  const match = /^([+-]?)(\*?)(.*)$/.exec(token.trim())
  if (!match) {
    return []
  }
  const [, sign, , name] = match
  if (!name) {
    return []
  }
  if (name === RELATION || name === `${RELATION}.*`) {
    // Removing the relation is always fine; asking for it means the public fields only.
    return sign === "-" ? [token.trim()] : PUBLIC_STRAIN_PROFILE_FIELDS.map((f) => `${sign}${RELATION}.${f}`)
  }
  if (name.startsWith(`${RELATION}.`)) {
    const field = name.slice(RELATION.length + 1)
    if (sign === "-" || PUBLIC.has(field)) {
      return [`${sign}${RELATION}.${field}`]
    }
    return []
  }
  return [token.trim()]
}

/**
 * Rewrites a `fields` query value so strain_profile only ever yields public
 * fields. Everything that does not touch strain_profile is left as it was.
 */
export function rewriteStrainProfileFields<T extends string | string[] | undefined | unknown>(value: T): T | string {
  if (typeof value !== "string" && !Array.isArray(value)) {
    return value
  }
  const parts = (Array.isArray(value) ? value : [value])
    .filter((v): v is string => typeof v === "string")
    .flatMap((v) => v.split(","))
    .filter((t) => t.trim() !== "")
  if (!parts.some((t) => t.includes(RELATION))) {
    return value
  }
  return [...new Set(parts.flatMap(rewriteToken))].join(",")
}

/**
 * Store product routes: lets requests ask for the linked cannabis attributes
 * (`fields=*strain_profile`), rewritten to the public fields only.
 */
export function allowStrainProfile(req: MedusaRequest, _res: MedusaResponse, next: MedusaNextFunction) {
  const query = req.query as Record<string, unknown> | undefined
  if (query && query.fields !== undefined) {
    query.fields = rewriteStrainProfileFields(query.fields)
  }
  // Medusa's allow-list matches whole field paths: allow exactly the public
  // fields, never the relation itself, so a wildcard that slipped past the
  // rewrite would still be dropped by Medusa's own field filter.
  ;(req.allowed ??= []).push(...PUBLIC_STRAIN_PROFILE_ALLOWED)
  next()
}

/**
 * Store product responses show lab numbers, terpenes and certificate details only for a certified product, and
 * imported free text only after the compliance screen (lib/lab-data/public-view.ts). Feelings are not affected.
 */
export function publicLabResponse(_req: MedusaRequest, res: MedusaResponse, next: MedusaNextFunction) {
  const json = res.json.bind(res)
  res.json = (body) => json(publicLabBody(body))
  next()
}

export const PUBLIC_STRAIN_PROFILE_ALLOWED = PUBLIC_STRAIN_PROFILE_FIELDS.map((f) => `${RELATION}.${f}`)
