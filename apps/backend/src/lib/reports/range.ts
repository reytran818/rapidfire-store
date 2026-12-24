import { z } from "@medusajs/framework/zod"
import { dayKey } from "../forecasting/engine"
import { daysBetween } from "./summarize"
import type { ReportParams } from "./types"

export const MAX_RANGE_DAYS = 400

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD.")
const flag = (fallback: boolean) =>
  z
    .enum(["true", "false"])
    .default(fallback ? "true" : "false")
    .transform((v) => v === "true")

export const SalesQuerySchema = z.object({
  from: day.optional(),
  to: day.optional(),
  include_legacy: flag(true),
  exclude_testers: flag(true),
  /** placed (default): by the day the order was placed. cash: captures and refunds on their own day. */
  basis: z.enum(["placed", "cash"]).default("placed"),
  /** 1 or true: read the order facts now instead of the 60 second per-process cache (end-of-day close). */
  fresh: z
    .enum(["1", "true", "0", "false"])
    .optional()
    .transform((v) => v === "1" || v === "true"),
})

export const CsvQuerySchema = SalesQuerySchema.extend({
  kind: z.enum(["days", "methods", "orders"]).default("days"),
})

function validDay(value: string): boolean {
  const t = Date.parse(`${value}T00:00:00Z`)
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === value
}

/** Defaults to the last 30 Los Angeles days; clamps the length; swaps a reversed range. */
export function resolveRange(q: { from?: string; to?: string }, now: number = Date.now()): { from: string; to: string } {
  const today = dayKey(now)
  let to = q.to && validDay(q.to) ? q.to : today
  let from = q.from && validDay(q.from) ? q.from : shiftDay(to, -29)
  if (from > to) [from, to] = [to, from]
  if (daysBetween(from, to).length > MAX_RANGE_DAYS) from = shiftDay(to, -(MAX_RANGE_DAYS - 1))
  return { from, to }
}

export function shiftDay(value: string, delta: number): string {
  return new Date(Date.parse(`${value}T00:00:00Z`) + delta * 86_400_000).toISOString().slice(0, 10)
}

export function paramsFrom(q: z.infer<typeof SalesQuerySchema>, now?: number): ReportParams {
  return { ...resolveRange(q, now), include_legacy: q.include_legacy, exclude_testers: q.exclude_testers, basis: q.basis }
}
