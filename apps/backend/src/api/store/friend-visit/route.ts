import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { z } from "@medusajs/framework/zod"
import { loyaltyService } from "../../../lib/loyalty/service"
import { capture, configuration } from "../../../modules/loyalty/lib/friends"

const body = z.object({ code: z.string().max(64).default(""), ticket: z.string().max(64).optional() }).strict()

export async function POST(req: MedusaRequest, res: MedusaResponse) {
  res.setHeader("Cache-Control", "private, no-store")
  const parsed = body.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ offer: null })
  res.json(await loyaltyService(req.scope).friendTransaction(db => capture(db, parsed.data.code, parsed.data.ticket)))
}

export async function GET(req: MedusaRequest, res: MedusaResponse) {
  res.setHeader("Cache-Control", "private, no-store")
  const { active } = await loyaltyService(req.scope).friendTransaction(configuration)
  res.json({ enabled: active })
}
