import LocalizedClientLink from "@modules/common/components/localized-client-link/outer"
import { actionButtonClasses } from "@modules/design/components/action-button-classes"
import { Metadata } from "next"

export const metadata: Metadata = {
  title: "404",
  description: "Something went wrong",
}

export default function NotFound() {
  return (
    <div className="content-container py-8 desktop:py-12">
      <div className="mx-auto grid min-h-96 max-w-prose content-center gap-6" data-rf-accent="empty">
        <div className="grid gap-3">
          <div aria-hidden="true" className="w-11 border-t border-hairline-strong" />
          <h1 className="text-balance font-display text-section-title font-bold text-fg">Checkout unavailable</h1>
          <p className="text-prose text-fg-muted">
            The page you tried to access does not exist.
          </p>
        </div>
        {/* The same markup ActionButton renders for a link, through the separate client reference. */}
        <LocalizedClientLink href="/" className={actionButtonClasses({ size: "lg", fullWidth: true })}>
          Go to home
        </LocalizedClientLink>
      </div>
    </div>
  )
}
