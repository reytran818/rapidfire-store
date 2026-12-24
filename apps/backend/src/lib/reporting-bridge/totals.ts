import { MedusaError } from "@medusajs/framework/utils"
import { z } from "@medusajs/framework/zod"
import { dayKey } from "../forecasting/engine"
import { summarize } from "../reports/summarize"
import type { OrderFact } from "../reports/types"

const medusaVersion: string = require("@medusajs/medusa/package.json").version
const PeriodSchema = z.object({
  start: z.string().datetime({ offset: true }),
  end: z.string().datetime({ offset: true }),
}).strict()

export type Period = { start: string; end: string }

const formatCents = (cents: number): string => `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, "0")}`

export function bridgeIdentity() {
  return { bridge: { name: "reporting-bridge-totals", contract: 1, medusa_version: medusaVersion } }
}

/** A bare request discovers the contract. Any query must contain a complete, bounded ISO period. */
export function parsePeriod(query: Record<string, unknown>): Period | null {
  if (Object.keys(query).length === 0) return null
  const parsed = PeriodSchema.safeParse(query)
  if (!parsed.success) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "Pass both start and end as ISO timestamps with a timezone")
  }
  const start = new Date(parsed.data.start)
  const end = new Date(parsed.data.end)
  const duration = end.getTime() - start.getTime()
  if (!Number.isFinite(duration) || duration <= 0 || duration > 400 * 86_400_000) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "The period must have start before end and span at most 400 days")
  }
  return { start: start.toISOString(), end: end.toISOString() }
}

/** Same counted sale and refund cap as the sales report, restricted to the half-open placement period. */
export function totalsFor(facts: readonly OrderFact[], period: Period) {
  const start = Date.parse(period.start)
  const end = Date.parse(period.end)
  const selected = facts.filter((fact) => {
    const placed = Date.parse(fact.placed_at)
    return placed >= start && placed < end
  })
  const { counted } = summarize(selected, {
    from: dayKey(start),
    to: dayKey(end - 1),
    include_legacy: true,
    exclude_testers: true,
  })
  return {
    source: "rapidfire-medusa",
    timezone: "America/Los_Angeles",
    period: { start: period.start, end: period.end },
    currency: "USD",
    orders: counted.orders,
    gross: formatCents(counted.gross_cents),
    refunds: formatCents(counted.refunded_cents),
    net: formatCents(counted.revenue_cents),
  }
}
