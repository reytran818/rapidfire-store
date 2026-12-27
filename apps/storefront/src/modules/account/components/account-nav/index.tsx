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
      className="rf-account-back inline-flex min-h-11 w-fit items-center gap-2 text-body text-fg-muted hover:text-fg desktop:hidden"
      data-testid="account-main-link"
    >
      <ChevronDown className="rotate-90" />
      Account
    </LocalizedClientLink>
  )
}

const AccountNav = ({ isAffiliate, hideOnOverview }: {
  customer?: HttpTypes.StoreCustomer | null
  isAffiliate?: boolean
  hideOnOverview?: boolean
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

  return (
    <nav
      className={clx("original-account-nav rf-account-nav", {
        "hidden desktop:block": !isOverview,
      })}
      aria-label="Account"
    >
      <div className="desktop:hidden" data-testid="mobile-account-nav">
        <div className="text-base-regular">
          <ul>
            <li>
              <LocalizedClientLink
                href="/account/orders"
                className="flex items-center justify-between gap-3 border-b border-hairline py-3"
                data-testid="orders-link"
              >
                <div className="flex items-center gap-x-2">
                  <Package size={20} />
                  <span>Orders</span>
                </div>
                <ChevronDown className="transform -rotate-90" />
              </LocalizedClientLink>
            </li>
            <li>
              <LocalizedClientLink
                href="/account/addresses"
                className="flex items-center justify-between gap-3 border-b border-hairline py-3"
                data-testid="addresses-link"
              >
                <>
                  <div className="flex items-center gap-x-2">
                    <MapPin size={20} />
                    <span>Addresses</span>
                  </div>
                  <ChevronDown className="transform -rotate-90" />
                </>
              </LocalizedClientLink>
            </li>
            <li>
              <LocalizedClientLink
                href="/account/profile"
                className="flex items-center justify-between gap-3 border-b border-hairline py-3"
                data-testid="profile-link"
              >
                <>
                  <div className="flex items-center gap-x-2">
                    <User size={20} />
                    <span>Profile</span>
                  </div>
                  <ChevronDown className="transform -rotate-90" />
                </>
              </LocalizedClientLink>
            </li>
            <li>
              <LocalizedClientLink
                href="/account/email-preferences"
                className="flex items-center justify-between gap-3 border-b border-hairline py-3"
                data-testid="email-preferences-link-mobile"
              >
                <div className="flex items-center gap-x-2">
                  <User size={20} />
                  <span>Email preferences</span>
                </div>
                <ChevronDown className="transform -rotate-90" />
              </LocalizedClientLink>
            </li>
            {isAffiliate && (
              <li>
                <LocalizedClientLink
                  href="/account/affiliate"
                  className="flex items-center justify-between gap-3 border-b border-hairline py-3"
                  data-testid="affiliate-link-mobile"
                >
                  <div className="flex items-center gap-x-2">
                    <User size={20} />
                    <span>Affiliate</span>
                  </div>
                  <ChevronDown className="transform -rotate-90" />
                </LocalizedClientLink>
              </li>
            )}
            <li>
              <button
                type="button"
                className="flex items-center justify-between gap-3 border-b border-hairline py-3 w-full"
                onClick={handleLogout}
              disabled={pending}
                data-testid="logout-button"
              >
                <div className="flex items-center gap-x-2">
                  <ArrowRightOnRectangle />
                  <span>Sign out</span>
                </div>
                <ChevronDown className="transform -rotate-90" />
              </button>
            </li>
          </ul>
        </div>
      </div>
      <div className="hidden desktop:block" data-testid="account-nav">
        <div>
          <div className="pb-4">
            <p className="original-account-nav-title">Account</p>
          </div>
          <div className="text-base-regular">
            <ul className="flex flex-col">
              <li>
                <AccountNavLink
                  href="/account/orders"
                  route={route!}
                  data-testid="orders-link"
                >
                  Orders
                </AccountNavLink>
              </li>
              <li>
                <AccountNavLink
                  href="/account"
                  route={route!}
                  data-testid="overview-link"
                >
                  Overview
                </AccountNavLink>
              </li>
              <li>
                <AccountNavLink
                  href="/account/addresses"
                  route={route!}
                  data-testid="addresses-link"
                >
                  Addresses
                </AccountNavLink>
              </li>
              <li>
                <AccountNavLink
                  href="/account/profile"
                  route={route!}
                  data-testid="profile-link"
                >
                  Profile
                </AccountNavLink>
              </li>
              <li>
                <AccountNavLink
                  href="/account/email-preferences"
                  route={route!}
                  data-testid="email-preferences-link"
                >
                  Email preferences
                </AccountNavLink>
              </li>
              {isAffiliate && (
                <li>
                  <AccountNavLink
                    href="/account/affiliate"
                    route={route!}
                    data-testid="affiliate-link"
                  >
                    Affiliate
                  </AccountNavLink>
                </li>
              )}
              <li className="text-ui-fg-subtle">
                <button
                  type="button"
                  onClick={handleLogout}
                  disabled={pending}
                  data-testid="logout-button"
                >
                  Sign out
                </button>
              </li>
            </ul>
          </div>
        </div>
      </div>
      <p role="alert" className="text-danger">{error}</p>
    </nav>
  )
}

type AccountNavLinkProps = {
  href: string
  route: string
  children: React.ReactNode
  "data-testid"?: string
}

const AccountNavLink = ({
  href,
  route,
  children,
  "data-testid": dataTestId,
}: AccountNavLinkProps) => {
  const { countryCode }: { countryCode: string } = useParams()

  const active = route.split(countryCode)[1] === href
  return (
    <LocalizedClientLink
      href={href}
      aria-current={active ? "page" : undefined}
      className={clx("original-account-nav-link text-ui-fg-subtle hover:text-ui-fg-base", {
        "text-ui-fg-base font-semibold": active,
      })}
      data-testid={dataTestId}
    >
      {children}
    </LocalizedClientLink>
  )
}

export default AccountNav
