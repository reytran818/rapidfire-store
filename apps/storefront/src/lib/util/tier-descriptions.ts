/**
 * One-line tier descriptions. A tier is the store's own label, so the line only says what the catalog says: the
 * product is listed under that tier (docs/product-marketing-context.md: "listed as AAA", never explained, ranked or
 * described by quality, potency, growing method or origin; counsel decides anything more). The original site's
 * descriptions made those claims and are not carried over. Keyed by category handle and tier slug.
 */
export const TIER_DESCRIPTIONS: Record<string, Record<string, string>> = {
  flower: {
    a: "Flower listed as A.",
    aa: "Flower listed as AA.",
    aaa: "Flower listed as AAA.",
    aaaa: "Flower listed as AAAA.",
    rare: "Flower listed as Rare.",
    "rare-jars": "Jars listed as Rare Jars.",
  },
  "pre-rolls": {
    flower: "Pre-rolls listed as flower.",
    infused: "Pre-rolls listed as infused.",
  },
}

export const tierDescription = (category: string, tier: string) =>
  TIER_DESCRIPTIONS[category]?.[tier] ?? null
