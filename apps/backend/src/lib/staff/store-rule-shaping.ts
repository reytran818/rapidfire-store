import type { MedusaNextFunction, MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { withoutPersonalPriceRules } from "./price-rule-redaction"

// Every /store caller is public (a publishable key, at most a signed-in shopper), so no store response may carry a
// pricing or shipping rule that names a customer. The store `list-shipping-options-for-cart` workflow adds
// `rules.attribute`, `rules.value` and `prices.price_rules.*` to every shipping option it returns, whatever `fields`
// says, and store product reads allow `*variants.prices` (amounts plus `rules_count` and `price_list_id`). This wraps
// res.json on every /store route (core, plugin and ours) with the same allow-list as restricted admin reads: non-public
// rule rows are dropped, and a price or price list with undisclosable conditions is omitted. Only the real pricing and
// shipping relation paths are judged (prices, price lists, shipping options, promotions, tax rates, raw rule rows);
// metadata at any level, provider data and the `data` of shipping methods, payment sessions, payments, shipping options,
// tax lines, fulfillments and account holders pass untouched, and any
// other object keeps its `rules` / `rules_count` (round 4: the old key-name match emptied buyer and provider data,
// for example cart metadata `{ rules: { delivery_note } }`). Response shaping only:
// shipping options offered and every price charged are computed before this runs and are unchanged.
export function storeRuleShaping(_req: MedusaRequest, res: MedusaResponse, next: MedusaNextFunction) {
  const json = res.json.bind(res)
  res.json = (body: unknown) => json(withoutPersonalPriceRules(body))
  next()
}
