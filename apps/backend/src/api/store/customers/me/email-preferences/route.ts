import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys, MedusaError } from "@medusajs/framework/utils"
import { z } from "@medusajs/framework/zod"
import { loadEmailRuntimeConfig } from "../../../../../lib/email/config"
import { parseBody } from "../../../../../lib/email/http"
import { normaliseEmail } from "../../../../../lib/email/marketing-rules"
import {
  requestMarketingOptIn,
  setCartReminders,
  setPreferenceSwitch,
  turnMarketingOff,
  viewPreference,
} from "../../../../../lib/email/preferences"

// The signed-in customer's email preferences. Stored in the email-lifecycle module, NOT in customer
// metadata (which the customer can edit). The customer and the address come only from the auth token and the
// customer record, never from the request body.

const Body = z
  .object({
    marketing: z.boolean().optional(),
    cart_reminders: z.boolean().optional(),
    stock_alerts: z.boolean().optional(),
    reorder_reminders: z.boolean().optional(),
  })
  .strict()

async function loadCustomer(req: AuthenticatedMedusaRequest) {
  const customerId = req.auth_context?.actor_id
  if (!customerId) {
    throw new MedusaError(MedusaError.Types.UNAUTHORIZED, "Customer authentication required")
  }
  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)
  const { data } = await query.graph({
    entity: "customer",
    fields: ["id", "email", "first_name", "has_account"],
    filters: { id: customerId },
  })
  const customer = data[0] as { id: string; email?: string | null; first_name?: string | null; has_account?: boolean } | undefined
  const email = normaliseEmail(customer?.email ?? "")
  if (!customer || !email || !customer.has_account) {
    throw new MedusaError(MedusaError.Types.NOT_FOUND, "Customer not found")
  }
  return { id: customer.id, email, firstName: customer.first_name ?? null }
}

// GET /store/customers/me/email-preferences
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const customer = await loadCustomer(req)
  res.setHeader("Cache-Control", "private, no-store")
  res.json({ preferences: await viewPreference(req.scope, customer.email) })
}

// POST /store/customers/me/email-preferences { marketing?: boolean, cart_reminders?: boolean }
//   marketing: true   starts the double opt-in (a confirmation email goes to the account address; nothing is
//                     marketed until the link in it is used). false: off at once.
//   cart_reminders    off at once. On is immediate unless the address unsubscribed (then it needs the
//                     confirmation email, like marketing).
export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const body = parseBody(Body, req.body)
  const customer = await loadCustomer(req)
  res.setHeader("Cache-Control", "private, no-store")
  let confirmation: "sent" | "pending" | "not_sent" | null = null
  let notice: string | null = null

  if (body.marketing === false) {
    await turnMarketingOff(req.scope, { email: customer.email, customerId: customer.id })
  }
  // The stock-alert and reorder switches are plain on/off (no confirmation email), except turning one back on for an
  // address that unsubscribed, which is refused here: that goes through the marketing confirmation instead.
  for (const field of ["stock_alerts", "reorder_reminders"] as const) {
    const enabled = body[field]
    if (enabled === undefined) continue
    const out = await setPreferenceSwitch(req.scope, { email: customer.email, customerId: customer.id, field, enabled })
    if (!out.ok) {
      notice = "This address unsubscribed from email. Turn marketing email back on first, then these switches."
    }
  }
  if (body.cart_reminders !== undefined) {
    const out = await setCartReminders(req.scope, {
      email: customer.email,
      customerId: customer.id,
      enabled: body.cart_reminders,
    })
    if (!out.ok) {
      // Unsubscribed earlier: coming back goes through the confirmation email.
      body.marketing = true
    }
  }
  if (body.marketing === true) {
    const out = await requestMarketingOptIn(
      req.scope,
      { email: customer.email, customerId: customer.id, firstName: customer.firstName, source: "account" },
      loadEmailRuntimeConfig()
    )
    if (!out.ok) {
      notice =
        out.reason === "throttled"
          ? "Please wait a little before asking for another confirmation email."
          : "This address cannot be subscribed from the account. Contact us if you think that is a mistake."
    } else if (out.state === "pending") {
      // "sent": a new confirmation email went out. "pending": one went out recently. "not_sent": none could be
      // sent now (no email provider, or the address is not allowed in this environment).
      confirmation = out.emailSent ? "sent" : out.alreadyPending ? "pending" : "not_sent"
    }
  }

  res.json({ preferences: await viewPreference(req.scope, customer.email), confirmation, notice })
}
