import { MedusaError } from "@medusajs/framework/utils"
import { addDays, laDay, laDayStart } from "../days"
import { ALL_EVENT_TYPES, cleanParams, type ClientEventType } from "../validate"

export type Period = { from: string; to: string; start: Date; end: Date }
export type AnalyticsQuery = {
  current: Period
  previous: Period | null
  view: "overview" | "explorer" | "visitors" | "orders"
  event: string | null
  params: Record<string, string | number | boolean> | null
  device: string | null
  cohort: "all" | "add_to_cart" | "purchase"
  weight: "count" | "revenue"
  currency: string
  offset: number
}

function scalar(raw: unknown, fallback = ""): string {
  if (raw === undefined) return fallback
  if (typeof raw !== "string" || raw.length > 100)
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "Invalid analytics filter")
  return raw
}

function choice<T extends string>(raw: unknown, options: readonly T[], fallback: T): T {
  const value = scalar(raw, fallback)
  if (!options.includes(value as T)) throw new MedusaError(MedusaError.Types.INVALID_DATA, "Invalid analytics filter")
  return value as T
}

function period(from: string, to: string): Period {
  for (const day of [from, to]) {
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(day) ||
      !Number.isFinite(Date.parse(day)) ||
      new Date(day).toISOString().slice(0, 10) !== day
    ) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, "Use valid calendar dates")
    }
  }
  const days = (Date.parse(to) - Date.parse(from)) / 86_400_000 + 1
  if (days < 1 || days > 366) throw new MedusaError(MedusaError.Types.INVALID_DATA, "Choose a range of 1 to 366 days")
  return { from, to, start: laDayStart(from), end: laDayStart(addDays(to, 1)) }
}

export function parseAnalyticsQuery(raw: Record<string, unknown>, now = new Date()): AnalyticsQuery {
  const to = scalar(raw.to, laDay(now))
  const current = period(scalar(raw.from, addDays(to, -29)), to)
  const compare = choice(raw.compare, ["none", "previous", "custom"], "previous")
  const length = (Date.parse(current.to) - Date.parse(current.from)) / 86_400_000 + 1
  const previous =
    compare === "none"
      ? null
      : compare === "previous"
        ? period(addDays(current.from, -length), addDays(current.from, -1))
        : period(scalar(raw.compare_from), scalar(raw.compare_to))
  const alias = scalar(raw.event)
  const event = alias === "view_item" ? "product_view" : alias || null
  if (event && !(ALL_EVENT_TYPES as readonly string[]).includes(event))
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "Unknown event")
  let params: AnalyticsQuery["params"] = null
  if (raw.param !== undefined || raw.value !== undefined) {
    const key = scalar(raw.param)
    const text = scalar(raw.value)
    let value: unknown = text
    if (/^-?\d+(\.\d+)?$/.test(text)) value = Number(text)
    if (text === "true" || text === "false") value = text === "true"
    // Let the event schema accept a string first; numeric-looking list names remain strings.
    params = event
      ? cleanParams(event as ClientEventType, { [key]: text }) ?? cleanParams(event as ClientEventType, { [key]: value })
      : null
    if (!params || !(key in params))
      throw new MedusaError(MedusaError.Types.INVALID_DATA, "Choose a valid parameter for this event")
  }
  const offset = scalar(raw.offset, "0")
  if (!/^\d+$/.test(offset) || Number(offset) > 10000 || Number(offset) % 50 !== 0)
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "Invalid page")
  const currency = scalar(raw.currency, "USD").toUpperCase()
  if (!/^[A-Z]{3}$/.test(currency)) throw new MedusaError(MedusaError.Types.INVALID_DATA, "Invalid currency")
  return {
    current,
    previous,
    event,
    params,
    offset: Number(offset),
    currency,
    view: choice(raw.view, ["overview", "explorer", "visitors", "orders"], "overview"),
    device:
      choice(raw.device, ["all", "desktop", "mobile", "tablet", "unknown"], "all") === "all"
        ? null
        : scalar(raw.device),
    cohort: choice(raw.cohort, ["all", "add_to_cart", "purchase"], "all"),
    weight: choice(raw.weight, ["count", "revenue"], "count"),
  }
}
