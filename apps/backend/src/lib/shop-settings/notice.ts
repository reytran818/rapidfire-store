import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { loadEmailRuntimeConfig } from "../email/config"
import { digest, sendEmail } from "../email/send"
import { renderStaffSecurityAlert, STAFF_SECURITY_TEMPLATE } from "../staff/security-email"

/**
 * Who must hear that an alert list changed: the old and the new security list together, so an attacker who swaps the
 * lists cannot also silence the notice. Pure, unit tested.
 */
export function noticeRecipients(input: { oldList: string[]; newList: string[]; oldSecurity: string[]; newSecurity: string[]; key: string }): string[] {
  const all = new Set<string>([...input.oldSecurity, ...input.newSecurity])
  // A security list change must also reach the list that was replaced, and the new one.
  if (input.key === "alerts.security") for (const e of [...input.oldList, ...input.newList]) all.add(e)
  return [...all].map((e) => e.trim().toLowerCase()).filter(Boolean)
}

const mask = (email: string) => email.replace(/^(.).*(@.*)$/, "$1***$2")

/** Emails the security notice. Never throws: a failed email must not undo a saved setting. */
export async function sendAlertListNotice(
  scope: Pick<MedusaContainer, "resolve">,
  input: { key: string; oldList: string[]; newList: string[]; oldSecurity: string[]; newSecurity: string[]; /** Unique per saved change: a version would repeat after a reset (set, reset, set again) and the notice would be skipped. */ changeId: string }
): Promise<number> {
  try {
    const config = loadEmailRuntimeConfig()
    const label = input.key.replace("alerts.", "").replace(/_/g, " ")
    const added = input.newList.filter((e) => !input.oldList.includes(e)).map(mask)
    const removed = input.oldList.filter((e) => !input.newList.includes(e)).map(mask)
    const rendered = renderStaffSecurityAlert(
      {
        kind: "alert_list_changed",
        title: `The "${label}" alert list was changed`,
        detail: "Staff changed who receives this alert in Admin > Shop settings. Addresses are partly hidden here.",
        rows: [["Alert", label], ["Added", added.join(", ") || "none"], ["Removed", removed.join(", ") || "none"], ["Addresses now", String(input.newList.length)]],
        adminUrl: `${config.backendUrl}/app/activity`,
      },
      { storefrontUrl: config.storefrontUrl, complianceFooter: config.complianceFooter, supportEmail: config.supportEmail }
    )
    let sent = 0
    for (const to of noticeRecipients(input)) {
      const result = await sendEmail(scope as never, {
        to, template: STAFF_SECURITY_TEMPLATE, rendered,
        idempotencyKey: `${STAFF_SECURITY_TEMPLATE}:alert-list:${input.key}:${input.changeId}:${digest(to, 10)}`,
        trigger: "shop-settings.alert_list_changed",
      }, config)
      if (result.status === "sent") sent++
    }
    return sent
  } catch (error) {
    try { (scope.resolve(ContainerRegistrationKeys.LOGGER) as { warn(m: string): void }).warn(`[shop-settings] alert list notice not sent (${(error as Error).name})`) } catch { /* no logger */ }
    return 0
  }
}
