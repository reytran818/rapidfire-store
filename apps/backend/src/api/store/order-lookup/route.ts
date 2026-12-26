import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"
import { z } from "@medusajs/framework/zod"
import { clientIpOf, ipDigest } from "../../../lib/client-ip"
import { parseBody } from "../../../lib/email/http"
import { normaliseEmail } from "../../../lib/email/marketing-rules"
import { digest } from "../../../lib/email/send"
import { FixedWindowLimiter, sendTooManyRequests } from "../../../lib/rate-limit"
import { rateAddress } from "../../../lib/reviews/ip"
import { lookUpOrder, normaliseOrderNumber } from "./lookup"

const Body = z.object({ order_number: z.string().max(60), email: z.string().max(254) }).strict()

const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE

/** Every question of one network. All of these are closed while the shared store is down: this page can wait, a guessing run must not. */
const perNetwork = new FixedWindowLimiter(15 * MINUTE, 20, 10_000, "order-lookup-ip", "closed")

// Order numbers are counted up, so whoever knows an email address could try them all, and whoever knows a number could try addresses.
// These budgets stop that. They count wrong pairs only, so nobody runs out by looking at an order of their own. The first one keeps a
// single network from using up what an address has in all, which would lock its owner out for a day.
const perEmailHere = new FixedWindowLimiter(DAY, 20, 10_000, "order-lookup-email-ip", "closed")
const perEmail = new FixedWindowLimiter(DAY, 60, 10_000, "order-lookup-email", "closed")
const perNumber = new FixedWindowLimiter(15 * MINUTE, 60, 10_000, "order-lookup-number", "closed")

/**
 * POST /store/order-lookup { order_number, email }: where is my order, for somebody without an account. A wrong number and a
 * wrong email get the same answer.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  res.setHeader("Cache-Control", "no-store")
  const body = parseBody(Body, req.body)
  const number = normaliseOrderNumber(body.order_number)
  const email = normaliseEmail(body.email)
  if (!number) throw new MedusaError(MedusaError.Types.INVALID_DATA, "order_number: an order number is required")
  if (!email) throw new MedusaError(MedusaError.Types.INVALID_DATA, "email: a valid email address is required")

  const refuse = (retryAfterMs: number) => sendTooManyRequests(res, retryAfterMs, "Too many tries. Please wait a while and try again.")
  // An IPv6 customer has a whole /64 of addresses. Callers whose address is not known count as one network.
  const ip = clientIpOf(req as never)
  const network = ip ? ipDigest(rateAddress(ip)) : "unknown"
  const visit = await perNetwork.hit(network)
  if (!visit.allowed) return refuse(visit.retryAfterMs)

  const taken: Array<() => Promise<unknown>> = []
  const giveBack = () => Promise.all(taken.map((give) => give()))
  for (const [limiter, key] of [[perEmailHere, `${email} ${network}`], [perEmail, email], [perNumber, number]] as const) {
    const { allowed, retryAfterMs } = await limiter.hit(digest(key, 24))
    if (!allowed) {
      await giveBack()
      return refuse(retryAfterMs)
    }
    taken.push(() => limiter.hit(digest(key, 24), undefined, -1))
  }

  const order = await lookUpOrder(req.scope, number, email).catch(async (error) => {
    await giveBack()
    throw error
  })
  if (!order) {
    res.status(404).json({ type: "not_found", message: "We could not find an order with that number and email." })
    return
  }
  await giveBack()
  res.json({ order })
}
