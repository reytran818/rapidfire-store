// Renders one email with synthetic data (example.com) and optionally unsaved wording: the live preview and the test
// send of Admin > Shop settings. Uses the same renderers customers get, so what staff see is what is sent.
import { previewMessages } from "../../scripts/preview-emails"
import type { RenderedEmail } from "../../modules/email/templates"
import { EMAIL_CATALOG, emailCopyKey, settingDef, validateValue } from "./definitions"
import { withCopyOverride, type EmailCopy } from "./email-copy"

export type PreviewResult = { ok: true; mail: RenderedEmail } | { ok: false; error: string }

export function renderEmailPreview(template: string, draft: unknown, storefrontUrl: string): PreviewResult {
  const entry = EMAIL_CATALOG.find((e) => e.id === template)
  if (!entry) return { ok: false, error: "Unknown email." }
  let overrides: Record<string, EmailCopy> = {}
  if (draft !== undefined && draft !== null) {
    if (!entry.editable) return { ok: false, error: "The wording of this email cannot be changed." }
    const checked = validateValue(settingDef(emailCopyKey(template))!, draft)
    if (!checked.ok) return { ok: false, error: checked.error }
    overrides = { [template]: checked.value as EmailCopy }
  }
  const mail = withCopyOverride(overrides, () => previewMessages(true)[template])
  if (!mail) return { ok: false, error: "This email has no preview." }
  const base = storefrontUrl.replace(/\/+$/, "")
  return { ok: true, mail: { ...mail, html: mail.html.split("https://example.com/brand/email/").join(`${base}/brand/email/`) } }
}
