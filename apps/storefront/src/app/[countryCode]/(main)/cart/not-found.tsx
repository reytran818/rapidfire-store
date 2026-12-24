import ActionButton from "@modules/design/components/action-button"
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
          <h1 className="text-balance font-display text-section-title font-bold text-fg">Page not found</h1>
          <p className="text-prose text-fg-muted">
            The cart you tried to access does not exist. Clear your cookies and try again.
          </p>
        </div>
        <ActionButton href="/" size="lg" fullWidth>
          Go to home
        </ActionButton>
      </div>
    </div>
  )
}
