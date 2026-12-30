import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { annotateAudit } from "../../../../../lib/staff/gate"
import { parseOrThrow } from "../../../../../lib/affiliate/http"
import { settingsSchema } from "../../../../../lib/friend-rewards/rules"
import { loyaltyService } from "../../../../../lib/loyalty/service"
import { configuration, overview, save } from "../../../../../modules/loyalty/lib/friends"

export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  res.setHeader("Cache-Control", "private, no-store")
  const service = loyaltyService(req.scope)
  res.json(await service.friendTransaction(overview))
}

export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const terms = parseOrThrow(settingsSchema, req.body)
  const service = loyaltyService(req.scope)
  // Lock, read the old terms and save in ONE transaction, so two saves at once log the right "from" value.
  const before = await service.friendTransaction(async db => {
    await db.execute("select pg_advisory_xact_lock(hashtext('friend_setting'))")
    const { terms: old } = await configuration(db)
    await save(db, terms)
    return old
  })
  // Numbers only, no personal data: the activity log shows what changed.
  const changed = Object.fromEntries((Object.keys(terms) as (keyof typeof terms)[])
    .filter(key => before[key] !== terms[key]).map(key => [key, { from: before[key], to: terms[key] }]))
  if (Object.keys(changed).length === 0) return res.json({ terms })
  annotateAudit(res, {
    action: "friend_referrals.settings_changed",
    summary: `Friend referrals ${terms.enabled ? "on" : "off"}, ${terms.sender} and ${terms.friend} points, ${Object.keys(changed).length} change(s)`,
    changes: changed,
  })
  res.json({ terms })
}
