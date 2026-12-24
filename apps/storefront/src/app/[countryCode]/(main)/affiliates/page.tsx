import { Metadata } from "next"

import { getAffiliateConfig } from "@lib/data/affiliate"
import ApplyForm from "@modules/affiliate/apply-form"
import Panel from "@modules/design/components/panel"

export const metadata: Metadata = {
  title: "Become an affiliate",
  description: "Earn a commission on orders from your link. Adults 21 and older only.",
}

export const dynamic = "force-dynamic"

export default async function AffiliatesPage() {
  const config = await getAffiliateConfig()
  const open = !!config?.accept_applications

  return (
    <div className="original-content">
      <header className="bg-band text-white" data-rf-accent="hero">
        <div className="content-container py-8 desktop:py-12">
          <h1 className="text-balance font-display text-display font-bold">Become an affiliate</h1>
        </div>
      </header>
      <div className="content-container py-8 desktop:py-12">
        {!open && (
          <Panel as="p" className="mb-6 max-w-prose border-l-2 border-l-hairline-strong p-4 text-prose" role="status">
            Applications are closed right now. Please check back later.
          </Panel>
        )}
        <div className={open ? "grid gap-8 desktop:grid-cols-2" : "max-w-prose"}>
          <div className="grid content-start gap-4 border-t border-hairline pt-4">
            <p className="text-prose">Earn a commission when people you refer place an order.</p>
            <ul className="flex list-disc flex-col gap-3 pl-5 text-prose text-fg-muted">
              <li>You get a personal link and code. Orders placed after someone follows your link earn you a commission.</li>
              <li>Commission is paid on the item total after discounts, not on shipping or tax, once the order is paid and the refund period has passed.</li>
              <li>The program is for adults 21 and older, and so is everything you share. No health claims, and you must say you earn commission.</li>
              <li>We review every application. Nothing is earned until you are approved.</li>
            </ul>
          </div>
          {open && (
            <Panel className="p-4 small:p-6">
              <ApplyForm />
            </Panel>
          )}
        </div>
      </div>
    </div>
  )
}
