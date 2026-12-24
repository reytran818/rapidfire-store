import { z } from "@medusajs/framework/zod"

const text = (max: number) => z.string().trim().max(max)

export const AffiliateFields = {
  name: text(120).min(1),
  email: text(254),
  customer_id: z.string().trim().min(1).max(100).nullable(),
  status: z.enum(["pending", "active", "paused", "rejected"]),
  commission_rate_percent: z.number().min(0).max(100).nullable(),
  payout_method: text(120).nullable(),
  payout_details: text(2000).nullable(),
  notes: text(4000).nullable(),
}
