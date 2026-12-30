import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { MedusaError, Modules } from "@medusajs/framework/utils"
import { loadEmailRuntimeConfig } from "../../../../lib/email/config"
import { digest, sendEmail } from "../../../../lib/email/send"
import { countRecentEmails, HOUR_MS } from "../../../../lib/email/throttle"
import { EMAIL_CATALOG } from "../../../../lib/shop-settings/definitions"
import { renderEmailPreview } from "../../../../lib/shop-settings/email-preview"

export const TEST_SENDS_PER_HOUR = 5
export const TEST_RESOURCE = "shop-settings-test"

// POST /admin/shop-settings/email-test {template, copy?}: "Send me a test". Goes ONLY to the signed-in staff member's
// own address (read from their account, never from the request), fictional order data, at most 5 per hour.
export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const body = (req.body ?? {}) as { template?: unknown; copy?: unknown }
  const actor = (req as { auth_context?: { actor_id?: string; actor_type?: string } }).auth_context
  if (typeof body.template !== "string" || !EMAIL_CATALOG.some((e) => e.id === body.template)) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "Choose an email from the list.")
  }
  if (actor?.actor_type !== "user" || !actor.actor_id) {
    throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "A test can only be sent to a signed-in staff member.")
  }
  const users = req.scope.resolve(Modules.USER) as { retrieveUser(id: string, config?: Record<string, unknown>): Promise<{ email?: string | null }> }
  const user = await users.retrieveUser(actor.actor_id, { select: ["id", "email"] }).catch(() => null)
  const to = user?.email?.trim().toLowerCase()
  if (!to) throw new MedusaError(MedusaError.Types.INVALID_DATA, "Your staff account has no email address.")

  const config = loadEmailRuntimeConfig()
  const recent = await countRecentEmails(req.scope as never, {
    to, templates: EMAIL_CATALOG.map((e) => e.id), sinceMs: Date.now() - HOUR_MS, cap: TEST_SENDS_PER_HOUR, resourceType: TEST_RESOURCE,
  })
  if (recent >= TEST_SENDS_PER_HOUR) {
    res.status(429).setHeader("Retry-After", "600")
    res.json({ type: "rate_limited", message: `You can send ${TEST_SENDS_PER_HOUR} tests an hour. Try again later.` })
    return
  }
  const rendered = renderEmailPreview(body.template, body.copy, config.storefrontUrl)
  if (!rendered.ok) throw new MedusaError(MedusaError.Types.INVALID_DATA, rendered.error)
  const result = await sendEmail(req.scope as never, {
    to,
    template: body.template,
    rendered: { ...rendered.mail, subject: `[Test] ${rendered.mail.subject}`, headers: undefined },
    idempotencyKey: `shop-settings-test:${body.template}:${digest(to, 8)}:${Date.now()}`,
    trigger: "shop-settings.test",
    resource: { type: TEST_RESOURCE, id: actor.actor_id },
  }, config)
  res.setHeader("Cache-Control", "private, no-store")
  // A plain answer, never the address: "sent", or why nothing went out (no provider, not on the test allow-list, ...).
  res.json({ status: result.status, reason: result.status === "sent" ? null : result.reason, provider: config.provider })
}
