import { loadEmailRuntimeConfig, type EmailRuntimeConfig } from "../email/config"
import { digest, sendEmail, type ResolverContainer } from "../email/send"
import { overHourlyLimit } from "../email/throttle"
import { renderStaffInvite, STAFF_INVITE_TEMPLATE } from "../../modules/email/templates/staff-invite"
import type { StaffInviteView } from "./invites"
import { ROLE_LABELS } from "./roles"

/** Per address and hour, so pressing "New link" again and again cannot fill somebody's inbox. */
export const INVITE_EMAILS_PER_HOUR = 5

function until(iso: string | null): string | null {
  const date = iso ? new Date(iso) : null
  return date && !Number.isNaN(date.getTime())
    ? `${new Intl.DateTimeFormat("en-US", { dateStyle: "long", timeStyle: "short", timeZone: "America/Los_Angeles" }).format(date)} Pacific time`
    : null
}

/**
 * Emails the accept link. True only when the mail service took it: the Staff page then says so, and otherwise asks the
 * inviter to pass the link on. Never throws, because the invite itself is already made. The token is never logged or
 * stored (the notification row keeps the subject only).
 */
export async function emailStaffInvite(
  scope: ResolverContainer,
  invite: Pick<StaffInviteView, "id" | "email" | "role" | "expires_at">,
  token: string,
  config: EmailRuntimeConfig = loadEmailRuntimeConfig()
): Promise<boolean> {
  try {
    if (!invite.role || config.provider === "none") return false
    const limited = await overHourlyLimit(scope, { to: invite.email, templates: [STAFF_INVITE_TEMPLATE], limit: INVITE_EMAILS_PER_HOUR })
    if (limited.over) return false
    const rendered = renderStaffInvite(
      {
        email: invite.email,
        roleLabel: ROLE_LABELS[invite.role],
        inviteUrl: `${config.backendUrl}/app/invite?token=${encodeURIComponent(token)}`,
        expires: until(invite.expires_at),
      },
      { storefrontUrl: config.storefrontUrl, complianceFooter: config.complianceFooter, supportEmail: config.supportEmail }
    )
    const result = await sendEmail(
      scope,
      {
        to: invite.email,
        template: STAFF_INVITE_TEMPLATE,
        rendered,
        idempotencyKey: `${STAFF_INVITE_TEMPLATE}:${invite.id}:${digest(token)}`,
        trigger: "staff.invite",
        resource: { type: "invite", id: invite.id },
      },
      config
    )
    return result.status === "sent"
  } catch {
    return false
  }
}
