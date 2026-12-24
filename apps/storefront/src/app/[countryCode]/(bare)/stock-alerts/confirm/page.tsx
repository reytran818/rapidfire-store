import { Metadata } from "next"

import StockAlertConfirmPanel from "@modules/email/stock-alert-confirm-panel"

export const metadata: Metadata = {
  title: "Confirm your back-in-stock request",
  description: "Confirm one email when a Rapid Fire item is back in stock.",
  robots: { index: false, follow: false },
  // The signed link must not travel to other sites in a Referer header.
  referrer: "no-referrer",
}

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> }

export default async function ConfirmStockAlertPage({ searchParams }: Props) {
  const query = await searchParams
  const raw = query.t
  const token = Array.isArray(raw) ? raw[0] : raw
  return (
    <div className="original-email-wrap content-container flex justify-center py-8 desktop:py-12" data-clarity-mask="True">
      {token ? (
        <StockAlertConfirmPanel token={token} />
      ) : (
        <div className="original-email-panel rf-ux-email-status" data-testid="stock-alert-confirm-invalid">
          <h1 className="text-balance font-display text-section-title font-bold">Confirm your request</h1>
          <p className="text-prose text-fg">
            This link is not valid. Ask again from the product page.
          </p>
        </div>
      )}
    </div>
  )
}
