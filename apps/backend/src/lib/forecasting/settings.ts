import { z } from "@medusajs/framework/zod"
import { DEFAULT_SETTINGS, type ForecastSettings, SETTINGS_LIMITS } from "./config"

// Validation for staff-edited settings. A PATCH may send any subset of the
// fields; each brand sent replaces that brand's entry, and null removes it.

const range = (key: keyof typeof SETTINGS_LIMITS) =>
  z.number().min(SETTINGS_LIMITS[key][0]).max(SETTINGS_LIMITS[key][1])

const BrandSchema = z
  .object({
    lead_time_days: range("lead_time_days").int().optional(),
    pack_size: range("pack_size").optional(),
    pack_size_unit: z.enum(["legacy_pool_units", "g", "units"]).optional(),
    supplier: z.string().trim().max(120).optional(),
  })
  .strict()
  .refine((b) => b.pack_size === undefined || (b.pack_size_unit === "g" ? Number.isSafeInteger(b.pack_size * 2) : Number.isSafeInteger(b.pack_size)), {
    message: "Gram packs must be whole half-grams; count and legacy packs must be whole units.",
    path: ["pack_size"],
  })

export const SettingsPatchSchema = z
  .object({
    half_life_days: range("half_life_days").optional(),
    target_coverage_days: range("target_coverage_days").int().optional(),
    service_level: range("service_level").optional(),
    default_lead_time_days: range("default_lead_time_days").int().optional(),
    review_period_days: range("review_period_days").int().optional(),
    default_low_stock_threshold: range("default_low_stock_threshold").int().optional(),
    brands: z
      .record(z.string().trim().min(1).max(120).regex(/^[a-z0-9][a-z0-9_-]*$/), BrandSchema.nullable())
      .optional(),
  })
  .strict()

export type SettingsPatch = z.infer<typeof SettingsPatchSchema>

function cleanBrand(b: z.infer<typeof BrandSchema>) {
  const out: ForecastSettings["brands"][string] = {}
  if (b.lead_time_days !== undefined) out.lead_time_days = b.lead_time_days
  if (b.pack_size !== undefined && (b.pack_size > 1 || b.pack_size_unit !== undefined)) {
    out.pack_size = b.pack_size
    out.pack_size_unit = b.pack_size_unit ?? "legacy_pool_units"
  }
  if (b.supplier) out.supplier = b.supplier
  return out
}

/** Stored settings (possibly partial or from an older version) completed with defaults. */
export function normaliseSettings(stored: unknown): ForecastSettings {
  const base: ForecastSettings = { ...DEFAULT_SETTINGS, brands: {} }
  if (!stored || typeof stored !== "object") return base
  const parsed = SettingsPatchSchema.safeParse(stored)
  if (!parsed.success) return base
  return applySettingsPatch(base, parsed.data)
}

/** Applies a validated patch. Each brand sent replaces that brand's entry; null removes it. */
export function applySettingsPatch(current: ForecastSettings, patch: SettingsPatch): ForecastSettings {
  const next: ForecastSettings = { ...current, brands: { ...current.brands } }
  for (const key of [
    "half_life_days",
    "target_coverage_days",
    "service_level",
    "default_lead_time_days",
    "review_period_days",
    "default_low_stock_threshold",
  ] as const) {
    if (patch[key] !== undefined) next[key] = patch[key] as number
  }
  for (const [slug, brand] of Object.entries(patch.brands ?? {})) {
    if (brand === null) {
      delete next.brands[slug]
      continue
    }
    const merged = cleanBrand(brand)
    if (Object.keys(merged).length) next.brands[slug] = merged
    else delete next.brands[slug]
  }
  return next
}
