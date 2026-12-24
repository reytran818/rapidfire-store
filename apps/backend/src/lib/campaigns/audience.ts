import type EmailLifecycleModuleService from "../../modules/email-lifecycle/service"
import { normaliseEmail } from "../email/marketing-rules"
import { suppressionHash } from "../email/suppression-hash"

// Who may receive a promotional campaign: an address with CONFIRMED marketing consent (double opt-in) that is not on
// the suppression list. One definition shared by the campaign page (count), the send (batches) and the opted-in audience
// export, so what staff see counted is exactly what is sent and exported. Reads the consent tables only
// (email_preference, email_suppression); customer metadata, which a customer can edit, is never consulted.
//
// The send path (marketing.ts) re-checks every recipient at send time, so a change after this page was read still holds.

type Svc = Pick<EmailLifecycleModuleService, "listEmailPreferences" | "listEmailSuppressions">

export const AUDIENCE_PAGE = 200
/** Hard stop for a full scan (count or export): far above this store's list, below an unbounded loop. */
export const AUDIENCE_MAX = 500_000

export type AudienceMember = { preference_id: string; email: string; customer_id: string | null }

type PrefRow = { id: string; email: string; customer_id?: string | null; marketing?: string }
type SuppressionRow = { email: string }

/** Which of these addresses are suppressed? A row holds the plain address, or a hash after a data erasure. */
export async function suppressedAmong(svc: Svc, emails: string[]): Promise<Set<string>> {
  const out = new Set<string>()
  if (!emails.length) {
    return out
  }
  const hashes = new Map(emails.map((e) => [suppressionHash(e), e]))
  const rows = (await svc.listEmailSuppressions(
    { email: [...emails, ...hashes.keys()] },
    { take: emails.length * 2 + 10 }
  )) as unknown as SuppressionRow[]
  const plain = new Set(emails)
  for (const row of rows) {
    if (plain.has(row.email)) {
      out.add(row.email)
    } else if (hashes.has(row.email)) {
      out.add(hashes.get(row.email) as string)
    }
  }
  return out
}

/**
 * The next eligible recipients after `after` (an email_preference id, ascending), at most `limit`. `next_cursor` is the
 * last preference id scanned, or null when the list is exhausted. A page can hold fewer than `limit` members and still
 * have a cursor (suppressed or malformed rows are skipped); callers loop until the cursor is null or they have enough.
 */
export async function audiencePage(
  svc: Svc,
  options: { after?: string | null; limit?: number } = {}
): Promise<{ members: AudienceMember[]; next_cursor: string | null }> {
  const limit = Math.min(Math.max(options.limit ?? AUDIENCE_PAGE, 1), AUDIENCE_PAGE)
  const filters: Record<string, unknown> = { marketing: "confirmed" }
  if (options.after) {
    filters.id = { $gt: options.after }
  }
  const rows = (await svc.listEmailPreferences(filters, { take: limit, order: { id: "ASC" } })) as unknown as PrefRow[]
  const emails = rows.map((r) => normaliseEmail(r.email)).filter((e): e is string => Boolean(e))
  const suppressed = await suppressedAmong(svc, emails)
  const members: AudienceMember[] = []
  for (const row of rows) {
    const email = normaliseEmail(row.email)
    if (email && !suppressed.has(email)) {
      members.push({ preference_id: row.id, email, customer_id: row.customer_id ?? null })
    }
  }
  return { members, next_cursor: rows.length === limit ? rows[rows.length - 1].id : null }
}

export async function collectAudience(svc: Svc, max = AUDIENCE_MAX): Promise<AudienceMember[]> {
  const out: AudienceMember[] = []
  let cursor: string | null = null
  do {
    const page: Awaited<ReturnType<typeof audiencePage>> = await audiencePage(svc, { after: cursor })
    out.push(...page.members)
    cursor = page.next_cursor
  } while (cursor && out.length < max)
  return out.slice(0, max)
}

export async function countAudience(svc: Svc, max = AUDIENCE_MAX): Promise<number> {
  return (await collectAudience(svc, max)).length
}

export type ConsentView = { marketing: "none" | "pending" | "confirmed"; suppressed: boolean }
export type ConsentLookup = (email: string | null | undefined) => ConsentView

/**
 * Every preference and suppression row read once, for the customer export's `marketing_consent` and `suppressed`
 * columns. An address with no preference row has no consent ("none").
 */
export async function consentIndex(svc: Svc): Promise<ConsentLookup> {
  const consent = new Map<string, ConsentView["marketing"]>()
  const suppressed = new Set<string>()
  let skip = 0
  for (;;) {
    const rows = (await svc.listEmailPreferences({}, { take: 1000, skip, order: { id: "ASC" } })) as unknown as PrefRow[]
    for (const row of rows) {
      const email = normaliseEmail(row.email)
      if (email) {
        consent.set(email, (row.marketing as ConsentView["marketing"]) ?? "none")
      }
    }
    if (rows.length < 1000 || skip > AUDIENCE_MAX) break
    skip += 1000
  }
  skip = 0
  for (;;) {
    const rows = (await svc.listEmailSuppressions({}, { take: 1000, skip, order: { id: "ASC" } })) as unknown as SuppressionRow[]
    for (const row of rows) {
      suppressed.add(row.email)
    }
    if (rows.length < 1000 || skip > AUDIENCE_MAX) break
    skip += 1000
  }
  return (raw) => {
    const email = normaliseEmail(raw ?? "")
    if (!email) {
      return { marketing: "none", suppressed: false }
    }
    return {
      marketing: consent.get(email) ?? "none",
      suppressed: suppressed.has(email) || suppressed.has(suppressionHash(email)),
    }
  }
}
