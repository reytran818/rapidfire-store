// Name similarity for "does this certificate belong to this product?".
// Deterministic and cheap: no model call. Scores are 0..1.

// Package sizes ("3.5g", "100mg", "1/8oz", a bare "g") say nothing about the
// strain or product; plain numbers ("Gelato 41") do and are kept.
const SIZE_TOKEN = /^(\d*\.?\d+(g|mg|ml|oz|ct|pk|pack)|\d+\/\d+(oz)?|\d+\.\d+|g|mg|ml|oz|ct)$/

export function nameTokens(text: string): string[] {
  return text
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9./]+/g, " ")
    .split(" ")
    .map((t) => t.replace(/^[./]+|[./]+$/g, ""))
    .filter((t) => t && !SIZE_TOKEN.test(t))
}

function bigrams(text: string): Map<string, number> {
  const map = new Map<string, number>()
  for (let i = 0; i < text.length - 1; i++) {
    const gram = text.slice(i, i + 2)
    map.set(gram, (map.get(gram) ?? 0) + 1)
  }
  return map
}

function dice(a: string, b: string): number {
  if (a.length < 2 || b.length < 2) {
    return a === b && a.length > 0 ? 1 : 0
  }
  const left = bigrams(a)
  const right = bigrams(b)
  let overlap = 0
  for (const [gram, count] of left) {
    overlap += Math.min(count, right.get(gram) ?? 0)
  }
  return (2 * overlap) / (a.length - 1 + (b.length - 1))
}

// Share of the shorter name's words found in the longer one, so "Gelato 41"
// against "Gelato #41 Indoor Flower - Batch 22" still scores high.
function containment(a: string[], b: string[]): number {
  if (!a.length || !b.length) {
    return 0
  }
  const [small, large] = a.length <= b.length ? [a, b] : [b, a]
  const set = new Set(large)
  return small.filter((t) => set.has(t)).length / small.length
}

export function nameSimilarity(a: string | null | undefined, b: string | null | undefined): number {
  const ta = nameTokens(a ?? "")
  const tb = nameTokens(b ?? "")
  if (!ta.length || !tb.length) {
    return 0
  }
  const score = Math.max(dice(ta.join(""), tb.join("")), 0.9 * containment(ta, tb))
  return Math.round(score * 1000) / 1000
}

// Batch ids are compared without case, spaces or punctuation.
export function normaliseBatchId(value: string | null | undefined): string {
  return (value ?? "").normalize("NFKC").toUpperCase().replace(/[^A-Z0-9]/g, "")
}
