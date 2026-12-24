// Receiving convention: 1 oz = 28 g, 1 lb = 448 g. Never round weights.
export type StockUnit = "half_gram" | null | undefined
const WEIGHT = /^\+?(\d+(?:\.\d+)?|\.\d+|\d+\s*\/\s*\d+)\s*(g|oz|lb)$/i

export function halfGrams(value: string, unit?: string | null): number {
  const input = value.trim()
  if (input.length > 80 || (unit?.length ?? 0) > 8) throw new Error("The amount is too large.")
  const match = (unit ? `${input} ${unit.trim()}` : input).match(WEIGHT)
  if (!match) throw new Error("Enter an amount with g, oz or lb, for example 3.5 g or 1/8 oz.")
  const amount = match[1].replace(/\s/g, "")
  let numerator: bigint
  let denominator: bigint
  if (amount.includes("/")) {
    const parts = amount.split("/")
    numerator = BigInt(parts[0])
    denominator = BigInt(parts[1])
  } else {
    const parts = amount.split(".")
    denominator = 10n ** BigInt(parts[1]?.length ?? 0)
    numerator = BigInt(`${parts[0] || "0"}${parts[1] ?? ""}`)
  }
  const multiplier = { g: 2n, oz: 56n, lb: 896n }[match[2].toLowerCase()]!
  const scaled = numerator * multiplier
  if (denominator === 0n || scaled % denominator !== 0n) throw new Error("The amount must be a whole number of half-grams (0.5 g).")
  const result = scaled / denominator
  if (result > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error("The amount is too large.")
  return Number(result)
}

/** Only explicit weight labels qualify; a numeric pack denomination is never guessed. */
export function weightSize(title: string): number | null {
  if (!/^[+\d.\s/]+(?:g|oz|lb)\s*$/i.test(title)) return null
  if (/lb\s*$/i.test(title)) throw new Error("Pounds are a receiving unit only, never a customer size.")
  const result = halfGrams(title)
  if (result <= 0) throw new Error("A size must be at least one half-gram.")
  return result
}

const number = (n: number) => Number(n.toFixed(4)).toLocaleString("en-US", { maximumFractionDigits: 4 })
export function formatStock(value: number, unit?: StockUnit): string {
  if (unit !== "half_gram") return number(value)
  const grams = value / 2
  return `${number(grams)} g${Math.abs(grams) >= 448 ? ` (${number(grams / 448)} lb)` : ""}`
}

export function receivingDisplay(value: number): string {
  return `${formatStock(value, "half_gram")} / ${number(value / 56)} oz`
}

export type PoolConversionInput = {
  stock_unit?: string | null
  stocked: number
  reserved: number
  reservations: number[]
  sizes: Array<{ title: string; required: number }>
}

export function planPoolConversion(input: PoolConversionInput) {
  if (input.stock_unit === "half_gram" || !input.sizes.length) return null
  const required = input.sizes.map((s) => weightSize(s.title))
  if (required.every((n) => n === null)) return null
  if (required.some((n) => n === null)) throw new Error("Pool mixes weight and pack sizes; left unchanged.")
  const factor = required[0]! / input.sizes[0].required
  if (!Number.isSafeInteger(factor) || factor <= 0 || input.sizes.some((s, i) => s.required * factor !== required[i])) {
    throw new Error("Pool links are inconsistent with exact half-gram sizes; left unchanged.")
  }
  const values = [input.stocked, input.reserved, ...input.reservations]
  if (values.some((v) => !Number.isSafeInteger(v) || v < 0 || !Number.isSafeInteger(v * factor))) throw new Error("Pool counts are not safe nonnegative integers.")
  if (input.reservations.reduce((sum, n) => sum + n, 0) !== input.reserved) throw new Error("Reservation total differs from the level; left unchanged.")
  const stocked = input.stocked * factor
  const reserved = input.reserved * factor
  const before = input.sizes.map((s) => Math.floor((input.stocked - input.reserved) / s.required))
  const after = required.map((q) => Math.floor((stocked - reserved) / q!))
  if (before.some((n, i) => n !== after[i])) throw new Error("Sellable counts would change; left unchanged.")
  return { factor, stocked, reserved, reservations: input.reservations.map((n) => n * factor), required: required as number[], sellable_before: before, sellable_after: after }
}
