import { Metadata } from "next"

import { lookupUnsubscribe, type UnsubscribeInfo } from "@lib/data/email-preferences"
import UnsubscribePanel from "@modules/email/unsubscribe-panel"

export const metadata: Metadata = {
  title: "Email preferences",
  description: "Unsubscribe from Rapid Fire reminder and marketing email.",
  robots: { index: false, follow: false },
  // The signed link must not travel to other sites in a Referer header.
  referrer: "no-referrer",
}

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> }

// The link in a reminder or offer email lands here. No login. The page only reads (a masked address); the
// button unsubscribes.
export default async function UnsubscribePage({ searchParams }: Props) {
  const query = await searchParams
  const raw = query.t
  const token = Array.isArray(raw) ? raw[0] : raw
  const info: UnsubscribeInfo = token ? await lookupUnsubscribe(token) : { valid: false }

  return (
    <div className="original-email-wrap content-container flex justify-center py-8 desktop:py-12" data-clarity-mask="True">
      {info.valid && token ? (
        <UnsubscribePanel token={token} email={info.email ?? "this address"} alreadyUnsubscribed={Boolean(info.unsubscribed)} />
      ) : (
        <div className="original-email-panel rf-ux-email-status" data-testid="unsubscribe-invalid">
          <h1 className="text-balance font-display text-section-title font-bold">Email preferences</h1>
          <p className="text-prose text-fg">
            {info.unreachable
              ? "We could not check this link right now. Please try again in a minute."
              : "This link is not valid. Use the unsubscribe link in the latest email, or sign in and open Account, then Email preferences."}
          </p>
        </div>
      )}
    </div>
  )
}
