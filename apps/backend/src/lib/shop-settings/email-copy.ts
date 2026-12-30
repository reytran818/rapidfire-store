// Staff wording for customer emails (Admin > Shop settings > Emails): subject and one opening line per template.
// Read from the in-process snapshot, so a render never waits for the database and an unusable row changes nothing.
import { emailCopyKey } from "./definitions"
import { stored } from "./snapshot"

export type EmailCopy = { subject?: string; intro?: string }

let preview: Record<string, EmailCopy> | null = null

/** The wording for a template, or undefined (the original email). */
export function copyFor(template: string): EmailCopy | undefined {
  const own = preview?.[template] ?? stored<EmailCopy>(emailCopyKey(template))
  if (!own || (!own.subject && !own.intro)) return undefined
  return own
}

/** Renders with unsaved wording (the live preview and the test send). Always restores, even when `fn` throws. */
export function withCopyOverride<T>(overrides: Record<string, EmailCopy>, fn: () => T): T {
  const before = preview
  preview = overrides
  try {
    return fn()
  } finally {
    preview = before
  }
}
