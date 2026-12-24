// What it costs the store to get an order to the customer, separate from the shipping fee the customer pays.
// Precedence (most specific first): a per-order override entered after the fact, then a rule for the exact area AND
// shipping option, then a rule for the shipping option, then a rule for the area, then the default. No rule and no
// override means "unknown", never zero.

export type DeliveryCostRule = {
  /** Delivery-window area name, or null for any. */
  area: string | null
  /** Shipping option id, or null for any. */
  option_id: string | null
  cost_cents: number
}

export type DeliveryCostResolution =
  | { known: true; cost_cents: number; source: "override" | "area_option" | "option" | "area" | "default" }
  | { known: false; cost_cents: null; source: "none" }

export function resolveDeliveryCost(input: {
  override_cents: number | null | undefined
  area: string | null
  option_id: string | null
  rules: readonly DeliveryCostRule[]
}): DeliveryCostResolution {
  if (input.override_cents !== null && input.override_cents !== undefined) {
    return { known: true, cost_cents: input.override_cents, source: "override" }
  }
  const area = input.area?.trim().toLowerCase() || null
  const same = (a: string | null, b: string | null) => (a ?? "").trim().toLowerCase() === (b ?? "").trim().toLowerCase()
  const find = (wantArea: boolean, wantOption: boolean) =>
    input.rules.find((r) =>
      (wantArea ? r.area !== null && area !== null && same(r.area, area) : r.area === null) &&
      (wantOption ? r.option_id !== null && r.option_id === input.option_id : r.option_id === null)
    )
  const tiers: Array<[DeliveryCostResolution["source"], DeliveryCostRule | undefined]> = [
    ["area_option", find(true, true)],
    ["option", find(false, true)],
    ["area", find(true, false)],
    ["default", find(false, false)],
  ]
  for (const [source, rule] of tiers) {
    if (rule) return { known: true, cost_cents: rule.cost_cents, source: source as "area_option" | "option" | "area" | "default" }
  }
  return { known: false, cost_cents: null, source: "none" }
}

/** Shipping charged against delivery cost for a set of orders. Orders with unknown cost are counted, never zero. */
export function summarizeDelivery(orders: ReadonlyArray<{ charged_cents: number; cost_cents: number | null }>) {
  let charged = 0
  let chargedKnown = 0
  let cost = 0
  let unknown = 0
  for (const o of orders) {
    charged += o.charged_cents
    if (o.cost_cents === null) {
      unknown++
      continue
    }
    chargedKnown += o.charged_cents
    cost += o.cost_cents
  }
  return {
    orders: orders.length,
    charged_cents: charged,
    cost_cents: cost,
    unknown_orders: unknown,
    /** Charged minus cost over the orders whose cost is known. */
    difference_cents: chargedKnown - cost,
  }
}
