import type { KindInfo } from "./types"

// Which potency unit a product is expected to use, from its category and
// metadata.product_type. The category decides; product_type only breaks a tie
// when no category matches (in the current catalog product_type is mostly a
// brand or line name).

const MG = /\b(edibles?|gumm(?:y|ies)|chocolates?|candy|candies|tinctures?|syrups?|drinks?|beverages?|sodas?|capsules?|pills?|tablets?|topicals?|balms?|lotions?|cookies?|brownies?|mints?|lozenges?|jell(?:y|ies)|fl oz|belts?|ropes?)\b/
const PERCENT = /\b(flowers?|buds?|pre-?rolls?|joints?|vapes?|vapor|cartridges?|carts?|disposables?|pods?|extracts?|concentrates?|dabs?|wax|rosin|resin|badder|batter|shatter|sauce|diamonds?|hash|kief|distillate|live)\b/
const NONE = /\b(accessor(?:y|ies)|merch|shirts?|pants|sweatshirts?|hoodies?|hats?|apparel|clothing|lighters?|papers?|grinders?|pipes?|bongs?|rigs?|batter(?:y|ies)|trays?|bags?|stickers?|gift cards?)\b/

function classify(text: string): "mg" | "percent" | "none" | null {
  const lower = text.toLowerCase()
  if (NONE.test(lower)) {
    return "none"
  }
  if (MG.test(lower)) {
    return "mg"
  }
  if (PERCENT.test(lower)) {
    return "percent"
  }
  return null
}

export function detectProductKind(input: {
  categories: Array<string | null | undefined>
  productType?: string | null
}): KindInfo {
  const found = new Map<"mg" | "percent" | "none", string>()
  for (const category of input.categories) {
    if (!category) {
      continue
    }
    const kind = classify(category)
    if (kind && !found.has(kind)) {
      found.set(kind, category)
    }
  }
  // Consumable categories win over "none" when a product sits in several.
  for (const kind of ["percent", "mg", "none"] as const) {
    const category = found.get(kind)
    if (category) {
      if (kind !== "none" && found.has(kind === "percent" ? "mg" : "percent")) {
        return { kind: "unknown", reason: "categories disagree on the unit" }
      }
      return { kind, reason: `category ${category}` }
    }
  }
  if (input.productType) {
    const kind = classify(input.productType)
    if (kind) {
      return { kind, reason: `product type ${input.productType}` }
    }
  }
  return { kind: "unknown", reason: "no matching category" }
}

