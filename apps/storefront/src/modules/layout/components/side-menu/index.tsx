"use client"

import { useShell } from "@lib/context/shell-context"
import { MENU_PARAM, useUrlOverlay } from "@lib/hooks/use-url-overlay"
import { menuPanel, overlayShell } from "@lib/performance/overlay-loaders"
import { clsx as clx } from "clsx"
import { MenuIcon } from "@modules/design/components/icons"
import dynamic from "next/dynamic"
import { useStaticSearchParams as useSearchParams } from "@lib/hooks/use-url-search"
import { useEffect, useState } from "react"
import type { SideMenuProps } from "./panel"
export type { SideMenuCategory } from "./panel"

const Panel = dynamic(menuPanel.load, { ssr: false })
const warm = () => {
  menuPanel.warm()
  overlayShell.warm()
}

export default function SideMenu({ categories, info, hasDeals, className }: Omit<SideMenuProps, "signedIn">) {
  // Signed-in state arrives from the shell after hydration (the menu HTML is shared by every shopper).
  const { signedIn } = useShell()
  const overlay = useUrlOverlay()
  const open = useSearchParams().get(MENU_PARAM) === "1"
  const [mounted, setMounted] = useState(false)
  useEffect(() => { if (open) setMounted(true) }, [open])
  return <>
      <button
        type="button"
        onPointerEnter={warm}
        onPointerDown={warm}
        onFocus={warm}
        onClick={() => overlay.open(MENU_PARAM, "1")}
        aria-label="Open Shop menu"
        aria-haspopup="dialog"
        aria-expanded={open}
        data-testid="nav-menu-button"
        className={clx(
          "rf-header-btn flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-2.5 rounded-btn px-3 max-small:px-0",
          className
        )}
      >
        <MenuIcon size={24} />
        {/* Phones: icon only, the Shop tab already says Shop; the name stays "Open Shop menu". */}
        <span className="font-ui text-nav font-semibold max-small:hidden">Shop</span>
      </button>

    {(open || mounted) && <Panel categories={categories} signedIn={signedIn} hasDeals={hasDeals} info={info} />}
  </>
}
