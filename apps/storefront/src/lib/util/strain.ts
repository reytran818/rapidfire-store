import { HttpTypes } from "@medusajs/types"

/**
 * Shape of the `strain_profile` module linked to a product (backend module
 * `strain`). Fetch with `fields=*strain_profile`.
 */
export type StrainProfile = {
  id: string
  strain_type: string | null
  lineage: string | null
  tier: string | null
  base: string | null
  subcategory: string | null
  thc_percentage: number | null
  cbd_percentage: number | null
  /** Unverified legacy value: never shown without real lab data. */
  potency_level: "mild" | "medium" | "high" | null
  potency_unit?: "percent" | "mg" | string | null
  thc_mg_per_unit?: number | null
  thc_mg_total?: number | null
  cbd_mg_per_unit?: number | null
  cbd_mg_total?: number | null
  total_cannabinoids_percentage?: number | null
  lab_name?: string | null
  lab_tested_at?: string | null
  coa_url?: string | null
  potency_profile: string | null
  consumption: string | null
  effects_source?: "staff" | "ai_suggested" | null
  effects: string[] | null
  terpenes: string[] | null
  flavor_notes: string[] | null
  brands: string[] | null
  brand_collaborators: string[] | null
  rating: number | null
  limited: boolean
  featured: boolean
  is_vip_exclusive: boolean
  batch_id: string | null
}

export type ProductWithStrain = HttpTypes.StoreProduct & {
  strain_profile?: StrainProfile | null
}

export type StrainType = "indica" | "sativa" | "hybrid" | "cbd"

export const STRAIN_TYPES: { value: StrainType; label: string }[] = [
  { value: "indica", label: "Indica" },
  { value: "sativa", label: "Sativa" },
  { value: "hybrid", label: "Hybrid" },
  { value: "cbd", label: "CBD" },
]

/**
 * Source data holds loose values ("indica-leaning", "balanced-hybrid", "-",
 * null). Collapse them into the three types the storefront filters on.
 */
export const normalizeStrain = (raw?: string | null): StrainType | null => {
  const value = (raw ?? "").toLowerCase().trim()
  if (value.includes("indica")) return "indica"
  if (value.includes("sativa")) return "sativa"
  if (value.includes("hybrid")) return "hybrid"
  if (value.includes("cbd")) return "cbd"
  return null
}

export const strainLabel = (type: StrainType | null) =>
  STRAIN_TYPES.find((s) => s.value === type)?.label ?? "Unclassified"

const UPPERCASE_WORDS = new Set(["aa", "aaa", "aaaa", "a", "thc", "cbd", "cbx"])

/** "rare-jars" -> "Rare Jars", "aaa" -> "AAA" */
export const prettifySlug = (slug?: string | null) => {
  if (!slug) return ""
  return slug
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((word) =>
      UPPERCASE_WORDS.has(word.toLowerCase())
        ? word.toUpperCase()
        : word.charAt(0).toUpperCase() + word.slice(1)
    )
    .join(" ")
}

/** THC of 0 means "not recorded" in the imported data, so treat it as unknown. */
export const knownPercent = (value?: number | null) =>
  typeof value === "number" && value > 0 ? value : null

/** Sort variants by their imported denomination (size), smallest first. */
export const variantDenomination = (
  variant: HttpTypes.StoreProductVariant
): number => {
  const raw = (variant.metadata as Record<string, unknown> | null | undefined)
    ?.denomination
  const parsed = typeof raw === "number" ? raw : parseFloat(String(raw ?? ""))
  if (!Number.isNaN(parsed)) return parsed
  const fromTitle = parseFloat(variant.title ?? "")
  return Number.isNaN(fromTitle) ? Number.MAX_SAFE_INTEGER : fromTitle
}

export const sortVariantsBySize = (
  variants: HttpTypes.StoreProductVariant[]
) =>
  [...variants].sort((a, b) => variantDenomination(a) - variantDenomination(b))

/** Same stock rule the starter uses for add-to-cart. */
export const isVariantPurchasable = (
  variant?: HttpTypes.StoreProductVariant | null
) => {
  if (!variant) return false
  if (!variant.manage_inventory) return true
  if (variant.allow_backorder) return true
  return (variant.inventory_quantity ?? 0) > 0
}
