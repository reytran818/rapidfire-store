"use client"

import { isListingRoute } from "@lib/util/listing-route"
import { ArrowLeftIcon } from "@modules/design/components/icons"
import { usePathname, useRouter } from "next/navigation"
import { useStaticSearchParams as useSearchParams } from "@lib/hooks/use-url-search"
import { ReactNode } from "react"

/**
 * Left slot of the header: the logo, with a back arrow beside it on listing pages (to the previous page, or the
 * store home when the page was opened directly). The logo stays, so there is always a home link.
 */
export default function HeaderLead({ children }: { children: ReactNode }) {
  const pathname = usePathname()
  const search = useSearchParams()
  const router = useRouter()

  if (!isListingRoute(pathname, search)) return <>{children}</>

  return (
    <>
    <button
      type="button"
      onClick={() => {
        if (window.history.length > 1 && document.referrer.startsWith(window.location.origin)) {
          router.back()
        } else {
          router.push(pathname.match(/^\/[a-z]{2}(?=\/|$)/)?.[0] ?? "/")
        }
      }}
      aria-label="Back"
      data-testid="nav-back-button"
      className="rf-header-btn flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-full"
    >
      <ArrowLeftIcon size={26} />
    </button>
    {children}
    </>
  )
}
