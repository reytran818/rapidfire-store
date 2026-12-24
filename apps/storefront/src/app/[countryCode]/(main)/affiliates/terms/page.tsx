import { Metadata } from "next"


export const metadata: Metadata = { title: "Affiliate terms" }

// PLACEHOLDER. The owner and counsel must supply the final text before launch (docs/owner-decisions.md, affiliate item).
// Nothing below is legal advice.
export default function AffiliateTermsPage() {
  return (
    <div className="original-content">
      <header className="bg-band text-white" data-rf-accent="hero">
        <div className="content-container py-8 desktop:py-12">
          <h1 className="text-balance font-display text-display font-bold">Affiliate terms</h1>
        </div>
      </header>
      <div className="content-container py-8 desktop:py-12">
        <div className="flex max-w-[65ch] flex-col gap-4 border-t border-hairline pt-4 text-prose">
          <p>
            These are draft terms. The final affiliate agreement will be published here before the program opens to the
            public.
          </p>
          <ul className="flex list-disc flex-col gap-y-2 pl-5">
            <li>Adults only: you must be 21 or older, and you may not direct content at, or share it with, anyone under 21.</li>
            <li>Disclosure: say clearly, near the link, that you earn a commission on orders.</li>
            <li>No health or medical claims, and no claims about effects or potency.</li>
            <li>No self-referral: orders by you, or under your email or account, earn no commission.</li>
            <li>
              Commission is calculated on the item total after discounts, excluding shipping and tax. It is payable after the
              order is paid in full and the refund period has passed, and it is reduced or reversed if the order is cancelled or
              refunded.
            </li>
            <li>We may pause or end an affiliate account and withhold commission for orders that break these terms.</li>
            <li>Payouts are made by hand, using the method you give us.</li>
          </ul>
        </div>
      </div>
    </div>
  )
}
