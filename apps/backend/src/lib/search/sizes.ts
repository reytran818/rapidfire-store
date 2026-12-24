// Canonical size keys. Flower is sold in ounce fractions (0.125oz) and other
// products in grams (1g), so both fold to one key in grams: 0.125oz -> "3.5g".
// Pack counts ("3 units", "10-pack (5mg each)") get no key; they stay in the
// searchable size text only.

const GRAMS_PER_OZ = 28

export type SizeInfo = {
  key: string
  /** Shopper-facing label: "3.5 g", "1 oz". */
  label: string
  /** Extra words people use for it; indexed so plain text search finds them. */
  words: string[]
}

const NICKNAMES: Record<string, { label: string; words: string[] }> = {
  "3.5g": { label: "3.5 g", words: ["eighth", "1/8", "0.125oz", "an eighth", "8th"] },
  "7g": { label: "7 g", words: ["quarter", "1/4", "0.25oz", "quarter oz", "qtr"] },
  "14g": { label: "14 g", words: ["half", "1/2", "0.5oz", "half oz", "half ounce"] },
  "28g": { label: "1 oz", words: ["1oz", "oz", "ounce", "zip"] },
  "56g": { label: "2 oz", words: ["2oz", "two ounces"] },
  "112g": { label: "4 oz", words: ["4oz", "qp", "quarter pound"] },
  "1g": { label: "1 g", words: ["gram", "1 gram"] },
  "0.5g": { label: "0.5 g", words: ["half gram", "half g"] },
}

function trimNumber(n: number): string {
  return String(Math.round(n * 100) / 100)
}

export function sizeKeyFromGrams(grams: number): string {
  return `${trimNumber(grams)}g`
}

export function sizeInfo(key: string): SizeInfo {
  const known = NICKNAMES[key]
  if (known) {
    return { key, label: known.label, words: known.words }
  }
  const grams = Number.parseFloat(key)
  if (Number.isFinite(grams) && grams > 0 && grams % GRAMS_PER_OZ === 0) {
    return { key, label: `${grams / GRAMS_PER_OZ} oz`, words: [`${grams / GRAMS_PER_OZ}oz`] }
  }
  return { key, label: `${key.replace(/g$/, "")} g`, words: [] }
}

/** "0.125oz" -> "3.5g", "7g" -> "7g", "3 units" -> null. */
export function sizeKeyFromVariantTitle(title: string): string | null {
  const t = title.trim().toLowerCase().replace(/\s+/g, "")
  const m = /^(\d+(?:\.\d+)?)(oz|g)$/.exec(t)
  if (!m) {
    return null
  }
  const n = Number.parseFloat(m[1])
  if (!Number.isFinite(n) || n <= 0) {
    return null
  }
  return sizeKeyFromGrams(m[2] === "oz" ? n * GRAMS_PER_OZ : n)
}

/** Text appended to a product's searchable size text for these size keys. */
export function sizeSearchWords(keys: string[]): string[] {
  const out: string[] = []
  for (const key of keys) {
    out.push(key)
    out.push(...sizeInfo(key).words)
  }
  return out
}
