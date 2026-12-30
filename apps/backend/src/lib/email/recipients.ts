import type { AlertKind } from "../shop-settings/definitions"
import type { EmailRuntimeConfig } from "./config"

/** The staff addresses for one kind of alert: the list staff set for it, else the server list. */
export function recipientsFor(config: Pick<EmailRuntimeConfig, "staffRecipients" | "alertRecipients">, kind: AlertKind): string[] {
  return config.alertRecipients?.[kind] ?? config.staffRecipients
}
