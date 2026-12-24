import { Metadata } from "next"

import ConfirmPanel from "@modules/email/confirm-panel"

export const metadata: Metadata = {
  title: "Confirm email preferences",
  description: "Confirm that you want to receive Rapid Fire email.",
  robots: { index: false, follow: false },
  // The signed link must not travel to other sites in a Referer header.
  referrer: "no-referrer",
}

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> }

export default async function ConfirmEmailPage({ searchParams }: Props) {
  const query = await searchParams
  const raw = query.t
  const token = Array.isArray(raw) ? raw[0] : raw
  return (
    <div className="original-email-wrap content-container flex justify-center py-8 desktop:py-12" data-clarity-mask="True">
      {token ? (
        <ConfirmPanel token={token} />
      ) : (
        <div className="original-email-panel rf-ux-email-status" data-testid="confirm-invalid">
          <h1 className="text-balance font-display text-section-title font-bold">Confirm email preferences</h1>
          <p className="text-prose text-fg">
            This link is not valid. Open Account, then Email preferences, to ask for a new confirmation email.
          </p>
        </div>
      )}
    </div>
  )
}
