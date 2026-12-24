// Tax-inclusive pricing (owner decision 2026-10-17): the prices shoppers see are the prices they pay and any
// tax is INSIDE them, so checkout adds no tax line. Medusa decides this per price with price preferences:
// a `currency_code` preference applies to every price without a region rule (all of ours: base USD prices,
// the "Rapid Fire sale" list and the shipping tiers), and a `region_id` preference only to prices that carry a
// region rule. We set both for the USD region(s) so either kind of price is inclusive.
//
// With today's 0% US rate nothing a shopper pays changes. When staff later set a rate on the US tax region,
// order.tax_total is the tax contained in the price.

export type PricePreferenceRow = { id: string; attribute: string; value: string; is_tax_inclusive: boolean }
export type WantedPreference = { attribute: "currency_code" | "region_id"; value: string }

export type PreferencePlan = {
  create: WantedPreference[]
  /** Existing rows that must be switched to inclusive. */
  update: string[]
  /** Already inclusive, nothing to do. */
  unchanged: number
}

/** Pure: what has to change so every wanted preference exists and is tax-inclusive. Other rows are left alone. */
export function planPricePreferences(existing: readonly PricePreferenceRow[], wanted: readonly WantedPreference[]): PreferencePlan {
  const plan: PreferencePlan = { create: [], update: [], unchanged: 0 }
  const seen = new Set<string>()
  for (const w of wanted) {
    const key = `${w.attribute}:${w.value}`
    if (seen.has(key)) continue
    seen.add(key)
    const rows = existing.filter((p) => p.attribute === w.attribute && p.value === w.value)
    if (rows.length === 0) {
      plan.create.push(w)
      continue
    }
    const stale = rows.filter((p) => !p.is_tax_inclusive)
    if (stale.length === 0) plan.unchanged++
    else plan.update.push(...stale.map((p) => p.id))
  }
  return plan
}

/** USD is the only priced currency; its region(s) are the US store. */
export function wantedFor(currencyCode: string, regionIds: readonly string[]): WantedPreference[] {
  return [
    { attribute: "currency_code", value: currencyCode.toLowerCase() },
    ...regionIds.map((id): WantedPreference => ({ attribute: "region_id", value: id })),
  ]
}
