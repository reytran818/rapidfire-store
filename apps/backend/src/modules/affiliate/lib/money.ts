// Money in this module is stored as decimal major units (dollars, Medusa's
// convention); every calculation is done in integer cents.
export function toCents(value: unknown): number {
  if (value === null || value === undefined || value === "") {
    return 0
  }
  const raw =
    typeof value === "object" && value !== null && "value" in (value as Record<string, unknown>)
      ? (value as { value: unknown }).value
      : value
  const n = typeof raw === "number" ? raw : Number(String(raw))
  if (!Number.isFinite(n)) {
    return 0
  }
  // Round half away from zero on the cent, tolerating binary noise (1.005 -> 101).
  return Math.sign(n) * Math.round(Math.abs(n) * 100 + 1e-9)
}

export function fromCents(cents: number): number {
  return Math.round(cents) / 100
}

export function formatCents(cents: number, currency = "USD"): string {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: currency.toUpperCase() }).format(cents / 100)
}
