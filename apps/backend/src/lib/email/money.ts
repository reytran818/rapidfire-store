// Order amounts come out of query.graph as BigNumber-like objects
// ({ numeric_, raw_: { value } }) or plain numbers/strings. Everything here is
// in major units (29.99 = $29.99).

export function toNumber(value: unknown): number {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : 0
  }
  if (typeof value === "string") {
    const n = Number(value)
    return Number.isFinite(n) ? n : 0
  }
  if (value && typeof value === "object") {
    const v = value as { numeric_?: unknown; raw_?: { value?: unknown }; value?: unknown }
    if (typeof v.numeric_ === "number") {
      return v.numeric_
    }
    if (v.raw_?.value !== undefined) {
      return toNumber(v.raw_.value)
    }
    if (v.value !== undefined) {
      return toNumber(v.value)
    }
  }
  return 0
}

export function formatMoney(value: unknown, currencyCode: string | null | undefined): string {
  const amount = toNumber(value)
  const currency = (currencyCode || "usd").toUpperCase()
  try {
    return new Intl.NumberFormat("en-US", { style: "currency", currency }).format(amount)
  } catch {
    return `${amount.toFixed(2)} ${currency}`
  }
}

export function formatDate(value: unknown): string | null {
  if (!value) {
    return null
  }
  const date = value instanceof Date ? value : new Date(String(value))
  if (Number.isNaN(date.getTime())) {
    return null
  }
  return new Intl.DateTimeFormat("en-US", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "America/Los_Angeles",
  }).format(date)
}
