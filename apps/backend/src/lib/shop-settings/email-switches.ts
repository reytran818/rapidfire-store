import { EMAIL_CATALOG } from "./definitions"
import { stored } from "./snapshot"

/**
 * True when staff switched this email off in Admin > Shop settings. Only emails with a switch on that page can be off;
 * password reset, verify email, order confirmed, cancelled, refunded and staff security mail have none, so this is
 * always false for them (guarded by a test). No stored row means on.
 */
export function emailSwitchedOff(template: string): boolean {
  const entry = EMAIL_CATALOG.find((e) => e.id === template)
  return entry?.optional?.kind === "own" && stored<boolean>(entry.optional.key) === false
}
