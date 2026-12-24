import React, { cache } from "react"
import { retrieveAffiliate } from "@lib/data/affiliate"

import UnderlineLink from "@modules/common/components/interactive-link"

import AccountNav, { AccountBackLink } from "../components/account-nav"
import { HttpTypes } from "@medusajs/types"

interface AccountLayoutProps {
  customer: HttpTypes.StoreCustomer | null
  /** The customer is linked to an affiliate: show the affiliate dashboard link. */
  isAffiliate?: boolean
  children: React.ReactNode
}

export const getAccountAffiliate = cache(async () => Boolean(await retrieveAffiliate()))

const AccountLayout: React.FC<AccountLayoutProps> = ({
  customer,
  isAffiliate,
  children,
}) => {
  return (
    <div className="original-account flex-1" data-testid="account-page" data-clarity-mask="True">
      <div className="content-container mx-auto flex min-h-full flex-col">
        <div className={customer ? "original-account-grid" : "original-account-guest"}>
          {customer && <AccountBackLink />}
          <div className="original-account-body min-w-0 flex-1">{children}</div>
          {customer && <AccountNav isAffiliate={isAffiliate} hideOnOverview />}
        </div>
        <div className="original-account-help flex flex-col gap-6 border-t border-hairline py-8 desktop:flex-row desktop:items-start desktop:justify-between">
          <div>
            <h2 className="font-display text-[1.5rem] font-bold mb-4">Need help?</h2>
            <span className="txt-medium">
              Delivery, returns and our 21+ policy are explained on the
              policy pages.
            </span>
          </div>
          <div className="flex flex-col gap-2">
            <UnderlineLink href="/legal/shipping-returns">
              Shipping and returns
            </UnderlineLink>
            <UnderlineLink href="/legal/age-policy">
              Age verification policy
            </UnderlineLink>
          </div>
        </div>
      </div>
    </div>
  )
}

export default AccountLayout
