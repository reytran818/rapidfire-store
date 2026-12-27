"use client"

import { isListingRoute } from "@lib/util/listing-route"
import { ArrowLeftIcon } from "@modules/design/components/icons"
import { usePathname, useRouter } from "next/navigation"
import { useStaticSearchParams as useSearchParams } from "@lib/hooks/use-url-search"
import { ReactNode, useEffect, useRef } from "react"

/**
 * Left slot of the header: the logo, with a back arrow beside it on listing pages (to the previous page, or the
 * store home when the page was opened directly). The logo stays, so there is always a home link.
 */
export default function HeaderLead({ children }: { children: ReactNode }) {
  const pathname = usePathname()
  const search = useSearchParams()
  const router = useRouter()

  // Older browsers need a marker on in-app entries. Traversal restores
  // the destination's own marker, including the unmarked landing page.
  const previous = useRef(pathname)
  useEffect(() => {
    if ("navigation" in window) return
    if (previous.current !== pathname && !history.state?.rfShopBack) {
      history.replaceState({ ...history.state, rfShopBack: true }, "")
    }
    previous.current = pathname
    const traversed = () => { previous.current = location.pathname }
    window.addEventListener("popstate", traversed)
    return () => window.removeEventListener("popstate", traversed)
  }, [pathname])

  if (!isListingRoute(pathname, search)) return <>{children}</>

  return (
    <>
    <button
      type="button"
      onClick={() => {
        // The Navigation API exposes only contiguous same-origin history.
        const nav = (window as Window & { navigation?: { canGoBack: boolean } }).navigation
        if (nav?.canGoBack ?? (history.length > 1 && (history.state?.rfShopBack || document.referrer.startsWith(location.origin + "/")))) {
          router.back()
        } else {
          router.push(pathname.match(/^\/[a-z]{2}(?=\/|$)/)?.[0] ?? "/")
        }
      }}
      aria-label="Back"
      data-testid="nav-back-button"
      className="rf-header-btn rf-header-back rounded-full"
    >
      <ArrowLeftIcon size={26} />
    </button>
    {children}
    </>
  )
}
