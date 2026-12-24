// The one-line explanation the UI can show above the results. Built here from
// the validated filters, never taken from the model, so it can only say things
// the catalog supports and never makes an effect or potency claim.

import { sizeInfo } from "./sizes"
import type { Filters, Vocabulary } from "./types"

const SUBCATEGORY_NOUN: Record<string, string> = {
  gummy: "gummies",
  disposable: "disposables",
  cartridge: "cartridges",
  pod: "pods",
  battery: "batteries",
  beverage: "beverages",
  chocolate: "chocolates",
  "multi-pack": "multi-packs",
  "single-pack": "single packs",
  "hte-diamonds": "HTE diamonds",
  "hte-sugar": "HTE sugar",
  "hte-badder": "HTE badder",
  "live-rosin": "live rosin",
  "live-static-hash": "live static hash",
  smalls: "smalls",
  badder: "badder",
}

function joinOr(items: string[]): string {
  if (items.length <= 1) return items.join("")
  return `${items.slice(0, -1).join(", ")} or ${items[items.length - 1]}`
}

function money(n: number): string {
  return Number.isInteger(n) ? `$${n}` : `$${n.toFixed(2)}`
}

export function describePrice(filters: Pick<Filters, "price_min" | "price_max">): string {
  const { price_min: min, price_max: max } = filters
  if (min !== null && max !== null) return `${money(min)} to ${money(max)}`
  if (max !== null) return `under ${money(max)}`
  if (min !== null) return `over ${money(min)}`
  return ""
}

export function describeSizes(sizes: string[]): string {
  return joinOr(sizes.map((s) => sizeInfo(s).label))
}

function nounPhrase(filters: Filters, vocab: Vocabulary): string {
  const brandNames = filters.brands.map((slug) => vocab.brands.find((b) => b.slug === slug)?.name ?? slug)
  const tierNames = filters.tiers.map((v) => vocab.tiers.find((t) => t.value === v)?.label ?? v)
  const typeNames = filters.product_types.map((v) => vocab.product_types.find((t) => t.value === v)?.label ?? v)
  const strains = filters.strain_types
  const noun =
    filters.subcategories.length > 0
      ? joinOr(filters.subcategories.map((s) => SUBCATEGORY_NOUN[s] ?? s.replace(/-/g, " ")))
      : filters.categories.length > 0
        ? joinOr(
            filters.categories.map((h) => (vocab.categories.find((c) => c.handle === h)?.name ?? h).toLowerCase())
          )
        : "products"
  return [
    filters.in_stock ? "in-stock" : "",
    strains.length ? joinOr(strains) : "",
    tierNames.length ? joinOr(tierNames) : "",
    brandNames.length ? joinOr(brandNames) : "",
    typeNames.length ? joinOr(typeNames) : "",
    noun,
  ]
    .filter(Boolean)
    .join(" ")
}

const SORT_PHRASE: Record<string, string> = {
  price_asc: "lowest price first",
  price_desc: "highest price first",
  newest: "newest first",
  popular: "",
  relevance: "",
}

export type ExplainInput = {
  filters: Filters
  vocab: Vocabulary
  /** The shopper asked for "strong" / "high THC". */
  potency_requested: boolean
  /** True when the sort by THC was applied (real data exists). */
  potency_applied: boolean
  unmapped: string[]
  similar_title: string | null
  cheaper: boolean
  /** Filter parts that were dropped to avoid an empty page. */
  ai_suggested_feelings?: boolean
  /** The query holds a feeling word. Only then may the wording name a "feeling filter"; otherwise it is main's. */
  feeling_word?: boolean
  /** A feeling in the query was not applied because the query is longer than the length the search checks. */
  query_too_long?: boolean
  relaxed: Array<{ key: string; label: string }>
}

export function buildExplanation(input: ExplainInput): string {
  const { filters, vocab } = input
  const parts: string[] = [nounPhrase(filters, vocab)]
  if (filters.feelings?.length) parts.push(`with feeling: ${joinOr(filters.feelings.map((f) => f.replace(/_/g, " ")))}`)
  const size = describeSizes(filters.sizes)
  if (size) parts.push(`in ${size}`)
  const price = describePrice(filters)
  if (price) parts.push(price)
  if (filters.text) parts.push(`matching "${filters.text}"`)
  if (input.similar_title) parts.push(`similar to ${input.similar_title}${input.cheaper ? ", cheaper" : ""}`)
  let subject = parts.join(" ")
  if (filters.sort === "popular" && subject === "products") {
    subject = "popular products"
  }

  let sort = SORT_PHRASE[filters.sort] ?? ""
  if (filters.sort === "potency" && input.potency_applied) {
    sort = "highest THC first"
  }
  if (sort) subject += `, ${sort}`

  const prefix: string[] = []
  if (input.potency_requested && !input.potency_applied) {
    prefix.push("No potency data yet")
  }
  if (input.query_too_long) {
    prefix.push("Query too long to check")
  }
  const effects = input.unmapped.filter(Boolean)
  if (effects.length > 0) {
    prefix.push(input.feeling_word && vocab.feelings?.length
      ? `"${effects.join(" ")}" is not used as a feeling filter`
      : `No effect data yet, so "${effects.join(" ")}" is not used as a filter`)
  }
  if (input.relaxed.length > 0) {
    prefix.push(`No exact match for ${joinOr(input.relaxed.map((r) => r.label))}`)
  }
  const popular = input.potency_requested && !input.potency_applied && filters.sort === "popular"
  const shown = popular ? `showing popular ${subject}` : `showing ${subject}`
  const note = input.ai_suggested_feelings ? ". Typical for this strain type. Not lab tested." : ""
  return (prefix.length > 0 ? `${prefix.join("; ")}; ${shown}` : `Showing ${subject}`) + note
}
