import type { DealConfig, DealVariation } from "./config"
import type { CatalogProduct } from "./eligibility"
import { assessFixedPrice, referenceRegularTotalCents } from "./fixed-price"
import { describeBlocks, screenDealText } from "./text"

// What staff are told when they save or activate a deal: errors refuse the save, warnings are shown but allowed.
//   - the title and description pass the testimonial advertising screen (blocks refuse, flags are warnings);
//   - every fixed price is more than $0, below the average regular total of the products that can fill the variation today,
//     and saves no more than the configured maximum (a warning only).
// Pure apart from the catalog loader it is handed, so it is unit tested without Medusa.

export type DealForAssessment = {
  title: string
  description?: string | null
  status: DealConfig["status"]
  category_handles: string[]
  excluded?: DealConfig["excluded"]
  variations: DealVariation[]
}

export async function assessDeal(
  deal: DealForAssessment,
  deps: { maxSavingPercent: number; loadCatalog: (categoryHandles: string[]) => Promise<CatalogProduct[]> }
): Promise<{ errors: string[]; warnings: string[] }> {
  const errors: string[] = []
  const warnings: string[] = []

  const screening = screenDealText({ title: deal.title, description: deal.description })
  if (screening.blocked) {
    errors.push(`The deal text breaks the advertising rules: ${describeBlocks(screening)}`)
  } else if (screening.flagged) {
    warnings.push(`Double check the deal text: ${screening.violations.map((v) => `"${v.match}" (${v.message})`).join("; ")}`)
  }

  const catalogCache = new Map<string, Promise<CatalogProduct[]>>()
  for (const variation of deal.variations) {
    if (variation.fixed_price_cents === null || variation.fixed_price_cents === undefined) {
      continue
    }
    const label = `${variation.total_units} x ${variation.denomination_label || variation.denomination_per_unit} ${variation.unit_label}`
    const zero = assessFixedPrice({ fixed_cents: variation.fixed_price_cents, regular_total_cents: null, max_saving_percent: deps.maxSavingPercent })
    let regular: number | null = null
    if (!zero.length) {
      const handles = variation.category_handle ? [variation.category_handle] : deal.category_handles
      const key = handles.join("|")
      try {
        const cached = catalogCache.get(key) ?? deps.loadCatalog(handles)
        catalogCache.set(key, cached)
        regular = referenceRegularTotalCents(deal, variation, await cached)
      } catch {
        warnings.push(`${label}: the fixed price could not be compared with today's regular prices (the catalog could not be read).`)
      }
    }
    for (const finding of assessFixedPrice({
      fixed_cents: variation.fixed_price_cents,
      regular_total_cents: regular,
      max_saving_percent: deps.maxSavingPercent,
    })) {
      ;(finding.severity === "block" ? errors : warnings).push(`${label}: ${finding.message}`)
    }
  }
  return { errors, warnings }
}
