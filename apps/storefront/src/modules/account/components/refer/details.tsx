import type { Offer } from "@lib/data/friends"
import "./refer.css"

import { count, days, dollars } from "./copy"

export { count, days, dollars }

export function Flight() {
  return (
    <svg aria-hidden="true" className="rf-flight" viewBox="0 0 152 74" fill="none">
      <path d="M2 54C37 15 69 68 43 69C14 70 61 18 99 40" stroke="currentColor" strokeWidth="2" strokeDasharray="4 5" />
      <path d="m76 24 69-20-30 60-10-23-29-17Z" fill="currentColor" />
      <path d="m105 41 40-37-48 32-5 22 15-11" fill="currentColor" stroke="var(--fg-base)" strokeWidth="2.5" strokeLinejoin="round" />
    </svg>
  )
}

export function Condition({ terms }: { terms: Offer }) {
  return <>First paid order of {dollars(terms.minimum)} or more in items after discounts and store credit. {terms.hold ? `Points are held for ${days(terms.hold)} after payment.` : "No waiting period after payment."}</>
}
