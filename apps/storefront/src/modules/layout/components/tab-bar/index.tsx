"use client"

import { useBag } from "@lib/context/bag-context"
import { useShell } from "@lib/context/shell-context"
import { SEARCH_PARAM, useUrlOverlay } from "@lib/hooks/use-url-overlay"
import LocalizedClientLink from "@modules/common/components/localized-client-link"
import { clsx as clx } from "clsx"
import { BagIcon, SearchIcon, UserIcon } from "@modules/design/components/icons"
import { usePathname } from "next/navigation"
import { useStaticSearchParams as useSearchParams } from "@lib/hooks/use-url-search"
import { useMeasuredHeight } from "@lib/hooks/measure-height"
import { ReactNode, useEffect, useState } from "react"

/** The count may move on every tap; the polite announcement waits until it has been still this long. */
export const ANNOUNCE_DELAY_MS = 800

type TabId = "shop" | "search" | "bag" | "account"
const ORDER: TabId[] = ["shop", "search", "bag", "account"]

const StoreIcon = ({ size = 24 }: { size?: number }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={1.6}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden
    focusable={false}
  >
    <path d="M4 10.5 12 4l8 6.5V20H4v-9.5Z" />
    <path d="M9.5 20v-5.5h5V20" />
  </svg>
)

/**
 * Phone tab bar (below 768px, docs/ux-design/app-shell.md section 5): Shop, Search, Cart with its count, Account.
 * Sale is reached from the category strip and the menu. The floating "View cart" bar is gone (owner question 57,
 * decided A): the badged Cart tab is the cart signal. Its count is `bag.liveCount` (owner direction 2026-12-04, amending
 * question 57): it goes up the moment an add is made, settles to the server cart and rolls back when a change is
 * refused. Before /api/shell answers (`useShell().ready`) there is no badge and no number, and a restored local copy
 * never reaches the badge, its name or its announcement. The polite announcement waits until the count has been still
 * for ANNOUNCE_DELAY_MS, so quick taps are announced once. Fixed to the bottom, safe-area aware (`padding-bottom` is the
 * inset; the bar itself is --rf-tabbar-h tall). `--rf-bottom-offset` in
 * globals.css is the space it takes, which the mobile checkout bar and the
 * toasts sit above. The active tab is the action colour with a bar that slides
 * under it. The bag tab is the landing point of the add-to-bag thumbnail.
 * Desktop keeps the header.
 */
export default function TabBar() {
  const bag = useBag()
  const { ready } = useShell()
  const overlay = useUrlOverlay()
  const pathname = usePathname()
  const search = useSearchParams()

  const path = pathname.replace(/^\/[a-z]{2}(?=\/|$)/, "") || "/"
  const searchOpen = search.get(SEARCH_PARAM) === "1"

  const active: TabId = bag.isOpen
    ? "bag"
    : searchOpen
    ? "search"
    : path.startsWith("/account")
    ? "account"
    : path === "/cart"
    ? "bag"
    : "shop"

  const index = ORDER.indexOf(active)
  // Badge, name and announcement: the server cart plus this session's pending changes, only once the shell has
  // answered. Never a restored local copy (owner direction 2026-12-04, amending question 57).
  const confirmed = ready && typeof bag.liveCount === "number" ? bag.liveCount : null
  const status = confirmed ? `${confirmed} in cart` : ""
  const [announced, setAnnounced] = useState(status)
  useEffect(() => {
    const timer = window.setTimeout(() => setAnnounced(status), ANNOUNCE_DELAY_MS)
    return () => window.clearTimeout(timer)
  }, [status])

  // The bar grows with the text size; the mini-cart, sticky footers and toasts sit above its real height.
  // The measured height is published as its own property: the bar's minimum stays the rem token.
  const measureTabs = useMeasuredHeight<HTMLUListElement>("--rf-tabbar-measured")

  const item = (
    id: TabId,
    label: string,
    icon: ReactNode,
    extra: { href?: string; onClick?: () => void; badge?: ReactNode; popup?: boolean; label?: string }
  ) => {
    const isActive = active === id
    // On the cart page the Cart tab is the current page; its drawer counts as open only when it really is.
    const isPage = id === "bag" && isActive && !bag.isOpen
    const cls = clx(
      "rf-tab relative flex min-h-tabbar flex-col items-center justify-center gap-0.5 px-1 font-ui text-micro font-medium",
      isActive ? "text-fg" : "text-fg-muted"
    )
    // The label comes first in the document and is drawn below the icon (`order-last`): the Cart badge number is
    // visible text, and "3 Cart" in document order did not match the name "Cart, 3 items" (WCAG 2.5.3).
    const inner = (
      <>
        {/* Capped by the tab's own width (17% of it): at 200% text "Account" would be wider than a quarter of a
            320-430 px screen and was clipped. Below the cap the label keeps the micro token, so it still grows with the
            shopper's text size until it reaches the tab's width. */}
        <span data-tab-label className="order-last max-w-full break-words text-center [font-size:min(var(--rf-fs-micro),17cqi)]">{label}</span>
        {/* A space between the label and the badge: axe joins adjacent text without one, so "Cart" and "3" read as
            "Cart3", which the name "Cart, 3 items" does not contain (WCAG 2.5.3). Flex layout does not render it. */}
        {" "}
        <span className="relative">
          {icon}
          {extra.badge}
        </span>
      </>
    )
    return (
      <li key={id} className="min-w-0 flex-1 basis-0 [container-type:inline-size]">
        {extra.href ? (
          <LocalizedClientLink
            href={extra.href}
            aria-current={isActive ? "page" : undefined}
            className={clx(cls, "w-full")}
            data-testid={`tab-${id}`}
          >
            {inner}
          </LocalizedClientLink>
        ) : (
          <button
            type="button"
            onClick={extra.onClick}
            aria-label={extra.label}
            aria-haspopup={extra.popup ? "dialog" : undefined}
            aria-current={isPage ? "page" : undefined}
            aria-expanded={extra.popup ? isActive && !isPage : undefined}
            className={clx(cls, "w-full")}
            data-testid={`tab-${id}`}
            data-bag-target={id === "bag" ? "tab" : undefined}
          >
            {inner}
          </button>
        )}
      </li>
    )
  }

  return (
    <nav
      aria-label="Primary"
      data-testid="tab-bar"
      className="fixed inset-x-0 bottom-0 z-tabbar border-t border-hairline bg-canvas small:hidden"
      style={{
        paddingBottom: "env(safe-area-inset-bottom, 0px)",
        paddingLeft: "env(safe-area-inset-left, 0px)",
        paddingRight: "env(safe-area-inset-right, 0px)",
        viewTransitionName: "rf-tabbar",
      }}
    >
      <span
        aria-hidden
        className="rf-tab-indicator absolute left-0 top-0 h-[3px] w-1/4 bg-action"
        style={{ transform: `translateX(${index * 100}%)` }}
      />
      <ul ref={measureTabs} className="flex">
        {item("shop", "Shop", <StoreIcon />, { href: "/" })}
        {item("search", "Search", <SearchIcon size={24} />, {
          onClick: () => overlay.open(SEARCH_PARAM, "1"),
          popup: true,
        })}
        {item("bag", "Cart", <BagIcon size={24} />, {
          onClick: bag.openBag,
          popup: true,
          label: confirmed === null ? "Cart" : `Cart, ${confirmed} ${confirmed === 1 ? "item" : "items"}`,
          badge:
            confirmed === null ? null : (
              <span
                key={bag.bump}
                aria-hidden
                hidden={confirmed === 0}
                data-testid="tab-bag-count"
                data-count={confirmed}
                className={clx(
                  "absolute -right-2.5 -top-1.5 min-h-4 min-w-4 items-center justify-center rounded-chip bg-action px-1 font-mono text-micro font-bold leading-none text-action-fg",
                  confirmed === 0 ? "hidden" : "flex",
                  bag.bump > 0 && "rf-bump"
                )}
              >
                {confirmed > 99 ? "99+" : confirmed}
              </span>
            ),
        })}
        {item("account", "Account", <UserIcon size={24} />, { href: "/account" })}
      </ul>
      <span className="sr-only" role="status">
        {announced}
      </span>
    </nav>
  )
}
