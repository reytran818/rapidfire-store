"use client"

import { MENU_PARAM, useUrlOverlay } from "@lib/hooks/use-url-overlay"
import LocalizedClientLink from "@modules/common/components/localized-client-link"
import Overlay from "@modules/common/components/overlay"
import { clsx as clx } from "clsx"
import { ChevronDownIcon, CloseIcon } from "@modules/design/components/icons"
import { useStaticSearchParams as useSearchParams } from "@lib/hooks/use-url-search"
import { useState } from "react"
import ThemeToggle from "../theme-toggle"
import Sticker from "@modules/common/icons/sticker"

export type SideMenuCategory = {
  handle: string
  name: string
  tiers: { name: string; slug: string }[]
}

export type SideMenuProps = {
  categories: SideMenuCategory[]
  signedIn: boolean
  /** A mix-and-match deal is live: the menu then links to /deals. */
  hasDeals?: boolean
  /** Help links; `href` overrides the default /legal/<slug> (About, Help). */
  info: { slug: string; label: string; href?: string }[]
  className?: string
}

const headingClass = "font-display text-section-title font-semibold"
const itemClass =
  "flex min-h-11 min-w-11 items-center gap-2.5 py-1 text-body text-fg underline-offset-4 hover:underline"

/**
 * Hamburger drawer (spec 3.4): 360px wide (full width on phones), slides in
 * from the left. URL-driven (?menu=1), so Back, Escape, the X and a
 * backdrop click all close it. Each category with tiers expands to working
 * ?tier= deep links.
 */
const SideMenuPanel = ({ categories, signedIn, hasDeals, info }: SideMenuProps) => {
  const overlay = useUrlOverlay()
  const open = useSearchParams().get(MENU_PARAM) === "1"
  const [expanded, setExpanded] = useState<string | null>(null)
  const close = () => overlay.close(MENU_PARAM)

  return (
    <>
      <Overlay
        open={open}
        onClose={close}
        variant="drawer"
        label="Menu"
        data-testid="nav-menu-popup"
      >
        <div className="rf-menu-masthead flex min-h-header shrink-0 items-center justify-between pl-4 sm:pl-8">
          <h2 className={clx(headingClass, "flex items-center gap-3")}>
            Shop
            <Sticker shape="bolt" size={20} className="rf-arcade-sticker" />
          </h2>
          <button
            type="button"
            onClick={close}
            aria-label="Close menu"
            data-testid="close-menu-button"
            className="flex min-h-11 min-w-11 w-[84px] self-stretch items-center justify-center text-fg hover:bg-panel-raised max-xsmall:w-[54px]"
          >
            <CloseIcon size={32} />
          </button>
        </div>

        <div className="flex flex-col gap-4 px-4 pb-8 sm:px-8">
          <nav aria-label="Shop">
            <ul className="divide-y divide-hairline border-y border-hairline">
              {categories.map((c, index) => {
                const isOpen = expanded === c.handle
                return (
                  <li key={c.handle}>
                    <div className="flex min-h-16 items-center gap-2">
                      <LocalizedClientLink
                        href={`/categories/${c.handle}`}
                        onClick={close}
                        className="flex min-h-16 min-w-0 flex-1 items-center gap-3 py-2 font-display text-[1.875rem] font-semibold leading-tight underline-offset-4 hover:underline"
                      >
                        <span aria-hidden className="shrink-0 font-mono text-micro text-action-text">
                          {String(index + 1).padStart(2, "0")}
                        </span>
                        <span className="min-w-0 break-words">{c.name}</span>
                      </LocalizedClientLink>
                      {c.tiers.length > 0 && (
                        <button
                          type="button"
                          onClick={() => setExpanded(isOpen ? null : c.handle)}
                          aria-expanded={isOpen}
                          aria-controls={`menu-tiers-${c.handle}`}
                          aria-label={`${isOpen ? "Hide" : "Show"} ${c.name} options`}
                          className="flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-btn hover:bg-panel-raised"
                        >
                          <ChevronDownIcon
                            size={18}
                            className={clx(
                              "transition-transform duration-fast motion-reduce:transition-none",
                              isOpen && "rotate-180"
                            )}
                          />
                        </button>
                      )}
                    </div>
                    {isOpen && (
                      <ul
                        id={`menu-tiers-${c.handle}`}
                        className="mb-3 ml-3 flex flex-col border-l border-hairline pl-4"
                      >
                        <li>
                          <LocalizedClientLink
                            href={`/categories/${c.handle}`}
                            onClick={close}
                            className={clx(itemClass, "text-fg-muted")}
                          >
                            See all {c.name}
                          </LocalizedClientLink>
                        </li>
                        {c.tiers.map((t) => (
                          <li key={t.slug}>
                            <LocalizedClientLink
                              href={`/categories/${c.handle}?tier=${t.slug}`}
                              onClick={close}
                              className={clx(itemClass, "text-fg-muted")}
                            >
                              {t.name}
                            </LocalizedClientLink>
                          </li>
                        ))}
                      </ul>
                    )}
                  </li>
                )
              })}
            </ul>
            <ul className="mt-2 flex flex-wrap gap-x-4">
              <li>
                <LocalizedClientLink href="/store" onClick={close} className={itemClass}>
                  See all products
                </LocalizedClientLink>
              </li>
              <li>
                <LocalizedClientLink href="/store?view=sale" onClick={close} className={clx(itemClass, "text-action-text")}>
                  Sale
                </LocalizedClientLink>
              </li>
              {hasDeals && (
                <li>
                  <LocalizedClientLink href="/deals" onClick={close} data-testid="menu-deals-link" className={itemClass}>
                    Deals
                  </LocalizedClientLink>
                </li>
              )}
              <li>
                <LocalizedClientLink href="/brands" onClick={close} className={itemClass}>
                  Find a brand
                </LocalizedClientLink>
              </li>
            </ul>
          </nav>

          <nav aria-label="Account" className="border-t border-hairline pt-4">
            <h2 className={headingClass}>Account</h2>
            <ul className="mt-2 flex flex-col">
              <li>
                <LocalizedClientLink
                  href="/account"
                  onClick={close}
                  data-testid="nav-account-link"
                  className={itemClass}
                >
                  {signedIn ? "View account" : "Sign in"}
                </LocalizedClientLink>
              </li>
              <li>
                <LocalizedClientLink
                  href="/account/orders"
                  onClick={close}
                  className={itemClass}
                >
                  View orders
                </LocalizedClientLink>
              </li>
            </ul>
          </nav>

          <nav aria-label="Help and legal" className="border-t border-hairline pt-4">
            <h2 className={headingClass}>Help</h2>
            <ul className="mt-2 flex flex-col">
              {info.map((page) => (
                <li key={page.slug}>
                  <LocalizedClientLink
                    href={page.href ?? `/legal/${page.slug}`}
                    onClick={close}
                    className={itemClass}
                  >
                    {page.label}
                  </LocalizedClientLink>
                </li>
              ))}
            </ul>
          </nav>

          <div className="border-t border-hairline pt-4">
            <ThemeToggle />
          </div>
        </div>
      </Overlay>
    </>
  )
}

export default SideMenuPanel
