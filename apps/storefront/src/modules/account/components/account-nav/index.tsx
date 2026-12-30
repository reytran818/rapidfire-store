"use client"

import { useRequestGeneration } from "@lib/hooks/use-request-generation"

import { useEffect, useState } from "react"
import type { HttpTypes } from "@medusajs/types"
import { ArrowRightOnRectangle } from "@medusajs/icons"
import { clx } from "@modules/common/components/ui"
import { unstable_rethrow, useParams, usePathname } from "next/navigation"

import { clearBagSnapshot } from "@lib/bag/snapshot"
import { clearShellHints } from "@lib/context/shell-failure"
import { signout } from "@lib/data/customer"
import LocalizedClientLink from "@modules/common/components/localized-client-link"
import ChevronDown from "@modules/common/icons/chevron-down"
import MapPin from "@modules/common/icons/map-pin"
import Package from "@modules/common/icons/package"
import User from "@modules/common/icons/user"

export function AccountBackLink() {
  const route = usePathname()
  const { countryCode } = useParams() as { countryCode: string }

  if (route === `/${countryCode}/account`) return null

  return (
    <LocalizedClientLink
      href="/account"
      className="rf-account-back min-h-11 w-fit items-center gap-2 text-body text-fg-muted hover:text-fg"
      data-testid="account-main-link"
    >
      <ChevronDown className="rotate-90" />
      Account
    </LocalizedClientLink>
  )
}

const AccountNav = ({ isAffiliate, canRefer, hideOnOverview, addressCount, nextStep }: {
  customer?: HttpTypes.StoreCustomer | null
  isAffiliate?: boolean
  canRefer?: boolean
  hideOnOverview?: boolean
  addressCount?: number
  nextStep?: string | null
}) => {
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const route = usePathname()
  const { countryCode } = useParams() as { countryCode: string }

  const requests = useRequestGeneration([countryCode])
  useEffect(() => { setPending(false) }, [countryCode])
  const handleLogout = async () => {
    const current = requests.begin()
    // The device's copy of the bag belongs to this customer: never show it to
    // the next person (the bag, offline.html).
    setPending(true)
    setError(null)
    try {
      clearBagSnapshot()
      clearShellHints()
      await signout(countryCode)
      if (!current()) return
    } catch (error) {
      unstable_rethrow(error)
      if (!current()) return
      setError("We could not sign you out. Please try again.")
    } finally {
      if (current()) setPending(false)
    }
  }

  const isOverview = route === `/${countryCode}/account`
  if (hideOnOverview && isOverview) return null

  const links = [
    { href: "/account", label: "Overview", testId: "overview-link", icon: <User size={20} /> },
    { href: "/account/orders", label: "Orders", testId: "orders-link", icon: <Package size={20} /> },
    { href: "/account/addresses", label: "Addresses", testId: "addresses-link", icon: <MapPin size={20} />,
      hint: addressCount != null && <><span data-testid="addresses-count" data-value={addressCount}>{addressCount}</span> saved</> },
    { href: "/account/profile", label: "Profile", testId: "profile-link", icon: <User size={20} />,
      hint: nextStep && <span data-testid="customer-profile-completion">{nextStep} (optional)</span> },
    { href: "/account/email-preferences", label: "Email preferences", testId: "email-preferences-link",
      icon: <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><path d="M2 5h20v14H2zM2 5l10 8L22 5" /></svg> },
    ...(canRefer ? [{ href: "/account/refer", label: "Refer a friend", testId: "refer-link", icon: <User size={20} /> }] : []),
    ...(isAffiliate ? [{ href: "/account/affiliate", label: "Affiliate", testId: "affiliate-link", icon: <User size={20} /> }] : []),
  ]
  return (
    <nav className={clx("original-account-nav rf-account-nav", { "hidden desktop:block": !isOverview })} aria-label="Account tasks">
      <div data-testid="account-nav">
        <p className="original-account-nav-title">Account</p>
        <ul data-testid="mobile-account-nav">
          {links.map(({ href, label, icon, testId, hint }) => {
            const path = `/${countryCode}${href}`
            const active = route === path || (href === "/account/orders" && route?.startsWith(path + "/"))
            const mobile = href === "/account/email-preferences" || href === "/account/affiliate" || href === "/account/refer"
            return (
              <li key={href} className={href === "/account" ? "hidden desktop:block" : ""}>
                <LocalizedClientLink href={href} aria-current={active ? "page" : undefined} className="original-account-nav-link" data-testid={testId}>
                  <span aria-hidden="true">{icon}</span>
                  <span data-testid={mobile ? testId + "-mobile" : undefined}>
                    {label}
                    {hint && <small>{hint}</small>}
                  </span>
                </LocalizedClientLink>
              </li>
            )
          })}
          <li>
            <button type="button" onClick={handleLogout} disabled={pending} data-testid="logout-button">
              <ArrowRightOnRectangle />
              {pending ? "Signing out…" : "Sign out"}
            </button>
          </li>
        </ul>
      </div>
      <p role="alert" className="text-danger">{error}</p>
    </nav>
  )
}

export default AccountNav
