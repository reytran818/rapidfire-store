import { Metadata } from "next"

import LocalizedClientLink from "@modules/common/components/localized-client-link/shell"
import { actionButtonClasses } from "@modules/design/components/action-button-classes"

export const metadata: Metadata = {
  title: "Page not found",
  description: "That page does not exist.",
}

export default function NotFound() {
  return (
    <div className="content-container py-8 desktop:py-12">
      <div className="mx-auto grid min-h-96 max-w-prose content-center gap-6" data-rf-accent="empty">
        <div className="grid gap-3">
          <div aria-hidden="true" className="w-11 border-t-2 border-hairline-strong" />
          <h1 className="text-balance font-display text-section-title font-bold text-fg">Page not found</h1>
          <p className="text-prose text-fg-muted">
            The page you tried to open does not exist or has moved.
          </p>
        </div>
        {/* The markup ActionButton renders for a link, through the (main) layout's client reference
            (localized-client-link/shell): sharing ./index with the home page made every (main) page
            load the home page's chunks. */}
        <LocalizedClientLink href="/" className={actionButtonClasses({ size: "lg", fullWidth: true })}>
          Go to home
        </LocalizedClientLink>
      </div>
    </div>
  )
}
