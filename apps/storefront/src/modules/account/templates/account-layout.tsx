import { cache, Suspense, type ReactNode } from "react"
import type { HttpTypes } from "@medusajs/types"
import { retrieveAffiliate } from "@lib/data/affiliate"
import { acceptsInvites } from "@lib/data/friends"
import LocalizedClientLink from "@modules/common/components/localized-client-link"
import AccountNav, { AccountBackLink } from "../components/account-nav"
import { profileStep } from "../components/overview/dashboard"

type NavigationProps = { customer: HttpTypes.StoreCustomer; hideOnOverview?: boolean }

const getAccountAffiliate = cache(async () => Boolean(await retrieveAffiliate().catch(() => null)))

// True only while referrals AND rewards are on. This is the light public check on purpose: the full read behind the card and
// the page takes the shop-wide data lock, which cart writes wait for, so it must not run on every account page.
const getAccountRefer = cache(async () => acceptsInvites().catch(() => false))

async function LinkedNav(props: React.ComponentProps<typeof AccountNav>) {
  const [isAffiliate, canRefer] = await Promise.all([getAccountAffiliate(), getAccountRefer()])
  return <AccountNav {...props} isAffiliate={isAffiliate} canRefer={canRefer} />
}

export function Navigation({ customer, hideOnOverview }: NavigationProps) {
  const props = { hideOnOverview, addressCount: customer.addresses?.length, nextStep: profileStep(customer) }
  return (
    <Suspense fallback={<AccountNav {...props} />}>
      <LinkedNav {...props} />
    </Suspense>
  )
}

export default function AccountLayout({ customer, children }: {
  customer: HttpTypes.StoreCustomer | null
  children: ReactNode
}) {
  return (
    <div className="original-account flex-1" data-testid="account-page" data-clarity-mask="True">
      <div className="content-container mx-auto flex min-h-full flex-col">
        <div className={customer ? "original-account-grid" : "original-account-guest"}>
          {customer && <AccountBackLink />}
          <div className="original-account-body min-w-0 flex-1">{children}</div>
          {customer && <Navigation customer={customer} hideOnOverview />}
        </div>
        <aside className="original-account-help" aria-label="Account help">
          <h2>Need help?</h2>
          <LocalizedClientLink href="/legal/shipping-returns">Shipping and returns</LocalizedClientLink>
          <LocalizedClientLink href="/legal/age-policy">Age verification policy</LocalizedClientLink>
        </aside>
      </div>
    </div>
  )
}
