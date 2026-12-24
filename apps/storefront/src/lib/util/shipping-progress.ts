import { convertToLocale } from "./money"

// Where a bag stands against the store's shipping tiers. The tiers are read from the price rules of the shipping
// options the store returns for the cart (rules on `item_total`, which Medusa takes net of promotions; store credit
// and payment-method lines are not part of it). Nothing here knows a dollar figure: if the options cannot be read the
// answer is null and the bag shows nothing.

export type ShippingPriceLike = {
  currency_code?: string | null
  amount?: number | null
  price_rules?: { attribute?: string | null; operator?: string | null; value?: string | number | null }[] | null
}
export type ShippingOptionLike = { id: string; prices?: ShippingPriceLike[] | null }

export type ShippingProgress = {
  /** reduced = the next tier is a lower fee, free-next = the next tier is free shipping, free = already free. */
  kind: "reduced" | "free-next" | "free"
  currentAmountCents: number
  /** Fee of the next tier, null at the top tier. */
  nextAmountCents: number | null
  /** Item total still needed for the next tier, in cents. */
  remainingCents: number
  /** 0..100, the item total as a share of the next threshold. */
  fillPercent: number
  /** Stable inside a tier, changes when the shopper crosses one (drives the polite announcement). */
  tierKey: string
}

type Tier = { fromCents: number; exclusive: boolean; amountCents: number }

const cents = (n: number) => Math.round(n * 100)

function tiersOf(option: ShippingOptionLike, currencyCode: string): Tier[] {
  const tiers: Tier[] = []
  for (const price of option.prices ?? []) {
    if ((price.currency_code ?? "").toLowerCase() !== currencyCode.toLowerCase()) continue
    if (typeof price.amount !== "number" || !Number.isFinite(price.amount) || price.amount < 0) continue
    const rules = price.price_rules ?? []
    // A rule on anything but item_total is a condition this bag cannot judge: leave the whole price out.
    if (rules.some((r) => r.attribute !== "item_total")) continue
    let from = 0
    let exclusive = false
    let readable = true
    for (const r of rules) {
      const value = Number(r.value)
      if (!Number.isFinite(value)) {
        readable = false
        break
      }
      if (r.operator === "gte" || r.operator === "gt") {
        if (cents(value) >= from) {
          from = cents(value)
          exclusive = r.operator === "gt"
        }
      } else if (r.operator !== "lt" && r.operator !== "lte") {
        readable = false
        break
      }
    }
    if (readable) tiers.push({ fromCents: from, exclusive, amountCents: cents(price.amount) })
  }
  return tiers.sort((a, b) => a.fromCents - b.fromCents)
}

export function shippingProgress(input: {
  itemTotal: number | null | undefined
  currencyCode: string | null | undefined
  options: ShippingOptionLike[] | null | undefined
}): ShippingProgress | null {
  const { itemTotal, currencyCode, options } = input
  if (typeof itemTotal !== "number" || !Number.isFinite(itemTotal) || itemTotal < 0) return null
  if (!currencyCode || !options?.length) return null
  const total = cents(itemTotal)

  let best: ShippingProgress | null = null
  for (const option of options) {
    const tiers = tiersOf(option, currencyCode)
    if (tiers.length < 2) continue
    let index = 0
    tiers.forEach((t, i) => {
      if (t.exclusive ? total > t.fromCents : total >= t.fromCents) index = i
    })
    const current = tiers[index]
    const next = tiers.slice(index + 1).find((t) => t.amountCents < current.amountCents)
    const candidate: ShippingProgress = next
      ? {
          kind: next.amountCents === 0 ? "free-next" : "reduced",
          currentAmountCents: current.amountCents,
          nextAmountCents: next.amountCents,
          remainingCents: Math.max(1, next.fromCents + (next.exclusive ? 1 : 0) - total),
          fillPercent: Math.max(0, Math.min(100, Math.floor((total / Math.max(1, next.fromCents)) * 1000) / 10)),
          tierKey: `${option.id}:${current.fromCents}`,
        }
      : {
          kind: "free",
          currentAmountCents: current.amountCents,
          nextAmountCents: null,
          remainingCents: 0,
          fillPercent: 100,
          tierKey: `${option.id}:${current.fromCents}`,
        }
    // Several options: the shopper gets the cheapest one that applies.
    if (!best || candidate.currentAmountCents < best.currentAmountCents) best = candidate
  }
  // "free" means the current fee is zero; a top tier that still charges is not a free-shipping message.
  if (best && best.kind === "free" && best.currentAmountCents !== 0) return null
  return best
}

const money = (cents: number, currency: string) =>
  convertToLocale({ amount: cents / 100, currency_code: currency })

/** The visible sentence: real text, the amounts come from the store's own shipping rules. */
export function progressMessage(p: ShippingProgress, currency: string): string {
  if (p.kind === "free") return "You get free shipping"
  const more = money(p.remainingCents, currency)
  return p.kind === "free-next"
    ? `Add ${more} more for free shipping`
    : `Add ${more} more for ${money(p.nextAmountCents ?? 0, currency)} shipping`
}

/** The announcement: it holds no running amount, so it only changes when the shopper crosses a tier. */
export function tierAnnouncement(p: ShippingProgress, currency: string): string {
  if (p.kind === "free") return "Your bag gets free shipping."
  return `Shipping on this bag is ${money(p.currentAmountCents, currency)}.`
}

